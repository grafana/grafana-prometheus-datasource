package instrumentation

import (
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
)

// Feature flag evaluation outcomes for UpdateFeatureFlagEvaluationMetrics. A query counts hit, pending before the first
// answer, or unconfigured. Each OFREP request counts miss or error, so miss plus error is the number of OFREP requests.
const (
	FlagOutcomeHit          = "hit"
	FlagOutcomePending      = "pending"
	FlagOutcomeMiss         = "miss"
	FlagOutcomeError        = "error"
	FlagOutcomeUnconfigured = "unconfigured"
)

var (
	featureFlagEvaluationCounter = promauto.NewCounterVec(prometheus.CounterOpts{
		Namespace: "grafana",
		Name:      "prometheus_plugin_backend_feature_flag_evaluations_total",
		Help:      "The total amount of feature flag evaluations, by flag and outcome (hit, pending, miss, error, unconfigured)",
	}, []string{"flag", "outcome"})

	featureFlagRequestDuration = promauto.NewHistogramVec(prometheus.HistogramOpts{
		Namespace: "grafana",
		Name:      "prometheus_plugin_backend_feature_flag_request_duration_seconds",
		Help:      "The duration of OFREP feature flag requests in seconds",
		Buckets:   []float64{.0005, .001, .0025, .005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5},
	}, []string{"flag"})
)

// UpdateFeatureFlagEvaluationMetrics records one feature flag evaluation with its outcome.
func UpdateFeatureFlagEvaluationMetrics(flag, outcome string) {
	featureFlagEvaluationCounter.WithLabelValues(flag, outcome).Inc()
}

// UpdateFeatureFlagRequestMetrics records the duration of one OFREP feature flag request.
func UpdateFeatureFlagRequestMetrics(flag string, duration time.Duration) {
	featureFlagRequestDuration.WithLabelValues(flag).Observe(duration.Seconds())
}
