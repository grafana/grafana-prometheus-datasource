---
'grafana-prometheus-datasource': minor
---

Add a natural language mode to Explore's Prometheus query editor, opened from the "Natural language" editor mode. It only appears when the grafana-assistant-app provides the natural language query component. The mode sends the prompt and the datasource's metric and label names to the Grafana Assistant's classifier model to build the query.
