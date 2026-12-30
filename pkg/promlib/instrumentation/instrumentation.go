package instrumentation

import (
	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
)

var (
	pluginRequestCounter = promauto.NewCounterVec(prometheus.CounterOpts{
		Namespace: "grafana",
		Name:      "prometheus_plugin_backend_request_count",
		Help:      "The total amount of prometheus backend plugin requests",
	}, []string{"endpoint", "status", "errorSource"})

	jsonDataLenientTypeCounter = promauto.NewCounterVec(prometheus.CounterOpts{
		Namespace: "grafana",
		Name:      "prometheus_plugin_backend_jsondata_lenient_type_count",
		Help:      "The total amount of datasource jsonData values that did not match their declared type",
	}, []string{"from", "to", "outcome"})

	replySizeGuardCounter = promauto.NewCounter(prometheus.CounterOpts{
		Namespace: "grafana",
		Name:      "prometheus_plugin_backend_reply_size_guard_rejected_count",
		Help:      "The total amount of query replies failed because they were too large to send to Grafana",
	})

	seriesLimitExceededCounter = promauto.NewCounter(prometheus.CounterOpts{
		Namespace: "grafana",
		Name:      "prometheus_plugin_backend_series_limit_exceeded_count",
		Help:      "The total amount of query results that held more series than the series limit",
	})

	queryPanicCounter = promauto.NewCounter(prometheus.CounterOpts{
		Namespace: "grafana",
		Name:      "prometheus_plugin_backend_query_panic_count",
		Help:      "The total amount of query panics that the plugin recovered from and returned as query errors",
	})

	queryResponseFormatCounter = promauto.NewCounterVec(prometheus.CounterOpts{
		Namespace: "grafana",
		Name:      "prometheus_plugin_backend_query_response_format_count",
		Help:      "The total amount of query responses decoded, by response format",
	}, []string{"format"})
)

// Query response formats for UpdateQueryResponseFormatMetrics.
const (
	FormatJSON          = "json"
	FormatMimirProtobuf = "mimir_protobuf"
)

const (
	StatusOK    = "ok"
	StatusError = "error"

	EndpointCallResource = string(backend.EndpointCallResource)
	EndpointQueryData    = string(backend.EndpointQueryData)

	PluginSource   = "plugin"
	ExternalSource = "external"
	DatabaseSource = "database"
	NoneSource     = "none"
)

func UpdateQueryDataMetrics(err error, resp *backend.QueryDataResponse) {
	status := backend.RequestStatusFromQueryDataResponse(resp, err).String()
	errorSource := getErrorSource(err, resp)

	pluginRequestCounter.WithLabelValues(EndpointQueryData, status, errorSource).Inc()
}

// UpdateJsonDataLenientTypeMetrics records a jsonData value that didn't match its declared
// type. outcome is "coerced" when the value could still be read, "dropped" when it could not.
func UpdateJsonDataLenientTypeMetrics(fromValueType, toValueType, outcome string) {
	jsonDataLenientTypeCounter.WithLabelValues(fromValueType, toValueType, outcome).Inc()
}

// UpdateReplySizeGuardMetrics records a query reply failed because it was too large to send to Grafana.
func UpdateReplySizeGuardMetrics() {
	replySizeGuardCounter.Inc()
}

// UpdateSeriesLimitExceededMetrics records a query result that held more series than the series limit.
func UpdateSeriesLimitExceededMetrics() {
	seriesLimitExceededCounter.Inc()
}

// UpdateQueryResponseFormatMetrics records the format of a query response that the plugin decodes.
func UpdateQueryResponseFormatMetrics(format string) {
	queryResponseFormatCounter.WithLabelValues(format).Inc()
}

// UpdateQueryPanicMetrics records a query panic that the plugin recovered from.
func UpdateQueryPanicMetrics() {
	queryPanicCounter.Inc()
}

func getErrorSource(err error, resp *backend.QueryDataResponse) string {
	if err != nil {
		return PluginSource
	}

	// If there is different errorSource from the list of responses, we want to return the most severe one.
	// The priority order is: pluginSource > databaseSource > externalSource > noneSource
	var errorSource = NoneSource
	for _, res := range resp.Responses {
		responseErrorSource := getErrorSourceForResponse(res)

		if responseErrorSource == PluginSource {
			return PluginSource
		}

		if responseErrorSource == DatabaseSource {
			errorSource = DatabaseSource
		}

		if responseErrorSource == ExternalSource && errorSource == NoneSource {
			errorSource = ExternalSource
		}
	}

	return errorSource
}

func getErrorSourceForResponse(res backend.DataResponse) string {
	if res.Error != nil {
		if backend.RequestStatusFromError(res.Error) == backend.RequestStatusCancelled {
			return NoneSource
		}
		if res.ErrorSource != backend.ErrorSourceDownstream {
			return PluginSource
		}
		if isAuthStatus(res.Status) {
			return ExternalSource
		}
		return DatabaseSource
	}

	if res.Status >= 500 {
		return DatabaseSource
	}

	if res.Status >= 400 {
		if isAuthStatus(res.Status) {
			return ExternalSource
		}

		return PluginSource
	}

	return NoneSource
}

func isAuthStatus(status backend.Status) bool {
	return status == 401 || status == 402 || status == 403 || status == 407
}
