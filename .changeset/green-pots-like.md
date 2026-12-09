---
'grafana-prometheus-datasource': patch
---

Add `converter.Options.OnFrame`, which receives each matrix or vector series once the next one is read, so a caller can send series one at a time. With it unset, the output is unchanged.
