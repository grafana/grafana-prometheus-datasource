---
'grafana-prometheus-datasource': minor
---

Add experimental `QueryChunkedData`, which streams each series of a response as its own chunk. Grafana calls it only when a caller asks for chunked query results.
