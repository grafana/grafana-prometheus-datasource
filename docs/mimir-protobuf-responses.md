# Mimir protobuf query responses

The `prometheus.mimir-protobuf-responses` feature flag makes the Prometheus data
source ask Mimir for protobuf query responses instead of JSON. The plugin
decodes the protobuf response into the same data frames as the JSON response,
with less CPU and fewer allocations. The flag is off by default.

## Requirements

- Grafana 13.3.0 or later gives the plugin an OFREP endpoint. Set
  `provider = ofrep` and `url` in the `[feature_toggles.openfeature]` section of
  the Grafana configuration.
  With the default `static` provider, the flag is always off, and
  `[feature_toggles]` cannot turn it on.
- The data source points at Mimir. Other servers ignore the protobuf `Accept`
  header and send JSON, which the plugin reads as before.

## Turn the flag on

The flag is a boolean with the key `prometheus.mimir-protobuf-responses`, and
its default value is `false`.

The plugin evaluates the flag with its plugin ID as the targeting key, for
example `prometheus` or `grafana-amazonprometheus-datasource` for a plugin that
embeds promlib. The evaluation context has no other attributes, so a rule can
target a plugin but not a stack or a user.

Each plugin process caches the answer for the `cache_ttl` of
`[feature_toggles.openfeature]` (1 minute by default). A query never waits for
the OFREP server. It reads the cached answer, while one request in the
background refreshes an expired answer. Before the first answer arrives, the
flag is off.

If the OFREP server cannot be reached, or it returns a server, authentication or
rate-limit error, the plugin keeps the last answer. It keeps that answer for up
to 10 minutes after the answer expires, and tries again after the `cache_ttl` or
1 minute, whichever is shorter. Any other failure, for example a flag that does
not exist, turns the flag off at once.

## What changes when the flag is on

- Instant and range queries send
  `Accept: application/vnd.mimir.queryresponse+protobuf, application/json;q=0.9`.
  Exemplar queries and resource calls stay on JSON.
- An instant query that returns one table frame, such as a table panel or
  Explore, stays on JSON, because the protobuf decoder returns one frame per
  series.
- A data source with query stats turned on, or with `stats` in its custom query
  parameters, stays on JSON, because a protobuf response has no stats.
- A chunked query (`QueryChunkedData`) stays on JSON, because the plugin writes
  each JSON series as it reads it, and the protobuf decoder returns all frames
  at once.
- The plugin selects the decoder from the response `Content-Type`. Mimir sends
  errors as JSON.

The frames are the same as from a JSON response, with two exceptions:

- A `-0` sample arrives as `0`.
- An instant vector that has both float and native histogram series lists the
  float series first.

## Monitor the flag

`grafana_prometheus_plugin_backend_query_response_format_count` counts the
query responses that the plugin decodes. Its `format` label is `json` or
`mimir_protobuf`. Grafana serves the metrics of the plugin process at
`/api/plugins/prometheus/metrics`.

## Try it locally

`npm run server:mimir-protobuf` starts Mimir, an OFREP server (flagd) and
Grafana with the OFREP provider. See [DEVELOPMENT.md](../DEVELOPMENT.md).
