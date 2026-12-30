package converter

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"time"
	"unsafe"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data"
	sdkjsoniter "github.com/grafana/grafana-plugin-sdk-go/data/utils/jsoniter"
	"github.com/grafana/grafana-plugin-sdk-go/experimental/status"
	jsoniter "github.com/json-iterator/go"
)

// helpful while debugging all the options that may appear
func logf(format string, a ...any) {
	// fmt.Printf(format, a...)
}

type Options struct {
	// MaxSeries is the most series a matrix or vector result may hold. Zero means no limit.
	MaxSeries int
	// LongVector reads a vector result into one numeric-long frame instead of one numeric-multi frame per series.
	LongVector bool
	// OnFrame, when set, gets each matrix or vector series once the next series is read, so that the
	// series do not stay in memory. The last series stays in the result. The warnings, infos and stats
	// come after the result in the response, so they go on that last series. A LongVector result is
	// returned whole and does not call OnFrame, unless it keeps one frame per series: then OnFrame gets
	// each of those frames but the last.
	OnFrame func(*data.Frame) error
}

// ErrMaxSeriesExceeded is the error for a result with more series than Options.MaxSeries.
// Its text is a stable token for callers that see only the error message.
var ErrMaxSeriesExceeded = errors.New("err-prometheus-max-series-per-query")

func rspErr(e error) backend.DataResponse {
	return backend.DataResponse{Error: e, ErrorSource: status.SourceDownstream}
}

func maxSeriesExceeded(limit int) backend.DataResponse {
	return rspErr(fmt.Errorf("query returned more than %d series, the series limit of this Grafana instance (%w)", limit, ErrMaxSeriesExceeded))
}

// ReadPrometheusStyleResult will read results from a prometheus or loki server and return data frames
func ReadPrometheusStyleResult(jIter *jsoniter.Iterator, opt Options) backend.DataResponse {
	iter := sdkjsoniter.NewIterator(jIter)
	var rsp backend.DataResponse
	status := "unknown"
	errorType := ""
	promErrString := ""
	warnings := []data.Notice{}
	infos := []data.Notice{}

l1Fields:
	for l1Field, err := iter.ReadObject(); ; l1Field, err = iter.ReadObject() {
		if err != nil {
			return rspErr(fmt.Errorf("response from prometheus couldn't be parsed. it is non-json: %w", err))
		}
		switch l1Field {
		case "status":
			if status, err = iter.ReadString(); err != nil {
				return rspErr(err)
			}

		case "data":
			rsp = readPrometheusData(iter, opt)
			if rsp.Error != nil {
				return rsp
			}

		case "error":
			if promErrString, err = iter.ReadString(); err != nil {
				return rspErr(err)
			}

		case "errorType":
			if errorType, err = iter.ReadString(); err != nil {
				return rspErr(err)
			}

		case "warnings":
			if warnings, err = readWarnings(iter); err != nil {
				return rspErr(err)
			}

		case "infos":
			if infos, err = readInfos(iter); err != nil {
				return rspErr(err)
			}

		case "":
			if err != nil {
				return rspErr(err)
			}
			break l1Fields

		default:
			v, err := iter.Read()
			if err != nil {
				rsp.Error = err
				return rsp
			}
			logf("[ROOT] TODO, support key: %s / %v\n", l1Field, v)
		}
	}

	if status == "error" {
		return backend.DataResponse{
			Error: fmt.Errorf("%s: %s", errorType, promErrString),
		}
	}

	attachNotices(&rsp, append(warnings, infos...))
	return rsp
}

func attachNotices(rsp *backend.DataResponse, notices []data.Notice) {
	if len(notices) == 0 {
		return
	}
	if len(rsp.Frames) == 0 {
		rsp.Frames = append(rsp.Frames, data.NewFrame("Warnings"))
	}
	for _, frame := range rsp.Frames {
		if frame.Meta == nil {
			frame.Meta = &data.FrameMeta{}
		}
		frame.Meta.Notices = notices
	}
}

func readAnnotations(iter *sdkjsoniter.Iterator, sevLevel data.NoticeSeverity) ([]data.Notice, error) {
	warnings := []data.Notice{}
	next, err := iter.WhatIsNext()
	if err != nil {
		return nil, err
	}

	if next != sdkjsoniter.ArrayValue {
		return warnings, nil
	}

	for more, err := iter.ReadArray(); more; more, err = iter.ReadArray() {
		if err != nil {
			return nil, err
		}
		next, err := iter.WhatIsNext()
		if err != nil {
			return nil, err
		}
		if next == sdkjsoniter.StringValue {
			s, err := iter.ReadString()
			if err != nil {
				return nil, err
			}
			notice := data.Notice{
				Severity: sevLevel,
				Text:     s,
			}
			warnings = append(warnings, notice)
		}
	}

	return warnings, nil
}

func readWarnings(iter *sdkjsoniter.Iterator) ([]data.Notice, error) {
	return readAnnotations(iter, data.NoticeSeverityWarning)
}

func readInfos(iter *sdkjsoniter.Iterator) ([]data.Notice, error) {
	return readAnnotations(iter, data.NoticeSeverityInfo)
}

func readPrometheusData(iter *sdkjsoniter.Iterator, opt Options) backend.DataResponse {
	var rsp backend.DataResponse
	t, err := iter.WhatIsNext()
	if err != nil {
		return rspErr(err)
	}

	if t == sdkjsoniter.ArrayValue {
		return readArrayData(iter)
	}

	if t != sdkjsoniter.ObjectValue {
		return backend.DataResponse{
			Error: fmt.Errorf("expected object type"),
		}
	}

	resultType := ""
	resultTypeFound := false
	var resultBytes []byte
	var stats any
	statsFound := false

	encodingFlags := make([]string, 0)

l1Fields:
	for l1Field, err := iter.ReadObject(); ; l1Field, err = iter.ReadObject() {
		if err != nil {
			return rspErr(err)
		}
		switch l1Field {
		case "encodingFlags":
			for ok, err := iter.ReadArray(); ok; ok, err = iter.ReadArray() {
				if err != nil {
					return rspErr(err)
				}
				encodingFlag, err := iter.ReadString()
				if err != nil {
					return rspErr(err)
				}
				encodingFlags = append(encodingFlags, encodingFlag)
			}
			if err != nil {
				return rspErr(err)
			}
		case "resultType":
			resultType, err = iter.ReadString()
			if err != nil {
				return rspErr(err)
			}
			resultTypeFound = true

			// if we have saved resultBytes we will parse them here
			// we saved them because when we had them we don't know the resultType
			if len(resultBytes) > 0 {
				ji := sdkjsoniter.NewIterator(jsoniter.ParseBytes(sdkjsoniter.ConfigDefault, resultBytes))
				rsp = readResult(resultType, rsp, ji, opt, encodingFlags)
			}
		case "result":
			// for some rare cases resultType is coming after the result.
			// when that happens we save the bytes and parse them after reading resultType
			// see: https://github.com/grafana/grafana/issues/64693
			if resultTypeFound {
				rsp = readResult(resultType, rsp, iter, opt, encodingFlags)
			} else {
				resultBytes, _ = iter.SkipAndReturnBytes()
			}

		case "stats":
			stats, err = iter.Read()
			if err != nil {
				return rspErr(err)
			}
			statsFound = true

		case "":
			if err != nil {
				return rspErr(err)
			}
			if !resultTypeFound {
				return rspErr(fmt.Errorf("no resultType found"))
			}
			break l1Fields

		default:
			v, err := iter.Read()
			if err != nil {
				return rspErr(err)
			}
			logf("[data] TODO, support key: %s / %v\n", l1Field, v)
		}
	}

	if statsFound {
		attachQueryStats(&rsp, stats)
	}

	return rsp
}

func attachQueryStats(rsp *backend.DataResponse, stats any) {
	if len(rsp.Frames) == 0 {
		rsp.Frames = append(rsp.Frames, data.NewFrame("Query statistics"))
	}

	frame := rsp.Frames[0]
	if frame.Meta == nil {
		frame.Meta = &data.FrameMeta{}
	}

	custom, ok := frame.Meta.Custom.(map[string]any)
	if !ok {
		custom = map[string]any{}
	}
	custom["stats"] = stats
	frame.Meta.Custom = custom

	if total, ok := totalQueryableSamples(stats); ok {
		frame.Meta.Stats = append(frame.Meta.Stats, data.QueryStat{
			FieldConfig: data.FieldConfig{DisplayName: "Total queryable samples"},
			Value:       total,
		})
	}
}

func totalQueryableSamples(stats any) (float64, bool) {
	statsMap, ok := stats.(map[string]any)
	if !ok {
		return 0, false
	}
	samples, ok := statsMap["samples"].(map[string]any)
	if !ok {
		return 0, false
	}
	total, ok := samples["totalQueryableSamples"].(float64)
	return total, ok
}

// will read the result object based on the resultType and return a DataResponse
func readResult(resultType string, rsp backend.DataResponse, iter *sdkjsoniter.Iterator, opt Options, encodingFlags []string) backend.DataResponse {
	switch resultType {
	case "matrix", "vector":
		if resultType == "vector" && opt.LongVector {
			rsp = readVectorLong(iter, opt.MaxSeries, opt.OnFrame)
		} else {
			rsp = readMatrixOrVectorMulti(iter, resultType, opt)
		}
		if rsp.Error != nil {
			return rsp
		}
	case "streams":
		if slices.Contains(encodingFlags, "categorize-labels") {
			rsp = readCategorizedStream(iter)
		} else {
			rsp = readStream(iter)
		}
		if rsp.Error != nil {
			return rsp
		}
	case "string":
		rsp = readString(iter)
		if rsp.Error != nil {
			return rsp
		}
	case "scalar":
		rsp = readScalar(iter)
		if rsp.Error != nil {
			return rsp
		}
	default:
		if err := iter.Skip(); err != nil {
			return rspErr(err)
		}
		rsp = backend.DataResponse{
			Error: fmt.Errorf("unknown result type: %s", resultType),
		}
	}
	return rsp
}

// will return strings or exemplars
func readArrayData(iter *sdkjsoniter.Iterator) backend.DataResponse {
	lookup := make(map[string]*data.Field)

	var labelFrame *data.Frame
	rsp := backend.DataResponse{}

	stringField := data.NewFieldFromFieldType(data.FieldTypeString, 0)
	stringField.Name = "Value"
	for more, err := iter.ReadArray(); more; more, err = iter.ReadArray() {
		if err != nil {
			rspErr(err)
		}

		next, err := iter.WhatIsNext()
		if err != nil {
			return rspErr(err)
		}

		switch next {
		case sdkjsoniter.StringValue:
			s, err := iter.ReadString()
			if err != nil {
				return rspErr(err)
			}
			stringField.Append(s)

		// Either label or exemplars
		case sdkjsoniter.ObjectValue:
			exemplar, labelPairs, err := readLabelsOrExemplars(iter)
			if err != nil {
				rspErr(err)
			}
			if exemplar != nil {
				rsp.Frames = append(rsp.Frames, exemplar)
			} else if labelPairs != nil {
				max := 0
				for _, pair := range labelPairs {
					k := pair[0]
					v := pair[1]
					f, ok := lookup[k]
					if !ok {
						f = data.NewFieldFromFieldType(data.FieldTypeString, 0)
						f.Name = k
						lookup[k] = f

						if labelFrame == nil {
							labelFrame = data.NewFrame("")
							rsp.Frames = append(rsp.Frames, labelFrame)
						}
						labelFrame.Fields = append(labelFrame.Fields, f)
					}
					f.Append(fmt.Sprintf("%v", v))
					if f.Len() > max {
						max = f.Len()
					}
				}

				// Make sure all fields have equal length
				for _, f := range lookup {
					diff := max - f.Len()
					if diff > 0 {
						f.Extend(diff)
					}
				}
			}

		default:
			{
				ext, err := iter.ReadAny()
				if err != nil {
					rspErr(err)
				}
				v := fmt.Sprintf("%v", ext)
				stringField.Append(v)
			}
		}
	}

	if stringField.Len() > 0 {
		rsp.Frames = append(rsp.Frames, data.NewFrame("", stringField))
	}

	return rsp
}

// For consistent ordering read values to an array not a map
func readLabelsAsPairs(iter *sdkjsoniter.Iterator) ([][2]string, error) {
	pairs := make([][2]string, 0, 10)
	for k, err := iter.ReadObject(); k != ""; k, err = iter.ReadObject() {
		if err != nil {
			return nil, err
		}
		v, err := iter.ReadString()
		if err != nil {
			return nil, err
		}
		pairs = append(pairs, [2]string{k, v})
	}
	return pairs, nil
}

func readLabelsOrExemplars(iter *sdkjsoniter.Iterator) (*data.Frame, [][2]string, error) {
	pairs := make([][2]string, 0, 10)
	labels := data.Labels{}
	var frame *data.Frame

l1Fields:
	for l1Field, err := iter.ReadObject(); ; l1Field, err = iter.ReadObject() {
		if err != nil {
			return nil, nil, err
		}
		switch l1Field {
		case "seriesLabels":
			err = iter.ReadVal(&labels)
			if err != nil {
				return nil, nil, err
			}

		case "exemplars":
			lookup := make(map[string]*data.Field)
			timeField := data.NewFieldFromFieldType(data.FieldTypeTime, 0)
			timeField.Name = data.TimeSeriesTimeFieldName
			valueField := data.NewFieldFromFieldType(data.FieldTypeFloat64, 0)
			valueField.Name = data.TimeSeriesValueFieldName
			valueField.Labels = labels
			frame = data.NewFrame("", timeField, valueField)
			frame.Meta = &data.FrameMeta{
				Custom: resultTypeToCustomMeta("exemplar"),
			}
			exCount := 0
			for more, err := iter.ReadArray(); more; more, err = iter.ReadArray() {
				if err != nil {
					return nil, nil, err
				}
				for l2Field, err := iter.ReadObject(); l2Field != ""; l2Field, err = iter.ReadObject() {
					if err != nil {
						return nil, nil, err
					}
					switch l2Field {
					// nolint:goconst
					case "value":
						v, err := readFloat64String(iter)
						if err != nil {
							return nil, nil, err
						}
						valueField.Append(v)

					case "timestamp":
						f, err := iter.ReadFloat64()
						if err != nil {
							return nil, nil, err
						}
						ts := timeFromFloat(f)
						timeField.Append(ts)

					case "labels":
						pairs, err := readLabelsAsPairs(iter)
						if err != nil {
							return nil, nil, err
						}
						for _, pair := range pairs {
							k := pair[0]
							v := pair[1]
							f, ok := lookup[k]
							if !ok {
								f = data.NewFieldFromFieldType(data.FieldTypeString, exCount)
								f.Name = k
								lookup[k] = f
								frame.Fields = append(frame.Fields, f)
							}
							f.Append(v)
						}

						// Make sure all fields have equal length
						for _, f := range lookup {
							diff := exCount + 1 - f.Len()
							if diff > 0 {
								f.Extend(diff)
							}
						}

					default:
						if err = iter.Skip(); err != nil {
							return nil, nil, err
						}

						frame.AppendNotices(data.Notice{
							Severity: data.NoticeSeverityError,
							Text:     fmt.Sprintf("unable to parse key: %s in response body", l2Field),
						})
					}
				}
				exCount++
			}
		case "":
			if err != nil {
				return nil, nil, err
			}
			break l1Fields

		default:
			iV, err := iter.Read()
			if err != nil {
				return nil, nil, err
			}
			v := fmt.Sprintf("%v", iV)
			pairs = append(pairs, [2]string{l1Field, v})
		}
	}

	return frame, pairs, nil
}

func readString(iter *sdkjsoniter.Iterator) backend.DataResponse {
	timeField := data.NewFieldFromFieldType(data.FieldTypeTime, 0)
	timeField.Name = data.TimeSeriesTimeFieldName
	valueField := data.NewFieldFromFieldType(data.FieldTypeString, 0)
	valueField.Name = data.TimeSeriesValueFieldName
	valueField.Labels = data.Labels{}

	_, err := iter.ReadArray()
	if err != nil {
		return rspErr(err)
	}

	var t float64
	if t, err = iter.ReadFloat64(); err != nil {
		return rspErr(err)
	}

	if _, err = iter.ReadArray(); err != nil {
		return rspErr(err)
	}

	var v string
	if v, err = iter.ReadString(); err != nil {
		return rspErr(err)
	}

	if _, err = iter.ReadArray(); err != nil {
		return rspErr(err)
	}

	tt := timeFromFloat(t)
	timeField.Append(tt)
	valueField.Append(v)

	frame := data.NewFrame("", timeField, valueField)
	frame.Meta = &data.FrameMeta{
		Type:   data.FrameTypeTimeSeriesMulti,
		Custom: resultTypeToCustomMeta("string"),
	}

	return backend.DataResponse{
		Frames: []*data.Frame{frame},
	}
}

func readScalar(iter *sdkjsoniter.Iterator) backend.DataResponse {
	rsp := backend.DataResponse{}

	timeField := data.NewFieldFromFieldType(data.FieldTypeTime, 0)
	timeField.Name = data.TimeSeriesTimeFieldName
	valueField := data.NewFieldFromFieldType(data.FieldTypeFloat64, 0)
	valueField.Name = data.TimeSeriesValueFieldName
	valueField.Labels = data.Labels{}

	t, v, err := readTimeValuePair(iter)
	if err != nil {
		rsp.Error = err
		return rsp
	}
	timeField.Append(t)
	valueField.Append(v)

	frame := data.NewFrame("", timeField, valueField)
	frame.Meta = &data.FrameMeta{
		Type:        data.FrameTypeNumericMulti,
		Custom:      resultTypeToCustomMeta("scalar"),
		TypeVersion: data.FrameTypeVersion{0, 1},
	}

	return backend.DataResponse{
		Frames: []*data.Frame{frame},
	}
}

func readMatrixOrVectorMulti(iter *sdkjsoniter.Iterator, resultType string, opt Options) backend.DataResponse {
	rsp := backend.DataResponse{}
	size := 0
	seriesCount := 0
	histogramHint := newHistogramSizeHint()

	for more, err := iter.ReadArray(); more; more, err = iter.ReadArray() {
		if err != nil {
			return rspErr(err)
		}
		if opt.OnFrame != nil && len(rsp.Frames) > 0 {
			if err := opt.OnFrame(rsp.Frames[0]); err != nil {
				return backend.DataResponse{Error: err}
			}
			rsp.Frames = rsp.Frames[:0]
		}
		seriesCount++
		if opt.MaxSeries > 0 && seriesCount > opt.MaxSeries {
			return maxSeriesExceeded(opt.MaxSeries)
		}

		// First read all values to temporary storage
		tempTimes := make([]time.Time, 0, size)
		tempValues := make([]float64, 0, size)
		var labels data.Labels
		var histogram *histogramInfo

		for l1Field, err := iter.ReadObject(); l1Field != ""; l1Field, err = iter.ReadObject() {
			if err != nil {
				return rspErr(err)
			}
			switch l1Field {
			case "metric":
				if err = iter.ReadVal(&labels); err != nil {
					return rspErr(err)
				}

			case "value":
				t, v, err := readTimeValuePair(iter)
				if err != nil {
					return rspErr(err)
				}
				tempTimes = append(tempTimes, t)
				tempValues = append(tempValues, v)

			case "values":
				for more, err := iter.ReadArray(); more; more, err = iter.ReadArray() {
					if err != nil {
						return rspErr(err)
					}
					t, v, err := readTimeValuePair(iter)
					if err != nil {
						return rspErr(err)
					}
					tempTimes = append(tempTimes, t)
					tempValues = append(tempValues, v)
				}

			case "histogram":
				if histogram == nil {
					histogram = newHistogramInfo(histogramHint.size)
				}
				err = readHistogram(iter, histogram)
				if err != nil {
					return rspErr(err)
				}

			case "histograms":
				if histogram == nil {
					histogram = newHistogramInfo(histogramHint.size)
				}
				for more, err := iter.ReadArray(); more; more, err = iter.ReadArray() {
					if err != nil {
						return rspErr(err)
					}
					if err = readHistogram(iter, histogram); err != nil {
						return rspErr(err)
					}
				}

			default:
				if err = iter.Skip(); err != nil {
					return rspErr(err)
				}
				logf("readMatrixOrVector: %s\n", l1Field)
			}
		}

		if histogram != nil {
			rsp.Frames = append(rsp.Frames, newHeatmapFrame(labels, histogram))
			histogramHint.observe(len(histogram.times))
		} else {
			rsp.Frames = append(rsp.Frames, newSeriesFrame(resultType, labels, tempTimes, tempValues))
			size = len(tempTimes)
		}
	}

	return rsp
}

func newSeriesFrame(resultType string, labels data.Labels, times []time.Time, values []float64) *data.Frame {
	frame := data.NewFrame("", data.NewField(data.TimeSeriesTimeFieldName, nil, times), data.NewField(data.TimeSeriesValueFieldName, labels, values))
	frame.Meta = &data.FrameMeta{
		Type:        data.FrameTypeTimeSeriesMulti,
		Custom:      resultTypeToCustomMeta(resultType),
		TypeVersion: data.FrameTypeVersion{0, 1},
	}
	if resultType == "vector" {
		frame.Meta.Type = data.FrameTypeNumericMulti
	}
	return frame
}

// histogramSizeHint presizes histogram fields only after two series of equal size, so sharply ragged responses do not overallocate.
type histogramSizeHint struct {
	previous int
	size     int
}

func newHistogramSizeHint() histogramSizeHint {
	return histogramSizeHint{previous: -1}
}

func (h *histogramSizeHint) observe(size int) {
	if size == h.previous {
		h.size = size
	} else {
		h.size = 0
	}
	h.previous = size
}

// longVectorMaxCellsPerLabel keeps the label cells of a long frame linear in the labels its series carry.
const longVectorMaxCellsPerLabel = 32

// readVectorLong reads a vector result into one numeric-long frame with the columns and rows that
// transformDFToTable in @grafana/prometheus builds from one frame per series. A result whose series share
// few label names keeps one frame per series. Those frames go to onFrame, when set, as in Options.OnFrame.
func readVectorLong(iter *sdkjsoniter.Iterator, maxSeries int, onFrame func(*data.Frame) error) backend.DataResponse {
	rsp := backend.DataResponse{}
	var times []time.Time
	var values []float64
	var rows []data.Labels
	keyCounts := map[string]int{}
	var labelKeys []string
	seriesCount := 0
	var pairs int

	for more, err := iter.ReadArray(); more; more, err = iter.ReadArray() {
		if err != nil {
			return rspErr(err)
		}
		seriesCount++
		if maxSeries > 0 && seriesCount > maxSeries {
			return maxSeriesExceeded(maxSeries)
		}

		var labels data.Labels
		var histogram *histogramInfo
		var t time.Time
		var v float64
		hasValue := false

		for l1Field, err := iter.ReadObject(); l1Field != ""; l1Field, err = iter.ReadObject() {
			if err != nil {
				return rspErr(err)
			}
			switch l1Field {
			case "metric":
				if err = iter.ReadVal(&labels); err != nil {
					return rspErr(err)
				}

			case "value":
				if t, v, err = readTimeValuePair(iter); err != nil {
					return rspErr(err)
				}
				hasValue = true

			case "histogram":
				histogram = newHistogramInfo(0)
				if err = readHistogram(iter, histogram); err != nil {
					return rspErr(err)
				}

			default:
				if err = iter.Skip(); err != nil {
					return rspErr(err)
				}
				logf("readVectorLong: %s\n", l1Field)
			}
		}

		if histogram != nil {
			rsp.Frames = append(rsp.Frames, newHeatmapFrame(labels, histogram))
			continue
		}
		if !hasValue {
			continue
		}

		times = append(times, t)
		values = append(values, v)
		rows = append(rows, labels)
		pairs += len(labels)
		var newKeys []string
		for key := range labels {
			if keyCounts[key] == 0 {
				newKeys = append(newKeys, key)
			}
			keyCounts[key]++
		}
		// Columns appear in first-seen order, and each series adds its new keys sorted.
		slices.Sort(newKeys)
		labelKeys = append(labelKeys, newKeys...)
	}

	if len(times) == 0 {
		return rsp
	}

	if len(labelKeys)*len(rows) > longVectorMaxCellsPerLabel*pairs {
		first := 0
		if onFrame != nil {
			// Build the frames one at a time, so that only one of them is in memory.
			for first = 0; first < len(times)-1; first++ {
				if err := onFrame(vectorSeriesFrames(times[first:first+1], values[first:first+1], rows[first:first+1])[0]); err != nil {
					return backend.DataResponse{Error: err}
				}
				rows[first] = nil
			}
		}
		rsp.Frames = append(vectorSeriesFrames(times[first:], values[first:], rows[first:]), rsp.Frames...)
		return rsp
	}

	fields := make([]*data.Field, 0, len(labelKeys)+2)
	fields = append(fields, data.NewField(data.TimeSeriesTimeFieldName, nil, times))
	fields = append(fields, labelFields(labelKeys, keyCounts, rows)...)
	fields = append(fields, data.NewField(data.TimeSeriesValueFieldName, nil, values))

	frame := data.NewFrame("", fields...)
	frame.Meta = &data.FrameMeta{
		Type:        data.FrameTypeNumericLong,
		Custom:      resultTypeToCustomMeta("vector"),
		TypeVersion: data.FrameTypeVersion{0, 1},
	}
	rsp.Frames = append(data.Frames{frame}, rsp.Frames...)
	return rsp
}

func vectorSeriesFrames(times []time.Time, values []float64, rows []data.Labels) data.Frames {
	frames := make(data.Frames, len(times))
	for i := range times {
		frame := data.NewFrame("",
			data.NewField(data.TimeSeriesTimeFieldName, nil, []time.Time{times[i]}),
			data.NewField(data.TimeSeriesValueFieldName, rows[i], []float64{values[i]}))
		frame.Meta = &data.FrameMeta{
			Type:        data.FrameTypeNumericMulti,
			Custom:      resultTypeToCustomMeta("vector"),
			TypeVersion: data.FrameTypeVersion{0, 1},
		}
		frames[i] = frame
	}
	return frames
}

// labelFields returns one nullable string field per key, with nil for each series that lacks the label, so a
// long reader does not add the label with an empty value. Prometheus treats an empty label value as no label.
func labelFields(keys []string, keyCounts map[string]int, rows []data.Labels) []*data.Field {
	fields := make([]*data.Field, len(keys))
	for k, key := range keys {
		cells := make([]string, 0, keyCounts[key])
		field := data.NewFieldFromFieldType(data.FieldTypeNullableString, len(rows))
		field.Name = key
		for r, labels := range rows {
			if v := labels[key]; v != "" {
				cells = append(cells, v)
				field.Set(r, &cells[len(cells)-1])
			}
		}
		fields[k] = field
	}
	return fields
}

func readTimeValuePair(iter *sdkjsoniter.Iterator) (time.Time, float64, error) {
	if _, err := iter.ReadArray(); err != nil {
		return time.Time{}, 0, err
	}

	t, err := iter.ReadFloat64()
	if err != nil {
		return time.Time{}, 0, err
	}

	if _, err = iter.ReadArray(); err != nil {
		return time.Time{}, 0, err
	}

	v, err := readFloat64String(iter)
	if err != nil {
		return time.Time{}, 0, err
	}

	if _, err = iter.ReadArray(); err != nil {
		return time.Time{}, 0, err
	}

	tt := timeFromFloat(t)
	return tt, v, nil
}

type histogramInfo struct {
	times    []time.Time
	yMins    []float64
	yMaxes   []float64
	counts   []float64
	yLayouts []int8
}

func newHistogramInfo(size int) *histogramInfo {
	return &histogramInfo{
		times:    make([]time.Time, 0, size),
		yMins:    make([]float64, 0, size),
		yMaxes:   make([]float64, 0, size),
		counts:   make([]float64, 0, size),
		yLayouts: make([]int8, 0, size),
	}
}

func newHeatmapFrame(labels data.Labels, histogram *histogramInfo) *data.Frame {
	frame := data.NewFrame("",
		data.NewField("xMax", labels, histogram.times),
		data.NewField("yMin", labels, histogram.yMins),
		data.NewField("yMax", labels, histogram.yMaxes),
		data.NewField("count", labels, histogram.counts),
		data.NewField("yLayout", labels, histogram.yLayouts),
	)
	frame.Meta = &data.FrameMeta{
		Type: "heatmap-cells",
	}
	return frame
}

// This will read a single sparse histogram
// [ time, { count, sum, buckets: [...] }]
func readHistogram(iter *sdkjsoniter.Iterator, hist *histogramInfo) error {
	// first element
	if _, err := iter.ReadArray(); err != nil {
		return err
	}

	f, err := iter.ReadFloat64()
	if err != nil {
		return err
	}
	t := timeFromFloat(f)

	// next object element
	if _, err := iter.ReadArray(); err != nil {
		return err
	}

	for l1Field, err := iter.ReadObject(); l1Field != ""; l1Field, err = iter.ReadObject() {
		if err != nil {
			return err
		}
		switch l1Field {
		case "count":
			if err = iter.Skip(); err != nil {
				return err
			}
		case "sum":
			if err = iter.Skip(); err != nil {
				return err
			}

		case "buckets":
			for more, err := iter.ReadArray(); more; more, err = iter.ReadArray() {
				if err != nil {
					return err
				}
				hist.times = append(hist.times, t)

				if _, err := iter.ReadArray(); err != nil {
					return err
				}

				v, err := iter.ReadInt8()
				if err != nil {
					return err
				}
				hist.yLayouts = append(hist.yLayouts, v)

				if _, err := iter.ReadArray(); err != nil {
					return err
				}

				yMin, err := readFloat64String(iter)
				if err != nil {
					return err
				}
				hist.yMins = append(hist.yMins, yMin)

				if _, err := iter.ReadArray(); err != nil {
					return err
				}

				yMax, err := readFloat64String(iter)
				if err != nil {
					return err
				}
				hist.yMaxes = append(hist.yMaxes, yMax)

				if _, err := iter.ReadArray(); err != nil {
					return err
				}

				count, err := readFloat64String(iter)
				if err != nil {
					return err
				}
				hist.counts = append(hist.counts, count)

				for more, err := iter.ReadArray(); more; more, err = iter.ReadArray() {
					if err != nil {
						return err
					}
					return fmt.Errorf("expected close array")
				}
			}

		default:
			if err = iter.Skip(); err != nil {
				return err
			}
			logf("[SKIP]readHistogram: %s\n", l1Field)
		}
	}

	if more, err := iter.ReadArray(); more || err != nil {
		if err != nil {
			return err
		}
		return fmt.Errorf("expected to be done")
	}

	return nil
}

func readFloat64String(iter *sdkjsoniter.Iterator) (float64, error) {
	buf, err := iter.ReadStringAsSlice()
	if err != nil {
		return 0, err
	}

	// Convert string to float64 without allocation.
	// https://github.com/search?q=org%3Agrafana+yoloString&type=code
	// #nosec G103 -- the byte slice remains alive for the duration of ParseFloat.
	return strconv.ParseFloat(*(*string)(unsafe.Pointer(&buf)), 64) // nosemgrep: go.lang.security.audit.unsafe.use-of-unsafe-block
}

func readStream(iter *sdkjsoniter.Iterator) backend.DataResponse {
	rsp := backend.DataResponse{}

	labelsField := data.NewFieldFromFieldType(data.FieldTypeJSON, 0)
	labelsField.Name = "__labels" // avoid automatically spreading this by labels

	timeField := data.NewFieldFromFieldType(data.FieldTypeTime, 0)
	timeField.Name = "Time"

	lineField := data.NewFieldFromFieldType(data.FieldTypeString, 0)
	lineField.Name = "Line"

	// Nanoseconds time field
	tsField := data.NewFieldFromFieldType(data.FieldTypeString, 0)
	tsField.Name = "TS"

	labels := data.Labels{}
	labelJson, err := labelsToRawJson(labels)
	if err != nil {
		return backend.DataResponse{Error: err}
	}

	for more, err := iter.ReadArray(); more; more, err = iter.ReadArray() {
		if err != nil {
			rspErr(err)
		}

	l1Fields:
		for l1Field, err := iter.ReadObject(); ; l1Field, err = iter.ReadObject() {
			if err != nil {
				return rspErr(err)
			}
			switch l1Field {
			case "stream":
				// we need to clear `labels`, because `iter.ReadVal`
				// only appends to it
				labels := data.Labels{}
				if err = iter.ReadVal(&labels); err != nil {
					return rspErr(err)
				}

				if labelJson, err = labelsToRawJson(labels); err != nil {
					return rspErr(err)
				}

			case "values":
				for more, err := iter.ReadArray(); more; more, err = iter.ReadArray() {
					if err != nil {
						rsp.Error = err
						return rsp
					}

					if _, err = iter.ReadArray(); err != nil {
						return rspErr(err)
					}

					ts, err := iter.ReadString()
					if err != nil {
						return rspErr(err)
					}

					if _, err = iter.ReadArray(); err != nil {
						return rspErr(err)
					}

					line, err := iter.ReadString()
					if err != nil {
						return rspErr(err)
					}

					if _, err = iter.ReadArray(); err != nil {
						return rspErr(err)
					}

					t, err := timeFromLokiString(ts)
					if err != nil {
						return rspErr(err)
					}

					labelsField.Append(labelJson)
					timeField.Append(t)
					lineField.Append(line)
					tsField.Append(ts)
				}
			case "":
				if err != nil {
					return rspErr(err)
				}
				break l1Fields
			}
		}
	}

	frame := data.NewFrame("", labelsField, timeField, lineField, tsField)
	frame.Meta = &data.FrameMeta{}
	rsp.Frames = append(rsp.Frames, frame)

	return rsp
}

func readCategorizedStream(iter *sdkjsoniter.Iterator) backend.DataResponse {
	rsp := backend.DataResponse{}

	labelsField := data.NewFieldFromFieldType(data.FieldTypeJSON, 0)
	labelsField.Name = "__labels" // avoid automatically spreading this by labels

	labelTypesField := data.NewFieldFromFieldType(data.FieldTypeJSON, 0)
	labelTypesField.Name = "__labelTypes" // avoid automatically spreading this by labels

	timeField := data.NewFieldFromFieldType(data.FieldTypeTime, 0)
	timeField.Name = "Time"

	lineField := data.NewFieldFromFieldType(data.FieldTypeString, 0)
	lineField.Name = "Line"

	// Nanoseconds time field
	tsField := data.NewFieldFromFieldType(data.FieldTypeString, 0)
	tsField.Name = "TS"

	indexedLabels := data.Labels{}

	for more, err := iter.ReadArray(); more; more, err = iter.ReadArray() {
		if err != nil {
			rspErr(err)
		}

	l1Fields:
		for l1Field, err := iter.ReadObject(); ; l1Field, err = iter.ReadObject() {
			if err != nil {
				return rspErr(err)
			}
			switch l1Field {
			case "stream":
				// we need to clear `labels`, because `iter.ReadVal`
				// only appends to it
				indexedLabels = data.Labels{}
				if err = iter.ReadVal(&indexedLabels); err != nil {
					return rspErr(err)
				}

			case "values":
				for more, err := iter.ReadArray(); more; more, err = iter.ReadArray() {
					if err != nil {
						rsp.Error = err
						return rsp
					}

					if _, err = iter.ReadArray(); err != nil {
						return rspErr(err)
					}

					ts, err := iter.ReadString()
					if err != nil {
						return rspErr(err)
					}

					if _, err = iter.ReadArray(); err != nil {
						return rspErr(err)
					}

					line, err := iter.ReadString()
					if err != nil {
						return rspErr(err)
					}

					if _, err = iter.ReadArray(); err != nil {
						return rspErr(err)
					}

					parsedLabelsMap, structuredMetadataMap, err := readCategorizedStreamField(iter)
					if err != nil {
						return rspErr(err)
					}

					if _, err = iter.ReadArray(); err != nil {
						return rspErr(err)
					}

					t, err := timeFromLokiString(ts)
					if err != nil {
						return rspErr(err)
					}

					typeMap := data.Labels{}
					clonedLabels := data.Labels{}

					for k := range indexedLabels {
						typeMap[k] = "I"
						clonedLabels[k] = indexedLabels[k]
					}

					// merge all labels (indexed, parsed, structuredMetadata) into one dataframe field
					for k, v := range structuredMetadataMap {
						clonedLabels[k] = fmt.Sprintf("%s", v)
						typeMap[k] = "S"
					}

					for k, v := range parsedLabelsMap {
						clonedLabels[k] = fmt.Sprintf("%s", v)
						typeMap[k] = "P"
					}

					labelJson, err := labelsToRawJson(clonedLabels)
					if err != nil {
						return rspErr(err)
					}

					labelTypesJson, err := labelsToRawJson(typeMap)
					if err != nil {
						return rspErr(err)
					}

					labelsField.Append(labelJson)
					labelTypesField.Append(labelTypesJson)
					timeField.Append(t)
					lineField.Append(line)
					tsField.Append(ts)
				}
			case "":
				if err != nil {
					return rspErr(err)
				}
				break l1Fields
			}
		}
	}

	frame := data.NewFrame("", labelsField, timeField, lineField, tsField, labelTypesField)
	frame.Meta = &data.FrameMeta{}
	rsp.Frames = append(rsp.Frames, frame)

	return rsp
}

func readCategorizedStreamField(iter *sdkjsoniter.Iterator) (map[string]interface{}, map[string]interface{}, error) {
	parsedLabels := data.Labels{}
	structuredMetadata := data.Labels{}
	var parsedLabelsMap map[string]interface{}
	var structuredMetadataMap map[string]interface{}
streamField:
	for streamField, err := iter.ReadObject(); ; streamField, err = iter.ReadObject() {
		if err != nil {
			return nil, nil, err
		}
		switch streamField {
		case "parsed":
			if err = iter.ReadVal(&parsedLabels); err != nil {
				return nil, nil, err
			}
		case "structuredMetadata":
			if err = iter.ReadVal(&structuredMetadata); err != nil {
				return nil, nil, err
			}
		case "":
			if err != nil {
				return nil, nil, err
			}
			if parsedLabelsMap, err = labelsToMap(parsedLabels); err != nil {
				return nil, nil, err
			}
			if structuredMetadataMap, err = labelsToMap(structuredMetadata); err != nil {
				return nil, nil, err
			}
			break streamField
		}
	}
	return parsedLabelsMap, structuredMetadataMap, nil
}

func resultTypeToCustomMeta(resultType string) map[string]any {
	return map[string]any{"resultType": resultType}
}

func timeFromFloat(fv float64) time.Time {
	return time.UnixMilli(int64(fv * 1000.0)).UTC()
}

func timeFromLokiString(str string) (time.Time, error) {
	// normal time values look like: 1645030246277587968
	// and are less than: math.MaxInt65=9223372036854775807
	// This will do a fast path for any date before 2033
	s := len(str)
	if s < 19 || (s == 19 && str[0] == '1') {
		ns, err := strconv.ParseInt(str, 10, 64)
		if err == nil {
			return time.Unix(0, ns).UTC(), nil
		}
	}

	if s < 10 {
		return time.Time{}, fmt.Errorf("unexpected time format '%v' in response. response may have been truncated", str)
	}

	ss, _ := strconv.ParseInt(str[0:10], 10, 64)
	ns, _ := strconv.ParseInt(str[10:], 10, 64)
	return time.Unix(ss, ns).UTC(), nil
}

func labelsToRawJson(labels data.Labels) (json.RawMessage, error) {
	// data.Labels when converted to JSON keep the fields sorted
	bytes, err := jsoniter.Marshal(labels)
	if err != nil {
		return nil, err
	}

	return json.RawMessage(bytes), nil
}

func labelsToMap(labels data.Labels) (map[string]interface{}, error) {
	// data.Labels when converted to JSON keep the fields sorted
	labelJson, err := labelsToRawJson(labels)
	if err != nil {
		return nil, err
	}

	var labelMap map[string]interface{}
	err = jsoniter.Unmarshal(labelJson, &labelMap)
	if err != nil {
		return nil, err
	}

	return labelMap, nil
}
