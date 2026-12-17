# promlib

## 0.0.31

🐛 Move the status check, the unexpected-response error and the first-frame metadata out of `parseResponse` into helpers, so the chunked query path can share them. No change in query results. ([#482](https://github.com/grafana/grafana-prometheus-datasource/pull/482))

🐛 Add experimental `QueryData.ExecuteChunked`, which runs the queries as `Execute` does and writes each series as its own chunk. Nothing calls it yet.

🐛 Prometheus: Stream the per-series frames of an instant table query whose series share few label names ([#487](https://github.com/grafana/grafana-prometheus-datasource/pull/487))

⚙️ Update grafana-plugin-sdk-go to v0.303.2. ([#480](https://github.com/grafana/grafana-prometheus-datasource/pull/480))

🐛 Add a series limit. When Grafana sends `GF_SERIES_LIMIT` in the plugin configuration, a query result with more series than the limit fails with a downstream error before its frames are built. ([#440](https://github.com/grafana/grafana-prometheus-datasource/pull/440))

🐛 Add `converter.Options.OnFrame`, which receives each matrix or vector series once the next one is read, so a caller can send series one at a time. With it unset, the output is unchanged. ([#481](https://github.com/grafana/grafana-prometheus-datasource/pull/481))

🐛 Add `BenchmarkExecuteVsExecuteChunked`, which compares the peak heap, time and allocations of `Execute` and `ExecuteChunked`.

🐛 Add experimental `Service.QueryChunkedData`, which writes each series of a query as its own chunk. ([#485](https://github.com/grafana/grafana-prometheus-datasource/pull/485))

## 0.0.30

🐛 Return one frame per series for an instant `longVector` result whose series share few label names. The numeric-long frame holds a cell for every series and label name, so for these results it grew much larger than the reply.

## 0.0.29

🐛 Return an instant vector as one numeric-long frame when the query sets `longVector`, with null in a label column for a series that lacks the label. Alert queries ignore `longVector` and keep one frame per series.

🐛 Return a query error instead of stopping the plugin process when a query panics, and count it in `grafana_prometheus_plugin_backend_query_panic_count`. Each query, and each of its instant, range and exemplar requests, runs on a goroutine that the SDK's panic recovery does not reach. ([#455](https://github.com/grafana/grafana-prometheus-datasource/pull/455))

🐛 Count a query whose response holds an error as `status="error"` or `status="cancelled"` in `grafana_prometheus_plugin_backend_request_count`, not as `status="ok"`. Label an error that the Prometheus server returns `errorSource="database"`, or `errorSource="external"` for an authentication status, not `errorSource="plugin"`. Label a cancelled query `errorSource="none"`.

🐛 Serve each data source from one instance cache, so a data source no longer adds a second cache, a cleanup goroutine and a second count to the `plugins_active_instances` gauge. Add `NewServiceFactory` for callers that cache instances themselves, and close an instance's idle connections when the SDK evicts or replaces it.

## 0.0.28

⚙️ Update grafana-plugin-sdk-go to v0.302.0, which lowers the memory that encoding large query responses holds. Remove `ValidateAdmission`, `MutateAdmission` and `ConvertObjects` from `Service`, because the SDK no longer has the experimental admission and conversion hooks.

## 0.0.27

🐛 Fix security vulnerability (CVE-2026-78661)

## 0.0.26

🐛 resource path backend allowlist ([#426](https://github.com/grafana/grafana-prometheus-datasource/pull/426))

🐛 Fix label-value suggestions returning HTTP 405 for data sources configured to use POST. ([#406](https://github.com/grafana/grafana-prometheus-datasource/pull/406))

## 0.0.25

🐛 Fix a connection freeze between Grafana and the plugin under heavy query load by updating google.golang.org/grpc to v1.85.0 ([grpc/grpc-go#9330](https://github.com/grpc/grpc-go/issues/9330)) ([#405](https://github.com/grafana/grafana-prometheus-datasource/pull/405))

## 0.0.24

🐛 Bump brotli v1.2.7 ([#400](https://github.com/grafana/grafana-prometheus-datasource/pull/400))

🐛 Disable publish workflows ([#354](https://github.com/grafana/grafana-prometheus-datasource/pull/354))

## 0.0.23

🐛 Keep the error source of failed resource and Search API requests. Timeouts, cancellations, connection errors and other downstream errors from these requests are now reported as downstream, not as plugin errors. ([#388](https://github.com/grafana/grafana-prometheus-datasource/pull/388))

🐛 Update Go to 1.27.3.

## 0.0.22

🐛 Fix security vulnerabilities (CVE-2026-84445) ([#371](https://github.com/grafana/grafana-prometheus-datasource/pull/371))

🐛 Backend dependency updates ([#368](https://github.com/grafana/grafana-prometheus-datasource/pull/368))

## 0.0.21

🐛 added datasource config schema ([#228](https://github.com/grafana/grafana-prometheus-datasource/pull/228))

🐛 Fix security vulnerabilities (CVE-2026-84445) ([#366](https://github.com/grafana/grafana-prometheus-datasource/pull/366))

## 0.0.20

🐛 Support PromQL anchored and smoothed range selectors in the query builder, code editor, scope filtering, and label suggestions. ([#343](https://github.com/grafana/grafana-prometheus-datasource/pull/343))

🐛 Surface Mimir query stats in the Inspector's Stats tab ([#319](https://github.com/grafana/grafana-prometheus-datasource/pull/319))

🐛 Fix: Stop rejecting loosely-typed jsonData (e.g. `"true"` for a boolean, `"1000"` for a number) so datasources provisioned with off-spec values load instead of failing every query and health check. `timeInterval`, `queryTimeout` and `httpMethod` still reject a wrong type. ([#310](https://github.com/grafana/grafana-prometheus-datasource/pull/310))

**Breaking (Go API):** affected `models.PromOptions` fields move from plain `string`/`bool`/`float64`/`*int64` to named lenient types with the same JSON encoding. Passing one to a `string`/`bool`/`float64` parameter now needs an explicit conversion. See [#310](https://github.com/grafana/grafana-prometheus-datasource/pull/310) for details. ([#310](https://github.com/grafana/grafana-prometheus-datasource/pull/310))

🐛 Parse datasource jsonData once per instance construction instead of independently in the transport, query handler, and resource handler. Reduces redundant parsing/logging. ([#341](https://github.com/grafana/grafana-prometheus-datasource/pull/341))

🐛 Request gzip for resource calls to prevent failures caused by forwarding the browser's Accept-Encoding to upstream servers ([#334](https://github.com/grafana/grafana-prometheus-datasource/pull/334))

## 0.0.19

🐛 Improve histogram parsing performance ([#299](https://github.com/grafana/grafana-prometheus-datasource/pull/299))

🐛 Improve numeric value parsing performance ([#289](https://github.com/grafana/grafana-prometheus-datasource/pull/289))

🐛 Add search api backend support ([#304](https://github.com/grafana/grafana-prometheus-datasource/pull/304))

🐛 Bump go v1.26.7 and grafana-plugin-sdk-go v0.296.4 ([#251](https://github.com/grafana/grafana-prometheus-datasource/pull/251))

🐛 Removing abstraction related logic. Abstraction PoC has concluded, cleaning up relevant code. ([#318](https://github.com/grafana/grafana-prometheus-datasource/pull/318))

🐛 Improve numeric value parsing performance ([#289](https://github.com/grafana/grafana-prometheus-datasource/pull/289))

## 0.0.18

⚙️ Bump grafana-plugin-sdk-go to v0.294.0, enabling diagnostic bundle HTTP capture ([#288](https://github.com/grafana/grafana-prometheus-datasource/pull/288))

🐛 Fix: force GET method for /api/v1/status/buildinfo to prevent 405 errors on POST-configured datasources ([#293](https://github.com/grafana/grafana-prometheus-datasource/pull/293))

## 0.0.17

🐛 Request and expose Prometheus query statistics ([#259](https://github.com/grafana/grafana-prometheus-datasource/pull/259))

## 0.0.16

🐛 Improve benchmark tests

🐛 Re-add GetJsonData function ([#265](https://github.com/grafana/grafana-prometheus-datasource/pull/265))

## 0.0.15

🐛 Export CalculatePrometheusInterval so external datasources can reuse the Prometheus step/interval calculation ([#254](https://github.com/grafana/grafana-prometheus-datasource/pull/254))

## 0.0.14

🐛 added settings model for customQueryParameters, maxSamplesProcessedWarningThreshold, maxSamplesProcessedErrorThreshold ([#225](https://github.com/grafana/grafana-prometheus-datasource/pull/225))

⚙️ Bump grafana-plugin-sdk-go v0.292.2 to have support AlertForwarderMiddleware ([#226](https://github.com/grafana/grafana-prometheus-datasource/pull/226))

🐛 Enable forwarding http headers ([#229](https://github.com/grafana/grafana-prometheus-datasource/pull/229))

🐛 replace schemaless jsonData map with typed PromOptions model ([#220](https://github.com/grafana/grafana-prometheus-datasource/pull/220))

🐛 Fix GetSuggestions silently dropping X-Grafana-Cache so suggestion responses now respect the caller's cache-control directive. ([#234](https://github.com/grafana/grafana-prometheus-datasource/pull/234))

🐛 Fix resource-handler 500s caused by header/body mismatch and tighten upstream header forwarding. ([#232](https://github.com/grafana/grafana-prometheus-datasource/pull/232))

## 0.0.13

🐛 Bug: Fix running backend tests (#199)

🔐 Chore: Bump backend versions (#198)

🚀 feat: add max samples processed warning/error thresholds to Prometheus data source config (#78)

## 0.0.12

🔐 Dependency version bumps for security

🚀 Add support for decoding compressed responses (#93)

🔐 Chore: Bump go version to v1.26.3 (#92)

🚀 Schemads: Surface per-metric metadata via schemads TableMetadata (#79)

🚀 Add support for decoding compressed response bodies
