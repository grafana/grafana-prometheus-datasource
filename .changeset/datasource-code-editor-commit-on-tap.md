---
'grafana-prometheus-datasource': patch
---

Keep a query typed in the code editor when the next control is tapped straight away, such as the Builder mode switch, a panel editor tab or Save. The editor committed the query only when Monaco reported its blur, which Monaco does from a timer, so the tap reached the control first and the query was lost.
