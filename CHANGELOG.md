# grafana-prometheus-datasource

## 13.4.0

🚀 Add experimental `QueryChunkedData`, which streams each series of a response as its own chunk. Grafana calls it only when a caller asks for chunked query results. ([#485](https://github.com/grafana/grafana-prometheus-datasource/pull/485))

🚀 Add a natural language mode to Explore's Prometheus query editor, opened from the "Natural language" editor mode. It only appears when the grafana-assistant-app provides the natural language query component. The mode sends the prompt and the datasource's metric and label names to the Grafana Assistant's classifier model to build the query. ([#477](https://github.com/grafana/grafana-prometheus-datasource/pull/477))

⚙️ Update grafana-plugin-sdk-go to v0.303.2. ([#480](https://github.com/grafana/grafana-prometheus-datasource/pull/480))

🐛 Add a series limit. When Grafana sends `GF_SERIES_LIMIT` in the plugin configuration, a query result with more series than the limit fails with a downstream error before its frames are built. ([#440](https://github.com/grafana/grafana-prometheus-datasource/pull/440))

🐛 Prometheus: Stream the per-series frames of an instant table query whose series share few label names ([#487](https://github.com/grafana/grafana-prometheus-datasource/pull/487))

🐛 Add experimental `Service.QueryChunkedData`, which writes each series of a query as its own chunk. ([#485](https://github.com/grafana/grafana-prometheus-datasource/pull/485))

🐛 Move the status check, the unexpected-response error and the first-frame metadata out of `parseResponse` into helpers, so the chunked query path can share them. No change in query results. ([#482](https://github.com/grafana/grafana-prometheus-datasource/pull/482))

🐛 Add `converter.Options.OnFrame`, which receives each matrix or vector series once the next one is read, so a caller can send series one at a time. With it unset, the output is unchanged. ([#481](https://github.com/grafana/grafana-prometheus-datasource/pull/481))

🐛 Add experimental `QueryData.ExecuteChunked`, which runs the queries as `Execute` does and writes each series as its own chunk. Nothing calls it yet.

🐛 Add `BenchmarkExecuteVsExecuteChunked`, which compares the peak heap, time and allocations of `Execute` and `ExecuteChunked`.

🐛 Add `npm run server:chunked`, a dev environment with Grafana nightly and chunked query streaming turned on. ([#483](https://github.com/grafana/grafana-prometheus-datasource/pull/483))

## 13.3.2

🐛 Return one frame per series for an instant `longVector` result whose series share few label names. The numeric-long frame holds a cell for every series and label name, so for these results it grew much larger than the reply.

## 13.3.1

🐛 Bump fast-uri to 3.1.9 in the lockfile. ([#460](https://github.com/grafana/grafana-prometheus-datasource/pull/460))

🐛 Ask the backend for one numeric-long frame for instant queries that show as a table (table format, or Explore). The table is the same as before, and a query with many series uses much less memory.

🐛 Return an instant vector as one numeric-long frame when the query sets `longVector`, with null in a label column for a series that lacks the label. Alert queries ignore `longVector` and keep one frame per series.

🐛 Return a query error instead of stopping the plugin process when a query panics, and count it in `grafana_prometheus_plugin_backend_query_panic_count`. Each query, and each of its instant, range and exemplar requests, runs on a goroutine that the SDK's panic recovery does not reach. ([#455](https://github.com/grafana/grafana-prometheus-datasource/pull/455))

🐛 Count a query whose response holds an error as `status="error"` or `status="cancelled"` in `grafana_prometheus_plugin_backend_request_count`, not as `status="ok"`. Label an error that the Prometheus server returns `errorSource="database"`, or `errorSource="external"` for an authentication status, not `errorSource="plugin"`. Label a cancelled query `errorSource="none"`.

🐛 Serve each data source from one instance cache, so a data source no longer adds a second cache, a cleanup goroutine and a second count to the `plugins_active_instances` gauge. Add `NewServiceFactory` for callers that cache instances themselves, and close an instance's idle connections when the SDK evicts or replaces it.

## 13.3.0

🚀 Ship the query type schema in the plugin package so that Grafana can serve it ([#442](https://github.com/grafana/grafana-prometheus-datasource/pull/442))

🐛 Fix query editor crash on queries with Range and Instant both enabled outside Explore and the panel editor (e.g. Notebooks) ([#450](https://github.com/grafana/grafana-prometheus-datasource/pull/450))

⚙️ Update grafana-plugin-sdk-go to v0.302.0, which lowers the memory that encoding large query responses holds. Remove `ValidateAdmission`, `MutateAdmission` and `ConvertObjects` from `Service`, because the SDK no longer has the experimental admission and conversion hooks. ([#449](https://github.com/grafana/grafana-prometheus-datasource/pull/449))

🐛 Build the Search API resource URL with `buildResourcesDatasourceUrl` so it follows Grafana's datasource API routing, falling back to the legacy URL on older Grafana runtimes. Also send the datasource request headers (`X-Plugin-Id`, `X-Datasource-Uid`) with these requests. ([#454](https://github.com/grafana/grafana-prometheus-datasource/pull/454))

## 13.2.7

🐛 Fix security vulnerability (CVE-2026-78661)

🐛 Fix browser freeze when a query with the Auto legend returns many series ([#395](https://github.com/grafana/grafana-prometheus-datasource/pull/395))

🐛 Select the exact match on Enter in the query builder metric, label name and label value fields, instead of the first option in sorted order. ([#430](https://github.com/grafana/grafana-prometheus-datasource/pull/430))

## 13.2.6

🐛 Enable publish-and-deployed ([#426](https://github.com/grafana/grafana-prometheus-datasource/pull/426))

🐛 Fix config editor crash when exemplarTraceIdDestinations is provisioned as a non-array value. The value is now ignored, matching the backend, and a warning is shown. ([#418](https://github.com/grafana/grafana-prometheus-datasource/pull/418))

🐛 Fix query editor crash when incrementalQueryOverlapWindow is provisioned as a non-string value. ([#417](https://github.com/grafana/grafana-prometheus-datasource/pull/417))

🐛 resource path backend allowlist ([#426](https://github.com/grafana/grafana-prometheus-datasource/pull/426))

🐛 Fix label-value suggestions returning HTTP 405 for data sources configured to use POST. ([#406](https://github.com/grafana/grafana-prometheus-datasource/pull/406))

⚙️ Chore: dependency updates

🐛 Always send ad hoc group by keys to the backend. They were gated on the removed `groupByVariable` and `dashboardUnifiedDrilldownControls` feature toggles, so group by stopped applying to Prometheus queries. ([#404](https://github.com/grafana/grafana-prometheus-datasource/pull/404))

🐛 Fix a connection freeze between Grafana and the plugin under heavy query load by updating google.golang.org/grpc to v1.85.0 ([grpc/grpc-go#9330](https://github.com/grpc/grpc-go/issues/9330)) ([#405](https://github.com/grafana/grafana-prometheus-datasource/pull/405))

## 13.2.5

🐛 Bump backend dependency ([#400](https://github.com/grafana/grafana-prometheus-datasource/pull/400))

🐛 Disable publish workflows ([#354](https://github.com/grafana/grafana-prometheus-datasource/pull/354))

🐛 Let a host insert text at the Prometheus code editor's cursor through the internal unstable_queryEditorInsertionV1 prop. ([#390](https://github.com/grafana/grafana-prometheus-datasource/pull/390))

## 13.2.4

🐛 Update Go to 1.27.3. ([#380](https://github.com/grafana/grafana-prometheus-datasource/pull/380))

🐛 Fix security vulnerability CVE-2026-102990 by overriding basic-ftp to ^6.2.1 ([#386](https://github.com/grafana/grafana-prometheus-datasource/pull/386))

🐛 Fix security vulnerabilities (CVE-2026-93749, CVE-2026-17495)

🐛 Keep the error source of failed resource and Search API requests. Timeouts, cancellations, connection errors and other downstream errors from these requests are now reported as downstream, not as plugin errors. ([#388](https://github.com/grafana/grafana-prometheus-datasource/pull/388))

🐛 Update contributing docs ([#380](https://github.com/grafana/grafana-prometheus-datasource/pull/380))

🐛 Update MonacoQueryField to respect the theme.components.height.md variable ([#378](https://github.com/grafana/grafana-prometheus-datasource/pull/378))

## 13.2.3

🐛 Cap Metrics Explorer search results and show when the list is incomplete. ([#365](https://github.com/grafana/grafana-prometheus-datasource/pull/365))

🐛 Preserve label values when switching between Prometheus Builder and Code modes ([#358](https://github.com/grafana/grafana-prometheus-datasource/pull/358))

🐛 Load metric combobox names in alphabetical order without metadata. ([#369](https://github.com/grafana/grafana-prometheus-datasource/pull/369))

🐛 Show metric names as each search batch arrives. ([#363](https://github.com/grafana/grafana-prometheus-datasource/pull/363))

🐛 Stream Metrics Browser metric names from the Search API. ([#367](https://github.com/grafana/grafana-prometheus-datasource/pull/367))

🐛 Show suggestion batches as they arrive. ([#363](https://github.com/grafana/grafana-prometheus-datasource/pull/363))

## 13.2.2

🐛 added datasource config schema ([#228](https://github.com/grafana/grafana-prometheus-datasource/pull/228))

🐛 Fix security vulnerabilities (CVE-2026-84445) ([#366](https://github.com/grafana/grafana-prometheus-datasource/pull/366))

## 13.2.1

🐛 Improve Search API ranking and bound streamed response memory

🐛 Use the Search API for metric and label discovery

## 13.2.0

🐛 Support PromQL anchored and smoothed range selectors in the query builder, code editor, scope filtering, and label suggestions. ([#343](https://github.com/grafana/grafana-prometheus-datasource/pull/343))

⚙️ Chore: align Grafana peer ranges to >=12.3.0 so they match grafanaDependency and the required @grafana/i18n peer ([#340](https://github.com/grafana/grafana-prometheus-datasource/pull/340))

🐛 Fix config editor crash when customQueryParameters is provisioned as a non-string value. ([#347](https://github.com/grafana/grafana-prometheus-datasource/pull/347))

🐛 Default to POST for POST-friendly metadata endpoints (e.g. /api/v1/labels) when no HTTP method is configured, matching the config editor's default. ([#322](https://github.com/grafana/grafana-prometheus-datasource/pull/322))

🐛 Recognise native-histogram trim operators (</, >/) in the PromQL query editor by bumping @prometheus-io/lezer-promql to 0.313.3 ([#338](https://github.com/grafana/grafana-prometheus-datasource/pull/338))

🐛 Fall back to standard Prometheus discovery when the Search API is unavailable ([#348](https://github.com/grafana/grafana-prometheus-datasource/pull/348))

🐛 Parse datasource jsonData once per instance construction instead of independently in the transport, query handler, and resource handler. Reduces redundant parsing/logging. ([#341](https://github.com/grafana/grafana-prometheus-datasource/pull/341))

🐛 Add NDJSON search stream parser and error taxonomy ([#337](https://github.com/grafana/grafana-prometheus-datasource/pull/337))

🐛 Add the typed Search API client for metric and label discovery ([#342](https://github.com/grafana/grafana-prometheus-datasource/pull/342))

🐛 Add the chunked transport bridge for the Search API stream and require @grafana/runtime >=11.6.0 ([#338](https://github.com/grafana/grafana-prometheus-datasource/pull/338))

🐛 Fix: Stop rejecting loosely-typed jsonData (e.g. `"true"` for a boolean, `"1000"` for a number) so datasources provisioned with off-spec values load instead of failing every query and health check. `timeInterval`, `queryTimeout` and `httpMethod` still reject a wrong type. ([#310](https://github.com/grafana/grafana-prometheus-datasource/pull/310))

**Breaking (Go API):** affected `models.PromOptions` fields move from plain `string`/`bool`/`float64`/`*int64` to named lenient types with the same JSON encoding. Passing one to a `string`/`bool`/`float64` parameter now needs an explicit conversion. See [#310](https://github.com/grafana/grafana-prometheus-datasource/pull/310) for details. ([#310](https://github.com/grafana/grafana-prometheus-datasource/pull/310))

🐛 Surface Mimir query stats in the Inspector's Stats tab ([#319](https://github.com/grafana/grafana-prometheus-datasource/pull/319))

🐛 Adapt the Search API client to the resource client contract ([#344](https://github.com/grafana/grafana-prometheus-datasource/pull/344))

🐛 Implement Search API toggle in configuration editor ([#350](https://github.com/grafana/grafana-prometheus-datasource/pull/))

🐛 Request gzip for resource calls to prevent failures caused by forwarding the browser's Accept-Encoding to upstream servers ([#334](https://github.com/grafana/grafana-prometheus-datasource/pull/334))

## 13.1.9

🐛 Add an internal, experimental PromQL coauthoring capability for the Monaco code editor, including its Grafana Core exposed-surface integration. ([#308](https://github.com/grafana/grafana-prometheus-datasource/pull/308))

🐛 Update broken dependency tree ([#328](https://github.com/grafana/grafana-prometheus-datasource/pull/328))

## 13.1.8

⚙️ Bump grafana-plugin-sdk-go to v0.295.0, which sets a user agent on all outgoing HTTP requests ([#302](https://github.com/grafana/grafana-prometheus-datasource/pull/302))

⚙️ Bump grafana-plugin-sdk-go v0.296.1 ([#289](https://github.com/grafana/grafana-prometheus-datasource/pull/289))

🐛 fix(QueryCache): cache relative-offset queries, not just 'now' ([#285](https://github.com/grafana/grafana-prometheus-datasource/pull/285))

🐛 fix(QueryBuilder): prevent sum by second label from reverting on add ([#300](https://github.com/grafana/grafana-prometheus-datasource/pull/300))

🐛 Introduce more devenv options for easier and more comprehensive development ([#301](https://github.com/grafana/grafana-prometheus-datasource/pull/301))

⚙️ Chore: Bump vulnerable frontend dependencies (js-cookie, serialize-javascript, ws, uuid, form-data, brace-expansion, fast-uri, ip-address) ([#307](https://github.com/grafana/grafana-prometheus-datasource/pull/307))

🐛 Removing abstraction related logic. Abstraction PoC has concluded, cleaning up relevant code. ([#318](https://github.com/grafana/grafana-prometheus-datasource/pull/318))

🐛 Send resource requests through `DataSourceWithBackend`. `metadataRequest` now uses `getResource`/`postResource` instead of building the legacy `/api/datasources/uid/<uid>/resources` URL by hand, so resource calls follow whichever resource API the Grafana instance is configured to use. Its response shape is unchanged. The unused `_request` method has been removed.

🐛 Improve numeric value parsing performance ([#289](https://github.com/grafana/grafana-prometheus-datasource/pull/289))

🐛 Bump go v1.26.7 ([#289](https://github.com/grafana/grafana-prometheus-datasource/pull/289))

🐛 Improve histogram parsing performance ([#289](https://github.com/grafana/grafana-prometheus-datasource/pull/289))

🐛 Add search api support ([#289](https://github.com/grafana/grafana-prometheus-datasource/pull/289))

🐛 Improve changeset creation ([#289](https://github.com/grafana/grafana-prometheus-datasource/pull/289))

🐛 Fix: Convert 'one of' ad hoc filters for label lookups. Multi-value `=|` / `!=|` ad hoc filters previously broke `getTagKeys` / `getTagValues` with a Prometheus parse error and silently dropped all but the first selected value. ([#297](https://github.com/grafana/grafana-prometheus-datasource/pull/297))

## 13.1.7

🐛 Use npm as package manager ([#272](https://github.com/grafana/grafana-prometheus-datasource/pull/272))

⚙️ Bump grafana-plugin-sdk-go to v0.294.0, enabling diagnostic bundle HTTP capture ([#288](https://github.com/grafana/grafana-prometheus-datasource/pull/288))

🐛 Fix: force GET method for /api/v1/status/buildinfo to prevent 405 errors on POST-configured datasources ([#293](https://github.com/grafana/grafana-prometheus-datasource/pull/293))

## 13.1.6

🐛 Dependency updates ([#91](https://github.com/grafana/grafana-prometheus-datasource/pull/91))

⚙️ Chore: Remove moment and moment-timezone deps ([#264](https://github.com/grafana/grafana-prometheus-datasource/pull/264))

🐛 Fix: fetch metrics on series limit blur instead of change ([#221](https://github.com/grafana/grafana-prometheus-datasource/pull/221))

🐛 Add hover titles for label filter operators ([#91](https://github.com/grafana/grafana-prometheus-datasource/pull/91))

⚙️ Chore: Remove moment and moment-timezone deps ([#264](https://github.com/grafana/grafana-prometheus-datasource/pull/264))

🐛 Revert bundling of Assistant ([#91](https://github.com/grafana/grafana-prometheus-datasource/pull/91))

🐛 Add interaction tracking for Query Explorer and Metrics Browser ([#238](https://github.com/grafana/grafana-prometheus-datasource/pull/238))

🐛 Query builder: associate each parameter label with its input so screen readers announce the field (a11y) ([#76](https://github.com/grafana/grafana-prometheus-datasource/pull/76))

🐛 Preserve non-`le` labels in heatmap frame names. When a histogram is queried with grouping labels (e.g. `sum by (le, foo) (some_metric_bucket)`) and rendered as a Heatmap, merged frames were named after the lowest `le` bucket value and dropped the other labels, so the legend showed `0.005`, `0.01`, … for every grouping instead of `{foo="bar"}`, `{foo="baz"}`. The merged-frame name is now built from the non-`le` labels so each partition reflects its label set. ([#186](https://github.com/grafana/grafana-prometheus-datasource/pull/186))

🐛 Fix incremental querying emitting DataFrames whose `length` did not match the trimmed field values, producing invalid frames that could crash downstream consumers such as the heatmap panel. ([#241](https://github.com/grafana/grafana-prometheus-datasource/pull/241))

## 13.1.5

🐛 Updating CI/CD workflows ([#228](https://github.com/grafana/grafana-prometheus-datasource/pull/228))

🐛 Fix: Strip stale encoding headers and forward only allowlisted Grafana headers upstream ([#232](https://github.com/grafana/grafana-prometheus-datasource/pull/232))

🐛 Fix: Forward caching headers for suggestions endpoint ([#234](https://github.com/grafana/grafana-prometheus-datasource/pull/234))

## 13.1.4

🐛 Fix forwarding Grafana HTTP headers (X-Dashboard-*, X-Grafana-*) to upstream database ([#229](https://github.com/grafana/grafana-prometheus-datasource/pull/229))

## 13.1.3

🐛 Bump grafana-plugin-sdk-go version to v0.292.2 ([#226](https://github.com/grafana/grafana-prometheus-datasource/pull/226))

## 13.1.2

🐛 Bump go version to v1.26.4

🐛 Harden security of dependencies

## 13.1.1

🐛 Enable scheduled task creation in Crowdin workflow

🐛 Add keywords in plugin.json

🐛 disable yarn scripts

🐛 Add publish-and-deploy job

🐛 Add more rc files to disable running scripts

🐛 Implement i18n support

🐛 Introduce changesets

🐛 Update golangci-lint-version to 2.11.0 in push workflow

🐛 Bump go version to v1.26.3
