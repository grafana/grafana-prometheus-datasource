package promlib

import (
	"cmp"
	"context"
	"sync"
	"sync/atomic"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/open-feature/go-sdk-contrib/providers/ofrep"
	"github.com/open-feature/go-sdk/openfeature"
)

const flagMimirProtobufResponses = "prometheus.mimir-protobuf-responses"

const (
	ofrepRequestTimeout  = 5 * time.Second
	ofrepDefaultCacheTTL = time.Minute
)

// mimirProtobufResponsesEnabled evaluates flagMimirProtobufResponses for this plugin process. Any discovery or
// evaluation error turns it off.
func (f *ofrepFlags) mimirProtobufResponsesEnabled(ctx context.Context, logger log.Logger) bool {
	of, err := f.openFeature(config.GrafanaConfigFromContext(ctx))
	// promlib runs only as a standalone plugin, which can call only an OFREP host endpoint without credentials.
	if err != nil || of.ProviderType != "ofrep" {
		return false
	}
	// The targeting key is the plugin ID and not the stack, because per-stack keys at Prometheus traffic cost about
	// 16,000 OFREP requests a second. Rules can target each plugin that embeds promlib, and the cluster the relay adds.
	return f.isEnabled(logger, of, flagMimirProtobufResponses, backend.PluginConfigFromContext(ctx).PluginID)
}

// ofrepFlags caches each answer of the host's OFREP endpoint for the host's TTL. A caller reads the cached answer, off
// before the first, while one background request refreshes it, and a failed request keeps the previous answer.
type ofrepFlags struct {
	mu        sync.Mutex
	providers map[string]*ofrep.Provider
	answers   map[string]ofrepAnswer
	config    atomic.Pointer[openFeatureConfig]
}

type ofrepAnswer struct {
	enabled    bool
	expires    time.Time
	refreshing bool
}

type openFeatureConfig struct {
	raw [4]string
	of  config.OpenFeatureConfig
	err error
}

func newOFREPFlags() *ofrepFlags {
	return &ofrepFlags{providers: map[string]*ofrep.Provider{}, answers: map[string]ofrepAnswer{}}
}

func (f *ofrepFlags) isEnabled(logger log.Logger, of config.OpenFeatureConfig, flag, targetingKey string) bool {
	key := flag + "|" + of.URL + "|" + targetingKey
	f.mu.Lock()
	a := f.answers[key]
	refresh := !a.refreshing && !time.Now().Before(a.expires)
	if refresh {
		a.refreshing = true
		f.answers[key] = a
	}
	f.mu.Unlock()
	if refresh {
		go f.refresh(logger, of, flag, targetingKey, key)
	}
	return a.enabled
}

func (f *ofrepFlags) refresh(logger log.Logger, of config.OpenFeatureConfig, flag, targetingKey, key string) {
	flat := openfeature.FlattenedContext{openfeature.TargetingKey: targetingKey}
	detail := f.provider(of.URL).BooleanEvaluation(context.Background(), flag, false, flat)

	f.mu.Lock()
	defer f.mu.Unlock()
	a := f.answers[key]
	if detail.Reason == openfeature.ErrorReason {
		logger.Warn("Feature flag evaluation failed", "flag", flag, "error", detail.ResolutionError.Error())
	} else {
		a.enabled = detail.Value
	}
	a.expires = time.Now().Add(cmp.Or(of.CacheTTL, ofrepDefaultCacheTTL))
	a.refreshing = false
	f.answers[key] = a
}

// openFeature parses the host's OpenFeature config again only when one of its values changes.
func (f *ofrepFlags) openFeature(cfg *config.GrafanaCfg) (config.OpenFeatureConfig, error) {
	raw := [4]string{cfg.Get(config.OpenFeatureProviderURL), cfg.Get(config.OpenFeatureProviderType), cfg.Get(config.OpenFeatureCacheTTL), cfg.Get(config.OpenFeatureContext)}
	if c := f.config.Load(); c != nil && c.raw == raw {
		return c.of, c.err
	}
	of, err := cfg.OpenFeature()
	f.config.Store(&openFeatureConfig{raw: raw, of: of, err: err})
	return of, err
}

func (f *ofrepFlags) provider(url string) *ofrep.Provider {
	f.mu.Lock()
	defer f.mu.Unlock()
	p, ok := f.providers[url]
	if !ok {
		p = ofrep.NewProvider(url, ofrep.WithTimeout(ofrepRequestTimeout))
		f.providers[url] = p
	}
	return p
}
