---
'grafana-prometheus-datasource': patch
---

Add experimental `Service.QueryChunkedData`, which writes each series of a query as its own chunk.
