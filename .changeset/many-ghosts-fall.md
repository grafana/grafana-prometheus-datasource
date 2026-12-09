---
'grafana-prometheus-datasource': patch
---

Add `BenchmarkExecuteVsExecuteChunked`, which compares the peak heap, time and allocations of `Execute` and `ExecuteChunked`.
