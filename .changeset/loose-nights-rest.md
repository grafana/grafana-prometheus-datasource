---
'grafana-prometheus-datasource': patch
---

Add experimental `QueryData.ExecuteChunked`, which runs the queries as `Execute` does and writes each series as its own chunk. Nothing calls it yet.
