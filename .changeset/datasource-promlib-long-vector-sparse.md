---
'grafana-prometheus-datasource': patch
---

Return one frame per series for an instant `longVector` result whose series share few label names. The numeric-long frame holds a cell for every series and label name, so for these results it grew much larger than the reply.
