---
'grafana-prometheus-datasource': patch
---

Allow the `api/v1/search/metadata` resource path. The resource path allowlist allowed the `metric_names`, `label_names` and `label_values` search endpoints, but refused the metadata search endpoint with HTTP 403.
