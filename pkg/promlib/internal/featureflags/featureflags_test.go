package featureflags

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib/instrumentation"
)

const testFlag = "prometheus.test-flag"

var logger = log.NewNullLogger()

func withOpenFeatureConfig(ctx context.Context, values map[string]string) context.Context {
	return config.WithGrafanaConfig(ctx, config.NewGrafanaCfg(values))
}

func withPlugin(ctx context.Context, pluginID, namespace string) context.Context {
	return backend.WithPluginContext(ctx, backend.PluginContext{PluginID: pluginID, Namespace: namespace})
}

type fakeOFREP struct {
	mu       sync.Mutex
	status   int
	body     string
	drop     bool
	value    bool
	hold     chan struct{}
	contexts []map[string]any
}

func (f *fakeOFREP) set(status int, value bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.status, f.value = status, value
}

func (f *fakeOFREP) fail(status int, body string, drop bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.status, f.body, f.drop = status, body, drop
}

func (f *fakeOFREP) requests() []map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.contexts)
}

func (f *fakeOFREP) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Context map[string]any `json:"context"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	f.mu.Lock()
	f.contexts = append(f.contexts, body.Context)
	status, respBody, drop, value, hold := f.status, f.body, f.drop, f.value, f.hold
	f.mu.Unlock()
	if hold != nil {
		<-hold
	}
	if drop {
		conn, _, err := w.(http.Hijacker).Hijack()
		if err == nil {
			_ = conn.Close()
		}
		return
	}
	if respBody == "" {
		respBody = fmt.Sprintf(`{"key":%q,"value":%t,"reason":"TARGETING_MATCH","variant":"v"}`, r.PathValue("flag"), value)
	}
	w.WriteHeader(status)
	_, _ = fmt.Fprint(w, respBody)
}

func (f *fakeOFREP) holdResponses(t *testing.T) (release func()) {
	t.Helper()
	hold := make(chan struct{})
	f.mu.Lock()
	defer f.mu.Unlock()
	f.hold = hold
	release = sync.OnceFunc(func() { close(hold) })
	t.Cleanup(release)
	return release
}

// ofrepHost starts a fake OFREP host and returns a context that advertises it to the plugin, as Grafana does.
func ofrepHost(t *testing.T, values map[string]string) (*fakeOFREP, context.Context) {
	t.Helper()
	host := &fakeOFREP{status: http.StatusOK, value: true}
	mux := http.NewServeMux()
	mux.Handle("POST /ofrep/v1/evaluate/flags/{flag}", host)
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	cfg := map[string]string{
		config.OpenFeatureProviderURL:  server.URL,
		config.OpenFeatureProviderType: "ofrep",
		config.OpenFeatureContext:      `{"namespace":"stacks-9","slug":"example"}`,
	}
	for k, v := range values {
		cfg[k] = v
	}
	return host, withPlugin(withOpenFeatureConfig(t.Context(), cfg), "prometheus", "stacks-1")
}

func expireAnswers(c *client) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, a := range c.answers {
		a.expires = time.Time{}
		c.answers[k] = a
	}
}

func staleAnswers(c *client, until time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, a := range c.answers {
		a.staleUntil = until
		c.answers[k] = a
	}
}

func onlyAnswer(t *testing.T, c *client) answer {
	t.Helper()
	c.mu.Lock()
	defer c.mu.Unlock()
	require.Len(t, c.answers, 1)
	for _, a := range c.answers {
		return a
	}
	return answer{}
}

func enabledAfterRefresh(ctx context.Context, c *client) bool {
	c.enabled(ctx, logger, testFlag)
	c.refreshes.Wait()
	return c.enabled(ctx, logger, testFlag)
}

type flagMetrics struct {
	hit, pending, miss, failed, unconfigured float64
	requests                                 uint64
}

func readFlagMetrics(t *testing.T) flagMetrics {
	t.Helper()
	families, err := prometheus.DefaultGatherer.Gather()
	require.NoError(t, err)
	var m flagMetrics
	outcomes := map[string]*float64{
		instrumentation.FlagOutcomeHit:          &m.hit,
		instrumentation.FlagOutcomePending:      &m.pending,
		instrumentation.FlagOutcomeMiss:         &m.miss,
		instrumentation.FlagOutcomeError:        &m.failed,
		instrumentation.FlagOutcomeUnconfigured: &m.unconfigured,
	}
	for _, family := range families {
		for _, metric := range family.GetMetric() {
			labels := map[string]string{}
			for _, l := range metric.GetLabel() {
				labels[l.GetName()] = l.GetValue()
			}
			if labels["flag"] != testFlag {
				continue
			}
			switch family.GetName() {
			case "grafana_prometheus_plugin_backend_feature_flag_evaluations_total":
				*outcomes[labels["outcome"]] = metric.GetCounter().GetValue()
			case "grafana_prometheus_plugin_backend_feature_flag_request_duration_seconds":
				m.requests = metric.GetHistogram().GetSampleCount()
			}
		}
	}
	return m
}

func (m flagMetrics) since(before flagMetrics) flagMetrics {
	return flagMetrics{
		hit:          m.hit - before.hit,
		pending:      m.pending - before.pending,
		miss:         m.miss - before.miss,
		failed:       m.failed - before.failed,
		unconfigured: m.unconfigured - before.unconfigured,
		requests:     m.requests - before.requests,
	}
}

func TestEnabledWithoutAnOFREPHost(t *testing.T) {
	tests := []struct {
		name   string
		values map[string]string
	}{
		{name: "no OpenFeature config", values: map[string]string{config.OpenFeatureProviderURL: ""}},
		{name: "invalid context", values: map[string]string{config.OpenFeatureContext: "not json"}},
		{name: "invalid cache TTL", values: map[string]string{config.OpenFeatureCacheTTL: "1m"}},
		{name: "no provider type", values: map[string]string{config.OpenFeatureProviderType: ""}},
		{name: "static provider", values: map[string]string{config.OpenFeatureProviderType: "static"}},
		{name: "features-service provider", values: map[string]string{config.OpenFeatureProviderType: "features-service"}},
		{name: "unknown provider", values: map[string]string{config.OpenFeatureProviderType: "goff"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			host, ctx := ofrepHost(t, tt.values)
			c := newClient()
			before := readFlagMetrics(t)
			assert.False(t, c.enabled(ctx, logger, testFlag))
			c.refreshes.Wait()
			assert.False(t, c.enabled(ctx, logger, testFlag))
			assert.Empty(t, host.requests())
			assert.Equal(t, flagMetrics{unconfigured: 2}, readFlagMetrics(t).since(before))
		})
	}

	t.Run("no Grafana config in the context", func(t *testing.T) {
		assert.False(t, newClient().enabled(t.Context(), logger, testFlag))
	})
}

func TestEnabledOverOFREP(t *testing.T) {
	t.Run("off before the first answer, then serves the answer for the TTL", func(t *testing.T) {
		host, ctx := ofrepHost(t, nil)
		c := newClient()
		before := readFlagMetrics(t)
		assert.False(t, c.enabled(ctx, logger, testFlag))
		c.refreshes.Wait()
		assert.True(t, c.enabled(ctx, logger, testFlag))
		assert.True(t, c.enabled(ctx, logger, testFlag))
		assert.Len(t, host.requests(), 1)
		assert.Equal(t, flagMetrics{hit: 2, pending: 1, miss: 1, requests: 1}, readFlagMetrics(t).since(before))
		assert.WithinDuration(t, time.Now().Add(time.Minute), onlyAnswer(t, c).expires, 5*time.Second)
	})

	t.Run("off when the host serves false", func(t *testing.T) {
		host, ctx := ofrepHost(t, nil)
		host.set(http.StatusOK, false)
		assert.False(t, enabledAfterRefresh(ctx, newClient()))
	})

	t.Run("caches a success for the host's TTL", func(t *testing.T) {
		_, ctx := ofrepHost(t, map[string]string{config.OpenFeatureCacheTTL: "600"})
		c := newClient()
		require.True(t, enabledAfterRefresh(ctx, c))
		assert.WithinDuration(t, time.Now().Add(10*time.Minute), onlyAnswer(t, c).expires, 5*time.Second)
	})

	t.Run("off while the first request waits", func(t *testing.T) {
		host, ctx := ofrepHost(t, nil)
		c := newClient()
		release := host.holdResponses(t)
		before := readFlagMetrics(t)
		assert.False(t, c.enabled(ctx, logger, testFlag))
		assert.False(t, c.enabled(ctx, logger, testFlag))
		release()
		c.refreshes.Wait()
		assert.True(t, c.enabled(ctx, logger, testFlag))
		assert.Len(t, host.requests(), 1)
		assert.Equal(t, flagMetrics{hit: 1, pending: 2, miss: 1, requests: 1}, readFlagMetrics(t).since(before))
	})

	t.Run("serves the expired answer while one refresh waits", func(t *testing.T) {
		host, ctx := ofrepHost(t, nil)
		c := newClient()
		require.True(t, enabledAfterRefresh(ctx, c))
		expireAnswers(c)
		host.set(http.StatusOK, false)
		release := host.holdResponses(t)
		before := readFlagMetrics(t)
		assert.True(t, c.enabled(ctx, logger, testFlag))
		assert.True(t, c.enabled(ctx, logger, testFlag))
		release()
		c.refreshes.Wait()
		assert.False(t, c.enabled(ctx, logger, testFlag))
		assert.Len(t, host.requests(), 2)
		assert.Equal(t, flagMetrics{hit: 3, miss: 1, requests: 1}, readFlagMetrics(t).since(before))
	})

	t.Run("a canceled caller still caches the answer", func(t *testing.T) {
		host, ctx := ofrepHost(t, nil)
		c := newClient()
		canceled, cancel := context.WithCancelCause(ctx)
		cancel(errors.New("query canceled"))
		assert.False(t, c.enabled(canceled, logger, testFlag))
		c.refreshes.Wait()
		assert.True(t, c.enabled(ctx, logger, testFlag))
		assert.Len(t, host.requests(), 1)
	})

	t.Run("uses the process-wide cache", func(t *testing.T) {
		host, ctx := ofrepHost(t, nil)
		assert.False(t, Enabled(ctx, logger, testFlag))
		flags.refreshes.Wait()
		assert.True(t, Enabled(ctx, logger, testFlag))
		assert.Len(t, host.requests(), 1)
	})
}

func TestEnabledFailures(t *testing.T) {
	tests := []struct {
		name    string
		status  int
		body    string
		drop    bool
		general bool
	}{
		{name: "server error", status: http.StatusInternalServerError, body: `{"errorDetails":"boom"}`, general: true},
		{name: "bad gateway", status: http.StatusBadGateway, general: true},
		{name: "unauthorized", status: http.StatusUnauthorized, body: `{}`, general: true},
		{name: "rate limited", status: http.StatusTooManyRequests, body: `{}`, general: true},
		{name: "transport error", drop: true, general: true},
		{name: "flag not found", status: http.StatusNotFound, body: `{"key":"prometheus.test-flag","errorCode":"FLAG_NOT_FOUND"}`},
		{name: "unparsable success", status: http.StatusOK, body: `not json`},
		{name: "invalid context", status: http.StatusBadRequest, body: `{"key":"prometheus.test-flag","errorCode":"INVALID_CONTEXT"}`},
	}
	for _, tt := range tests {
		t.Run(tt.name+" on the first request caches off for at most a minute", func(t *testing.T) {
			host, ctx := ofrepHost(t, map[string]string{config.OpenFeatureCacheTTL: "600"})
			host.fail(tt.status, tt.body, tt.drop)
			c := newClient()
			before := readFlagMetrics(t)
			assert.False(t, enabledAfterRefresh(ctx, c))
			a := onlyAnswer(t, c)
			assert.WithinDuration(t, time.Now().Add(time.Minute), a.expires, 5*time.Second)
			assert.Zero(t, a.staleUntil)
			assert.Len(t, host.requests(), 1)
			assert.Equal(t, flagMetrics{hit: 1, pending: 1, failed: 1, requests: 1}, readFlagMetrics(t).since(before))
		})

		t.Run(tt.name+" on a refresh", func(t *testing.T) {
			host, ctx := ofrepHost(t, map[string]string{config.OpenFeatureCacheTTL: "600"})
			c := newClient()
			require.True(t, enabledAfterRefresh(ctx, c))
			staleUntil := onlyAnswer(t, c).staleUntil
			expireAnswers(c)
			host.fail(tt.status, tt.body, tt.drop)
			before := readFlagMetrics(t)
			assert.Equal(t, tt.general, enabledAfterRefresh(ctx, c))
			a := onlyAnswer(t, c)
			assert.WithinDuration(t, time.Now().Add(time.Minute), a.expires, 5*time.Second)
			if tt.general {
				assert.Equal(t, staleUntil, a.staleUntil)
			} else {
				assert.Zero(t, a.staleUntil)
			}
			assert.Len(t, host.requests(), 2)
			assert.Equal(t, flagMetrics{hit: 2, failed: 1, requests: 1}, readFlagMetrics(t).since(before))
		})
	}

	t.Run("a TTL under a minute also bounds a failure", func(t *testing.T) {
		host, ctx := ofrepHost(t, map[string]string{config.OpenFeatureCacheTTL: "10"})
		c := newClient()
		require.True(t, enabledAfterRefresh(ctx, c))
		expireAnswers(c)
		host.fail(http.StatusInternalServerError, `{}`, false)
		assert.True(t, enabledAfterRefresh(ctx, c))
		assert.WithinDuration(t, time.Now().Add(10*time.Second), onlyAnswer(t, c).expires, 5*time.Second)
	})
}

func TestEnabledStaleAnswers(t *testing.T) {
	t.Run("a success keeps the answer for GENERAL errors until 10 minutes after it expires", func(t *testing.T) {
		_, ctx := ofrepHost(t, map[string]string{config.OpenFeatureCacheTTL: "600"})
		c := newClient()
		require.True(t, enabledAfterRefresh(ctx, c))
		a := onlyAnswer(t, c)
		assert.Equal(t, 10*time.Minute, a.staleUntil.Sub(a.expires))
	})

	t.Run("repeated GENERAL errors keep the answer only until staleUntil", func(t *testing.T) {
		host, ctx := ofrepHost(t, nil)
		c := newClient()
		require.True(t, enabledAfterRefresh(ctx, c))
		host.fail(http.StatusServiceUnavailable, "", false)
		for range 3 {
			expireAnswers(c)
			assert.True(t, enabledAfterRefresh(ctx, c))
		}
		staleAnswers(c, time.Now().Add(-time.Second))
		expireAnswers(c)
		assert.False(t, enabledAfterRefresh(ctx, c))
		expireAnswers(c)
		assert.False(t, enabledAfterRefresh(ctx, c))
		assert.Len(t, host.requests(), 6)
	})

	t.Run("a kept answer is due for a refresh no later than staleUntil", func(t *testing.T) {
		host, ctx := ofrepHost(t, map[string]string{config.OpenFeatureCacheTTL: "600"})
		c := newClient()
		require.True(t, enabledAfterRefresh(ctx, c))
		staleUntil := time.Now().Add(20 * time.Second)
		staleAnswers(c, staleUntil)
		expireAnswers(c)
		host.fail(http.StatusInternalServerError, `{}`, false)
		assert.True(t, enabledAfterRefresh(ctx, c))
		a := onlyAnswer(t, c)
		assert.Equal(t, staleUntil, a.expires)
		assert.Equal(t, staleUntil, a.staleUntil)
	})

	t.Run("a success after a stale period starts a new staleUntil", func(t *testing.T) {
		host, ctx := ofrepHost(t, nil)
		c := newClient()
		require.True(t, enabledAfterRefresh(ctx, c))
		expireAnswers(c)
		host.fail(http.StatusInternalServerError, `{}`, false)
		require.True(t, enabledAfterRefresh(ctx, c))
		staleAnswers(c, time.Now().Add(time.Second))
		expireAnswers(c)
		host.fail(http.StatusOK, "", false)
		host.set(http.StatusOK, false)
		assert.False(t, enabledAfterRefresh(ctx, c))
		assert.WithinDuration(t, time.Now().Add(11*time.Minute), onlyAnswer(t, c).staleUntil, 5*time.Second)
		expireAnswers(c)
		host.fail(http.StatusInternalServerError, `{}`, false)
		assert.False(t, enabledAfterRefresh(ctx, c))
		assert.WithinDuration(t, time.Now().Add(11*time.Minute), onlyAnswer(t, c).staleUntil, 5*time.Second)
	})
}

func TestEnabledTargeting(t *testing.T) {
	t.Run("the targeting key is the plugin ID, without stack or host attributes", func(t *testing.T) {
		host, ctx := ofrepHost(t, nil)
		enabledAfterRefresh(ctx, newClient())
		assert.Equal(t, []map[string]any{{"targetingKey": "prometheus"}}, host.requests())
	})

	t.Run("each plugin that embeds promlib evaluates under its own plugin ID", func(t *testing.T) {
		host, ctx := ofrepHost(t, nil)
		c := newClient()
		enabledAfterRefresh(ctx, c)
		enabledAfterRefresh(withPlugin(ctx, "grafana-amazonprometheus-datasource", "stacks-1"), c)
		assert.ElementsMatch(t, []map[string]any{{"targetingKey": "prometheus"}, {"targetingKey": "grafana-amazonprometheus-datasource"}}, host.requests())
	})

	t.Run("evaluates once for every stack", func(t *testing.T) {
		host, ctx := ofrepHost(t, nil)
		c := newClient()
		enabledAfterRefresh(ctx, c)
		enabledAfterRefresh(withPlugin(ctx, "prometheus", "stacks-2"), c)
		assert.Len(t, host.requests(), 1)
	})

	t.Run("caches each flag on its own", func(t *testing.T) {
		host, ctx := ofrepHost(t, nil)
		c := newClient()
		enabledAfterRefresh(ctx, c)
		c.enabled(ctx, logger, "prometheus.other-flag")
		c.refreshes.Wait()
		assert.Len(t, host.requests(), 2)
	})
}

func TestEnabledParsesTheHostConfigOnce(t *testing.T) {
	t.Run("reuses the parsed config while the raw values do not change", func(t *testing.T) {
		_, ctx := ofrepHost(t, nil)
		c := newClient()
		enabledAfterRefresh(ctx, c)
		parsed := c.config.Load()
		c.enabled(withOpenFeatureConfig(ctx, maps.Clone(config.GrafanaConfigFromContext(ctx).Config())), logger, testFlag)
		assert.Same(t, parsed, c.config.Load())
	})

	t.Run("parses again when a raw value changes", func(t *testing.T) {
		host, ctx := ofrepHost(t, nil)
		other, otherCtx := ofrepHost(t, nil)
		c := newClient()
		enabledAfterRefresh(ctx, c)
		parsed := c.config.Load()
		enabledAfterRefresh(otherCtx, c)
		assert.NotSame(t, parsed, c.config.Load())
		assert.Len(t, host.requests(), 1)
		assert.Len(t, other.requests(), 1)
	})

	t.Run("a cached answer costs no allocations", func(t *testing.T) {
		_, ctx := ofrepHost(t, nil)
		c := newClient()
		enabledAfterRefresh(ctx, c)
		assert.Zero(t, testing.AllocsPerRun(100, func() { c.enabled(ctx, logger, testFlag) }))
	})
}
