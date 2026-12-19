// Package featureflags evaluates boolean feature flags for promlib against the OFREP endpoint of the host.
package featureflags

import (
	"cmp"
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/open-feature/go-sdk-contrib/providers/ofrep"
	"github.com/open-feature/go-sdk/openfeature"

	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib/instrumentation"
)

const (
	requestTimeout  = 5 * time.Second
	defaultCacheTTL = time.Minute
	maxFailureTTL   = time.Minute
	maxStale        = 10 * time.Minute
)

// The SDK rebuilds data source instances when their settings change, and some plugins build a promlib Service per
// instance, so the cache belongs to the process.
var flags = newClient()

// Enabled reports the cached OFREP answer for flag, targeted by the plugin ID, and never waits. It is false before an
// answer, without an OFREP host and after a failed request, but a GENERAL error keeps an answer until 10m past expiry.
func Enabled(ctx context.Context, logger log.Logger, flag string) bool {
	return flags.enabled(ctx, logger, flag)
}

// client caches each answer for the host's TTL and refreshes an expired answer in the background, while callers read
// the expired answer.
type client struct {
	mu         sync.Mutex
	providers  map[string]*ofrep.Provider
	answers    map[cacheKey]answer
	refreshing map[cacheKey]bool
	refreshes  sync.WaitGroup
	config     atomic.Pointer[parsedConfig]
}

type cacheKey struct {
	flag, url, targetingKey string
}

// staleUntil is zero when the entry holds no answer.
type answer struct {
	enabled             bool
	expires, staleUntil time.Time
}

type parsedConfig struct {
	raw [4]string
	of  config.OpenFeatureConfig
	err error
}

func newClient() *client {
	return &client{providers: map[string]*ofrep.Provider{}, answers: map[cacheKey]answer{}, refreshing: map[cacheKey]bool{}}
}

func (c *client) enabled(ctx context.Context, logger log.Logger, flag string) bool {
	of, err := c.openFeature(config.GrafanaConfigFromContext(ctx))
	if err != nil && !errors.Is(err, config.ErrOpenFeatureNotConfigured) {
		logger.Debug("Invalid OpenFeature configuration from the host", "error", err)
	}
	// Plugins have no credentials for other provider types, and Grafana's static provider logs errors for each
	// evaluation of a flag it does not define.
	if err != nil || of.ProviderType != "ofrep" {
		instrumentation.UpdateFeatureFlagEvaluationMetrics(flag, instrumentation.FlagOutcomeUnconfigured)
		return false
	}
	// The targeting key is the plugin ID and not the stack, because per-stack keys at Prometheus traffic cost about
	// 16,000 OFREP requests a second. Rules can target each plugin that embeds promlib, and the cluster the relay adds.
	key := cacheKey{flag: flag, url: of.URL, targetingKey: backend.PluginConfigFromContext(ctx).PluginID}
	ttl := cmp.Or(of.CacheTTL, defaultCacheTTL)

	c.mu.Lock()
	a, ok := c.answers[key]
	if (!ok || !time.Now().Before(a.expires)) && !c.refreshing[key] {
		c.refreshing[key] = true
		refreshCtx := context.WithoutCancel(ctx)
		c.refreshes.Go(func() { c.refresh(refreshCtx, logger, key, ttl) })
	}
	c.mu.Unlock()

	outcome := instrumentation.FlagOutcomePending
	if ok {
		outcome = instrumentation.FlagOutcomeHit
	}
	instrumentation.UpdateFeatureFlagEvaluationMetrics(flag, outcome)
	return a.enabled
}

func (c *client) refresh(ctx context.Context, logger log.Logger, key cacheKey, ttl time.Duration) {
	start := time.Now()
	detail := c.provider(key.url).BooleanEvaluation(ctx, key.flag, false, openfeature.FlattenedContext{openfeature.TargetingKey: key.targetingKey})
	instrumentation.UpdateFeatureFlagRequestMetrics(key.flag, time.Since(start))

	now := time.Now()
	a := answer{enabled: detail.Value, expires: now.Add(ttl), staleUntil: now.Add(ttl + maxStale)}
	outcome := instrumentation.FlagOutcomeMiss
	general := false
	if detail.Reason == openfeature.ErrorReason {
		logger.Warn("Feature flag evaluation failed", "flag", key.flag, "error", detail.ResolutionError.Error())
		a = answer{expires: now.Add(min(ttl, maxFailureTTL))}
		outcome = instrumentation.FlagOutcomeError
		general = detail.ResolutionDetail().ErrorCode == openfeature.GeneralCode
	}
	instrumentation.UpdateFeatureFlagEvaluationMetrics(key.flag, outcome)

	c.mu.Lock()
	defer c.mu.Unlock()
	// ofrep reports transport, auth, rate-limit and server failures as GENERAL, so an outage keeps the answer.
	if prev := c.answers[key]; general && now.Before(prev.staleUntil) {
		a.enabled, a.staleUntil = prev.enabled, prev.staleUntil
		if a.expires.After(prev.staleUntil) {
			a.expires = prev.staleUntil
		}
	}
	c.answers[key] = a
	delete(c.refreshing, key)
}

// openFeature parses the host's OpenFeature config again only when one of its values changes.
func (c *client) openFeature(cfg *config.GrafanaCfg) (config.OpenFeatureConfig, error) {
	raw := [4]string{cfg.Get(config.OpenFeatureProviderURL), cfg.Get(config.OpenFeatureProviderType), cfg.Get(config.OpenFeatureCacheTTL), cfg.Get(config.OpenFeatureContext)}
	if p := c.config.Load(); p != nil && p.raw == raw {
		return p.of, p.err
	}
	of, err := cfg.OpenFeature()
	c.config.Store(&parsedConfig{raw: raw, of: of, err: err})
	return of, err
}

func (c *client) provider(url string) *ofrep.Provider {
	c.mu.Lock()
	defer c.mu.Unlock()
	p, ok := c.providers[url]
	if !ok {
		p = ofrep.NewProvider(url, ofrep.WithTimeout(requestTimeout))
		c.providers[url] = p
	}
	return p
}
