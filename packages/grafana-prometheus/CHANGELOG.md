# Changelog

## 13.3.0

🚀 Add a natural language mode to Explore's Prometheus query editor, opened from the "Natural language" editor mode. It only appears when the grafana-assistant-app provides the natural language query component. The mode sends the prompt and the datasource's metric and label names to the Grafana Assistant's classifier model to build the query. ([#477](https://github.com/grafana/grafana-prometheus-datasource/pull/477))

## 13.2.6

🐛 Ask the backend for one numeric-long frame for instant queries that show as a table (table format, or Explore). The table is the same as before, and a query with many series uses much less memory.

## 13.2.5

🐛 Fix query editor crash on queries with Range and Instant both enabled outside Explore and the panel editor (e.g. Notebooks) ([#450](https://github.com/grafana/grafana-prometheus-datasource/pull/450))

🐛 Build the Search API resource URL with `buildResourcesDatasourceUrl` so it follows Grafana's datasource API routing, falling back to the legacy URL on older Grafana runtimes. Also send the datasource request headers (`X-Plugin-Id`, `X-Datasource-Uid`) with these requests. ([#454](https://github.com/grafana/grafana-prometheus-datasource/pull/454))

## 13.2.4

🐛 Fix browser freeze when a query with the Auto legend returns many series ([#395](https://github.com/grafana/grafana-prometheus-datasource/pull/395))

🐛 Select the exact match on Enter in the query builder metric, label name and label value fields, instead of the first option in sorted order. ([#430](https://github.com/grafana/grafana-prometheus-datasource/pull/430))

## 13.2.3

🐛 Fix config editor crash when exemplarTraceIdDestinations is provisioned as a non-array value. The value is now ignored, matching the backend, and a warning is shown. ([#418](https://github.com/grafana/grafana-prometheus-datasource/pull/418))

🐛 Fix query editor crash when incrementalQueryOverlapWindow is provisioned as a non-string value. ([#417](https://github.com/grafana/grafana-prometheus-datasource/pull/417))

🐛 Let a host insert text at the Prometheus code editor's cursor through the internal unstable_queryEditorInsertionV1 prop. ([#390](https://github.com/grafana/grafana-prometheus-datasource/pull/390))

🐛 Always send ad hoc group by keys to the backend. They were gated on the removed `groupByVariable` and `dashboardUnifiedDrilldownControls` feature toggles, so group by stopped applying to Prometheus queries. ([#404](https://github.com/grafana/grafana-prometheus-datasource/pull/404))

## 13.2.2

🐛 Cap Metrics Explorer search results and show when the list is incomplete. ([#365](https://github.com/grafana/grafana-prometheus-datasource/pull/365))

🐛 Show suggestion batches as they arrive. ([#363](https://github.com/grafana/grafana-prometheus-datasource/pull/363))

🐛 Load metric combobox names in alphabetical order without metadata. ([#369](https://github.com/grafana/grafana-prometheus-datasource/pull/369))

🐛 Stream Metrics Browser metric names from the Search API. ([#367](https://github.com/grafana/grafana-prometheus-datasource/pull/367))

🐛 Preserve label values when switching between Prometheus Builder and Code modes ([#358](https://github.com/grafana/grafana-prometheus-datasource/pull/358))

🐛 Show metric names as each search batch arrives. ([#364](https://github.com/grafana/grafana-prometheus-datasource/pull/364))

## 13.2.1

🐛 Improve Search API ranking and bound streamed response memory

🐛 Use the Search API for metric and label discovery

## 13.2.0

🐛 Implement Search API toggle in configuration editor ([#350](https://github.com/grafana/grafana-prometheus-datasource/pull/350))

🐛 Recognise native-histogram trim operators (</, >/) in the PromQL query editor by bumping @prometheus-io/lezer-promql to 0.313.3 ([#338](https://github.com/grafana/grafana-prometheus-datasource/pull/338))

🐛 Support PromQL anchored and smoothed range selectors in the query builder, code editor, scope filtering, and label suggestions. ([#343](https://github.com/grafana/grafana-prometheus-datasource/pull/343))

🐛 Fix config editor crash when customQueryParameters is provisioned as a non-string value. ([#347](https://github.com/grafana/grafana-prometheus-datasource/pull/347))

🐛 Default to POST for POST-friendly metadata endpoints (e.g. /api/v1/labels) when no HTTP method is configured, matching the config editor's default. ([#322](https://github.com/grafana/grafana-prometheus-datasource/pull/322))

🐛 Add NDJSON search stream parser and error taxonomy ([#337](https://github.com/grafana/grafana-prometheus-datasource/pull/337))

🐛 Fall back to standard Prometheus discovery when the Search API is unavailable ([#348](https://github.com/grafana/grafana-prometheus-datasource/pull/348))

🐛 Add the typed Search API client for metric and label discovery ([#342](https://github.com/grafana/grafana-prometheus-datasource/pull/342))

🐛 Adapt the Search API client to the resource client contract ([#344](https://github.com/grafana/grafana-prometheus-datasource/pull/344))

⚙️ Chore: align Grafana peer ranges to >=12.3.0 so they match grafanaDependency and the required @grafana/i18n peer ([#340](https://github.com/grafana/grafana-prometheus-datasource/pull/340))

🐛 Add the chunked transport bridge for the Search API stream and require @grafana/runtime >=11.6.0 ([#338](https://github.com/grafana/grafana-prometheus-datasource/pull/338))

## 13.1.14

🐛 Add an internal, experimental PromQL coauthoring capability for the Monaco code editor, including its Grafana Core exposed-surface integration. ([#308](https://github.com/grafana/grafana-prometheus-datasource/pull/308))

🐛 Update broken dependency tree ([#328](https://github.com/grafana/grafana-prometheus-datasource/pull/328))

## 13.1.13

🐛 fix(QueryCache): cache relative-offset queries, not just 'now' ([#285](https://github.com/grafana/grafana-prometheus-datasource/pull/285))

🐛 fix(QueryBuilder): prevent sum by second label from reverting on add ([#300](https://github.com/grafana/grafana-prometheus-datasource/pull/300))

🐛 Send resource requests through `DataSourceWithBackend`. `metadataRequest` now uses `getResource`/`postResource` instead of building the legacy `/api/datasources/uid/<uid>/resources` URL by hand, so resource calls follow whichever resource API the Grafana instance is configured to use. Its response shape is unchanged. The unused `_request` method has been removed.

🐛 Fix: Convert 'one of' ad hoc filters for label lookups. Multi-value `=|` / `!=|` ad hoc filters previously broke `getTagKeys` / `getTagValues` with a Prometheus parse error and silently dropped all but the first selected value. ([#297](https://github.com/grafana/grafana-prometheus-datasource/pull/297))

## 13.1.12

🐛 Revert bundling of Assistant ([#269](https://github.com/grafana/grafana-prometheus-datasource/pull/269))

## 13.1.11

🐛 Unpin dependencies

## 13.1.10

🐛 Dependency updates

## 13.1.9

🐛 Add an opt-in query statistics setting ([#259](https://github.com/grafana/grafana-prometheus-datasource/pull/259))

## 13.1.8

🐛 Fix: fetch metrics on series limit blur instead of change ([#221](https://github.com/grafana/grafana-prometheus-datasource/pull/221))

🐛 Add hover titles for label filter operators ([#91](https://github.com/grafana/grafana-prometheus-datasource/pull/91))

⚙️ Chore: Remove moment and moment-timezone deps ([#264](https://github.com/grafana/grafana-prometheus-datasource/pull/264))

🐛 Add interaction tracking for Query Explorer and Metrics Browser ([#238](https://github.com/grafana/grafana-prometheus-datasource/pull/238))

🐛 Query builder: associate each parameter label with its input so screen readers announce the field (a11y) ([#76](https://github.com/grafana/grafana-prometheus-datasource/pull/76))

🐛 Preserve non-`le` labels in heatmap frame names. When a histogram is queried with grouping labels (e.g. `sum by (le, foo) (some_metric_bucket)`) and rendered as a Heatmap, merged frames were named after the lowest `le` bucket value and dropped the other labels, so the legend showed `0.005`, `0.01`, … for every grouping instead of `{foo="bar"}`, `{foo="baz"}`. The merged-frame name is now built from the non-`le` labels so each partition reflects its label set. ([#186](https://github.com/grafana/grafana-prometheus-datasource/pull/186))

🐛 Fix incremental querying emitting DataFrames whose `length` did not match the trimmed field values, producing invalid frames that could crash downstream consumers such as the heatmap panel. ([#241](https://github.com/grafana/grafana-prometheus-datasource/pull/241))

## 13.1.7

🐛 Add a `disableTypeBoth` flag to `PromQueryBuilderUIOptions` so embedders can remove the "Both" option from the query Type selector. ([#215](https://github.com/grafana/grafana-prometheus-datasource/pull/215))

🐛 Export resource clients (`LabelsApiClient`, `SeriesApiClient`, `BaseResourceClient`, `ResourceApiClient`) ([#215](https://github.com/grafana/grafana-prometheus-datasource/pull/215))

## 13.1.6

🐛 Add optional `uiOptions` and `formatOptions` props to PromQueryBuilderOptions. Defaults preserve current behavior, existing callers see no change.

🐛 Add unit coverage for the Monaco completion DataProvider (queryMetricNames regex/escape/error handling, metricNamesToMetrics, getHistory). Test-only, no user-facing change. ([#194](https://github.com/grafana/grafana-prometheus-datasource/pull/194))

🐛 Export applyModifyQuery as a standalone helper so consumers can apply QueryFixActions without instantiating PrometheusDatasource.

🐛 Remove dead client-side metric-name filtering from the code-editor autocomplete (internal cleanup, no user-facing change). ([#193](https://github.com/grafana/grafana-prometheus-datasource/pull/193))

🐛 Fix running frontend unit tests ([#192](https://github.com/grafana/grafana-prometheus-datasource/pull/192))

🐛 Monaco completion provider: include the offending value in NeverCaseError and replace magic numbers with named constants (internal cleanup, no user-facing change). ([#196](https://github.com/grafana/grafana-prometheus-datasource/pull/196))

🐛 Add unit coverage for query validation interpolated-query trace-back and out-of-range issue boundaries. Test-only, no user-facing change. ([#195](https://github.com/grafana/grafana-prometheus-datasource/pull/195))

## 13.1.5

🐛 Add max samples processed warning/error thresholds to the data source advanced settings, appended as query parameters on outbound Prometheus requests.

## 13.1.4

🐛 Fix Type query option misalignment in the query editor options panel on Grafana 13.1.0+

## 13.1.3

- Bundle `@grafana/assistant` into the library dist.

## (2024-02-16)

First public release. This release provides Prometheus exports in Grafana. Please be aware this is in the alpha state and there is likely to be breaking changes.
