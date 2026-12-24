package querydata

import (
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/grafana/grafana-plugin-sdk-go/data"
	jsoniter "github.com/json-iterator/go"

	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib/converter"
	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib/instrumentation"
	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib/models"
	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib/querydata/exemplar"
	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib/utils"
)

// seriesLimitConfigKey carries the [dataproxy] series_limit setting from Grafana.
const seriesLimitConfigKey = "GF_SERIES_LIMIT"

func (s *QueryData) seriesLimit(ctx context.Context) int {
	raw := config.GrafanaConfigFromContext(ctx).Get(seriesLimitConfigKey)
	if raw == "" {
		return 0
	}
	limit, err := strconv.Atoi(raw)
	if err != nil || limit < 0 {
		s.log.FromContext(ctx).Warn("Ignoring invalid series limit", "key", seriesLimitConfigKey, "value", raw)
		return 0
	}
	return limit
}

func isMimirProtobuf(contentType string) bool {
	mediaType, _, err := mime.ParseMediaType(contentType)
	return err == nil && mediaType == converter.MimirProtobufMediaType
}

func (s *QueryData) parseResponse(ctx context.Context, q *models.Query, res *http.Response, queryType models.TimeSeriesQueryType) backend.DataResponse {
	defer func() {
		if err := res.Body.Close(); err != nil {
			s.log.FromContext(ctx).Error("Failed to close response body", "err", err)
		}
	}()

	ctx, endSpan := utils.StartTrace(ctx, s.tracer, "datasource.prometheus.parseResponse")
	defer endSpan()

	switch {
	case isPrometheusResponse(res.StatusCode):
		// res.Body is read directly without calling utils.Decode because Go's
		// http.Transport transparently decompresses gzip responses when it
		// adds Accept-Encoding: gzip itself. At that point Content-Encoding is
		// removed from the response headers and the body is already plaintext.
		// The resource path (resource.go) requires an explicit utils.Decode call
		// because QueryResource sets Accept-Encoding: gzip on resource calls
		// itself, so the body arrives compressed and Go's transport does not
		// decompress it.
		// Query requests are always constructed fresh inside the plugin (client.go)
		// with no external Accept-Encoding, so Go's transparent decompression applies.
		opt := converter.Options{
			MaxSeries:  s.seriesLimit(ctx),
			LongVector: q.LongVector && queryType == models.InstantQueryType,
		}
		var r backend.DataResponse
		if isMimirProtobuf(res.Header.Get("Content-Type")) {
			instrumentation.UpdateQueryResponseFormatMetrics(instrumentation.FormatMimirProtobuf)
			r = converter.ReadMimirProtobufResult(res.Body, opt)
		} else {
			instrumentation.UpdateQueryResponseFormatMetrics(instrumentation.FormatJSON)
			r = converter.ReadPrometheusStyleResult(jsoniter.Parse(jsoniter.ConfigDefault, res.Body, 1024), opt)
		}
		if errors.Is(r.Error, converter.ErrMaxSeriesExceeded) {
			instrumentation.UpdateSeriesLimitExceededMetrics()
		}
		r.Status = backend.Status(res.StatusCode)

		// Add frame to attach metadata
		if len(r.Frames) == 0 && !q.ExemplarQuery {
			r.Frames = append(r.Frames, data.NewFrame(""))
		}

		// The ExecutedQueryString can be viewed in QueryInspector in UI
		for i, frame := range r.Frames {
			if frame.Meta != nil && frame.Meta.Type == data.FrameTypeNumericLong {
				addMetadataToLongFrame(q, frame)
			} else {
				addMetadataToMultiFrame(q, frame)
			}
			if i == 0 {
				addFirstFrameMetadata(q, frame, res.Header, queryType)
			}
		}

		if r.Error == nil {
			r = s.processExemplars(ctx, q, r)
		}

		return r
	default:
		return s.unexpectedResponse(ctx, q, res)
	}
}

// isPrometheusResponse reports whether Prometheus might return the status code, so that the body has its JSON
// format: https://prometheus.io/docs/prometheus/latest/querying/api/#format-overview
func isPrometheusResponse(statusCode int) bool {
	return statusCode >= http.StatusOK && statusCode < http.StatusMultipleChoices ||
		statusCode == http.StatusBadRequest ||
		statusCode == http.StatusUnprocessableEntity ||
		statusCode == http.StatusServiceUnavailable
}

// unexpectedResponse is the error response for a status code that Prometheus does not return. The body is not parsed.
func (s *QueryData) unexpectedResponse(ctx context.Context, q *models.Query, res *http.Response) backend.DataResponse {
	const maxBodySize = 1024
	lr := io.LimitReader(res.Body, maxBodySize)
	tb, _ := io.ReadAll(lr)

	s.log.FromContext(ctx).Error("Unexpected response received", "status", res.StatusCode, "body", tb)

	errResp := backend.DataResponse{
		Error:       fmt.Errorf("unexpected response with status code %d: %s", res.StatusCode, tb),
		ErrorSource: backend.ErrorSourceFromHTTPStatus(res.StatusCode),
		Status:      backend.Status(res.StatusCode),
	}

	f := data.NewFrame("")
	addMetadataToMultiFrame(q, f)
	f.Meta.ExecutedQueryString = executedQueryString(q)
	errResp.Frames = append(errResp.Frames, f)

	return errResp
}

// addFirstFrameMetadata adds the metadata that only the first frame of a response gets. The frame must already
// have its meta, from addMetadataToMultiFrame or addMetadataToLongFrame.
func addFirstFrameMetadata(q *models.Query, frame *data.Frame, header http.Header, queryType models.TimeSeriesQueryType) {
	frame.Meta.ExecutedQueryString = executedQueryString(q)
	if frame.Meta.Custom == nil {
		frame.Meta.Custom = make(map[string]any)
	}
	if custom, ok := frame.Meta.Custom.(map[string]any); ok {
		// This is required for incremental querying feature
		// Knowing the calculated minStep is required for merging and caching the frames on frontend side
		custom["calculatedMinStep"] = q.Step.Milliseconds()
	}
	frame.Meta.Stats = append(frame.Meta.Stats, parseQueryStats(header, queryType)...)
}

// knownQueryStats maps Mimir's Server-Timing metric names to the display
// name and unit used in the Grafana Inspector's Stats tab. Metrics not in
// this list are dropped rather than passed through with a raw name.
//
// Field names come from Mimir's getQueryStats, gated by the server-side
// -query-frontend.query-stats-enabled flag (default true), not by a request
// header:
// https://github.com/grafana/mimir/blob/a5b9293940cc102152f060234d08691f89ec0045/pkg/frontend/transport/handler.go#L647-L658
var knownQueryStats = map[string]struct {
	displayName string
	unit        string
}{
	"querier_wall_time":       {"Querier wall time", "ms"},
	"response_time":           {"Response time", "ms"},
	"bytes_processed":         {"Bytes processed", "decbytes"},
	"samples_processed":       {"Samples processed", "short"},
	"equivalent_samples_read": {"Equivalent samples read", "short"},
}

// queryStatPrefixes labels each stat by the request that produced it, since
// a combined Range+Instant query can attach two Server-Timing headers to the
// same panel and otherwise their stats would be indistinguishable.
var queryStatPrefixes = map[models.TimeSeriesQueryType]string{
	models.RangeQueryType:    "Range: ",
	models.InstantQueryType:  "Instant: ",
	models.ExemplarQueryType: "Exemplar: ",
}

// parseQueryStats parses Mimir's Server-Timing response header into frame
// meta stats. The header has the form:
//
//	Server-Timing: querier_wall_time;dur=5215.074756, bytes_processed;val=11188007
//
// where `dur` values are milliseconds and `val` values are raw counts.
func parseQueryStats(header http.Header, queryType models.TimeSeriesQueryType) []data.QueryStat {
	var stats []data.QueryStat
	prefix := queryStatPrefixes[queryType]
	seen := make(map[string]bool)

	for _, line := range header.Values("Server-Timing") {
		for entry := range strings.SplitSeq(line, ",") {
			parts := strings.Split(entry, ";")
			name := strings.TrimSpace(parts[0])

			known, ok := knownQueryStats[name]
			if !ok || seen[name] {
				continue
			}

			var value float64
			var found bool
			for _, param := range parts[1:] {
				key, rawValue, ok := strings.Cut(strings.TrimSpace(param), "=")
				if !ok || (key != "dur" && key != "val") {
					continue
				}
				if v, err := strconv.ParseFloat(rawValue, 64); err == nil {
					value, found = v, true
					break
				}
			}
			if !found {
				continue
			}

			seen[name] = true
			stats = append(stats, data.QueryStat{
				FieldConfig: data.FieldConfig{DisplayName: prefix + known.displayName, Unit: known.unit},
				Value:       value,
			})
		}
	}

	return stats
}

func (s *QueryData) processExemplars(ctx context.Context, q *models.Query, dr backend.DataResponse) backend.DataResponse {
	_, endSpan := utils.StartTrace(ctx, s.tracer, "datasource.prometheus.processExemplars")
	defer endSpan()
	sampler := s.exemplarSampler()
	labelTracker := exemplar.NewLabelTracker()

	// we are moving from a multi-frame response returned
	// by the converter to a single exemplar frame,
	// so we need to build a new frame array with the
	// old exemplar frames filtered out
	framer := exemplar.NewFramer(sampler, labelTracker)

	metaSet := false
	for _, frame := range dr.Frames {
		// we don't need to process non-exemplar frames
		// so they can be added to the response
		if !isExemplarFrame(frame) {
			framer.AddFrame(frame)
			continue
		}

		// only the first exemplar frame carries ExecutedQueryString/Stats/
		// calculatedMinStep (set in parseResponse), and all exemplar frames
		// are merged into one output frame, so take its Meta and ignore the rest.
		if !metaSet {
			framer.SetMeta(frame.Meta)
			framer.SetRefID(frame.RefID)
			metaSet = true
		}

		step := time.Duration(frame.Fields[0].Config.Interval) * time.Millisecond
		sampler.SetStep(step)

		seriesLabels := getSeriesLabels(frame)
		labelTracker.Add(seriesLabels)
		labelTracker.AddFields(frame.Fields[2:])
		for rowIdx := 0; rowIdx < frame.Fields[0].Len(); rowIdx++ {
			ts := frame.CopyAt(0, rowIdx).(time.Time)
			val := frame.CopyAt(1, rowIdx).(float64)
			ex := models.Exemplar{
				RowIdx:       rowIdx,
				Fields:       frame.Fields[2:],
				Value:        val,
				Timestamp:    ts,
				SeriesLabels: seriesLabels,
			}
			sampler.Add(ex)
		}
	}

	frames, err := framer.Frames()

	return backend.DataResponse{
		Frames: frames,
		Error:  err,
	}
}

func addMetadataToMultiFrame(q *models.Query, frame *data.Frame) {
	if frame.Meta == nil {
		frame.Meta = &data.FrameMeta{}
	}
	if len(frame.Fields) < 2 {
		return
	}
	frame.Fields[0].Config = &data.FieldConfig{Interval: float64(q.Step.Milliseconds())}

	customName := getName(q, frame.Fields[1])
	if customName != "" {
		frame.Fields[1].Config = &data.FieldConfig{DisplayNameFromDS: customName}
	}

	// For heatmap-cells type we don't want to set field name
	// prometheus native histograms have their own field name structure
	if frame.Meta.Type == "heatmap-cells" {
		return
	}

	valueField := frame.Fields[1]
	if n, ok := valueField.Labels["__name__"]; ok {
		valueField.Name = n
	}
}

// addMetadataToLongFrame sets no DisplayNameFromDS, because every series shares the one value column.
func addMetadataToLongFrame(q *models.Query, frame *data.Frame) {
	frame.Fields[0].Config = &data.FieldConfig{Interval: float64(q.Step.Milliseconds())}
	filterable := true
	for _, f := range frame.Fields[1 : len(frame.Fields)-1] {
		f.Config = &data.FieldConfig{Filterable: &filterable}
	}
}

// this is based on the logic from the String() function in github.com/prometheus/common/model.go
func metricNameFromLabels(f *data.Field) string {
	labels := f.Labels
	metricName, hasName := labels["__name__"]
	numLabels := len(labels) - 1
	if !hasName {
		numLabels = len(labels)
	}
	labelStrings := make([]string, 0, numLabels)
	for label, value := range labels {
		if label != "__name__" {
			labelStrings = append(labelStrings, fmt.Sprintf("%s=%q", label, value))
		}
	}

	switch numLabels {
	case 0:
		if hasName {
			return metricName
		}
		return "{}"
	default:
		sort.Strings(labelStrings)
		return fmt.Sprintf("%s{%s}", metricName, strings.Join(labelStrings, ", "))
	}
}

func executedQueryString(q *models.Query) string {
	return "Expr: " + q.Expr + "\n" + "Step: " + q.Step.String()
}

func getName(q *models.Query, field *data.Field) string {
	labels := field.Labels
	legend := metricNameFromLabels(field)

	if q.LegendFormat == legendFormatAuto {
		if len(labels) > 0 {
			legend = ""
		}
	} else if q.LegendFormat != "" {
		result := legendFormatRegexp.ReplaceAllFunc([]byte(q.LegendFormat), func(in []byte) []byte {
			labelName := strings.Replace(string(in), "{{", "", 1)
			labelName = strings.Replace(labelName, "}}", "", 1)
			labelName = strings.TrimSpace(labelName)
			if val, exists := labels[labelName]; exists {
				return []byte(val)
			}
			return []byte{}
		})
		legend = string(result)
	}

	// If legend is empty brackets, use query expression
	if legend == "{}" {
		return q.Expr
	}

	return legend
}

func isExemplarFrame(frame *data.Frame) bool {
	rt := models.ResultTypeFromFrame(frame)
	return rt == models.ResultTypeExemplar
}

func getSeriesLabels(frame *data.Frame) data.Labels {
	// series labels are stored on the value field (index 1)
	return frame.Fields[1].Labels.Copy()
}
