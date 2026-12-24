---
'grafana-prometheus-datasource': patch
---

Fix empty variable values with "Use series endpoint" enabled when a label matcher contains escaped characters, such as a multi-value variable with dots in its values.
