---
'grafana-prometheus-datasource': patch
---

Move the status check, the unexpected-response error and the first-frame metadata out of `parseResponse` into helpers, so the chunked query path can share them. No change in query results.
