package converter

import (
	"encoding/json"
	"errors"
	"math"
	"os"
	"path"
	"strings"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data"
	sdkjsoniter "github.com/grafana/grafana-plugin-sdk-go/data/utils/jsoniter"
	"github.com/grafana/grafana-plugin-sdk-go/experimental"
	jsoniter "github.com/json-iterator/go"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const update = false

var files = []string{
	"prom-labels",
	"prom-matrix",
	"prom-matrix-with-nans",
	"prom-matrix-histogram-no-labels",
	"prom-matrix-histogram-partitioned",
	"prom-vector-histogram-no-labels",
	"prom-vector",
	"prom-string",
	"prom-scalar",
	"prom-series",
	"prom-warnings",
	"prom-warnings-no-data",
	"prom-infos",
	"prom-infos-no-data",
	"prom-error",
	"prom-exemplars-a",
	"prom-exemplars-b",
	"prom-exemplars-diff-labels",
	"prom-query-range",
	"prom-query-range-big",
	"loki-streams-a",
	"loki-streams-b",
	"loki-streams-c",
}

func TestReadPromFrames(t *testing.T) {
	for _, name := range files {
		t.Run(name, runScenario(name, Options{}))
	}
}

func TestReadPrometheusHideWarnings(t *testing.T) {
	const withData = `{"status":"success","warnings":["a warning"],"infos":["an info"],"data":{"resultType":"vector","result":[{"metric":{"__name__":"up"},"value":[1710000000,"1"]}]}}`
	const noData = `{"status":"success","warnings":["a warning"],"data":{"resultType":"vector","result":[]}}`

	read := func(t *testing.T, payload string, opt Options) *backend.DataResponse {
		t.Helper()
		iter := jsoniter.ParseBytes(sdkjsoniter.ConfigDefault, []byte(payload))
		rsp := ReadPrometheusStyleResult(iter, opt)
		require.NoError(t, rsp.Error)
		return &rsp
	}

	t.Run("warnings and infos are attached by default", func(t *testing.T) {
		rsp := read(t, withData, Options{})
		require.Len(t, rsp.Frames, 1)
		require.NotNil(t, rsp.Frames[0].Meta)
		require.Equal(t, []data.Notice{
			{Severity: data.NoticeSeverityWarning, Text: "a warning"},
			{Severity: data.NoticeSeverityInfo, Text: "an info"},
		}, rsp.Frames[0].Meta.Notices)
	})

	t.Run("warnings and infos are dropped when hidden", func(t *testing.T) {
		rsp := read(t, withData, Options{HideWarnings: true})
		require.Len(t, rsp.Frames, 1)
		if rsp.Frames[0].Meta != nil {
			require.Empty(t, rsp.Frames[0].Meta.Notices)
		}
		require.Equal(t, 2, len(rsp.Frames[0].Fields))
	})

	t.Run("a warning without data produces a warnings frame by default", func(t *testing.T) {
		rsp := read(t, noData, Options{})
		require.Len(t, rsp.Frames, 1)
		require.Equal(t, "Warnings", rsp.Frames[0].Name)
	})

	t.Run("a warning without data produces no frame when hidden", func(t *testing.T) {
		rsp := read(t, noData, Options{HideWarnings: true})
		require.Empty(t, rsp.Frames)
	})

	t.Run("errors are still reported when warnings are hidden", func(t *testing.T) {
		iter := jsoniter.ParseBytes(sdkjsoniter.ConfigDefault, []byte(`{"status":"error","errorType":"bad_data","error":"boom","warnings":["w"]}`))
		rsp := ReadPrometheusStyleResult(iter, Options{HideWarnings: true})
		require.EqualError(t, rsp.Error, "bad_data: boom")
	})
}

func TestReadPrometheusQueryStats(t *testing.T) {
	read := func(t *testing.T, payload string) *backend.DataResponse {
		t.Helper()
		iter := jsoniter.ParseBytes(sdkjsoniter.ConfigDefault, []byte(payload))
		rsp := ReadPrometheusStyleResult(iter, Options{})
		require.NoError(t, rsp.Error)
		return &rsp
	}

	instantResult := `[{"metric":{"__name__":"up","instance":"localhost"},"value":[1710000000,"1"]}]`
	perStep := `[[1710000000,12],[1710000060,18]]`

	for _, tc := range []struct {
		name string
		data string
	}{
		{
			name: "stats after result",
			data: `{"resultType":"vector","result":` + instantResult + `,"stats":{"samples":{"totalQueryableSamples":30,"totalQueryableSamplesPerStep":` + perStep + `}}}`,
		},
		{
			name: "stats before result",
			data: `{"stats":{"samples":{"totalQueryableSamples":30,"totalQueryableSamplesPerStep":` + perStep + `}},"resultType":"vector","result":` + instantResult + `}`,
		},
		{
			name: "stats and result before result type",
			data: `{"stats":{"samples":{"totalQueryableSamples":30,"totalQueryableSamplesPerStep":` + perStep + `}},"result":` + instantResult + `,"resultType":"vector"}`,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rsp := read(t, `{"status":"success","data":`+tc.data+`}`)
			require.Len(t, rsp.Frames, 1)
			require.NotNil(t, rsp.Frames[0].Meta)
			require.Equal(t, []data.QueryStat{{
				FieldConfig: data.FieldConfig{DisplayName: "Total queryable samples"},
				Value:       30,
			}}, rsp.Frames[0].Meta.Stats)

			custom, ok := rsp.Frames[0].Meta.Custom.(map[string]any)
			require.True(t, ok)
			require.Equal(t, "vector", custom["resultType"])
			rawStats, ok := custom["stats"].(map[string]any)
			require.True(t, ok)
			samples, ok := rawStats["samples"].(map[string]any)
			require.True(t, ok)
			require.Equal(t, float64(30), samples["totalQueryableSamples"])
			require.Len(t, samples["totalQueryableSamplesPerStep"], 2)
		})
	}

	t.Run("zero samples is retained as a typed stat", func(t *testing.T) {
		rsp := read(t, `{"status":"success","data":{"resultType":"vector","result":[],"stats":{"samples":{"totalQueryableSamples":0}}}}`)
		require.Len(t, rsp.Frames, 1)
		require.Len(t, rsp.Frames[0].Meta.Stats, 1)
		require.Equal(t, float64(0), rsp.Frames[0].Meta.Stats[0].Value)
	})

	t.Run("range stats are attached to the first frame only", func(t *testing.T) {
		rsp := read(t, `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"job":"one"},"values":[[1710000000,"1"]]},{"metric":{"job":"two"},"values":[[1710000000,"2"]]}],"stats":{"samples":{"totalQueryableSamples":2}}}}`)
		require.Len(t, rsp.Frames, 2)
		require.Len(t, rsp.Frames[0].Meta.Stats, 1)
		require.Empty(t, rsp.Frames[1].Meta.Stats)
	})

	t.Run("empty result creates a metadata-only frame", func(t *testing.T) {
		rsp := read(t, `{"status":"success","data":{"resultType":"matrix","result":[],"stats":{"samples":{"totalQueryableSamples":7}}}}`)
		require.Len(t, rsp.Frames, 1)
		require.Equal(t, "Query statistics", rsp.Frames[0].Name)
		require.Empty(t, rsp.Frames[0].Fields)
		require.Equal(t, float64(7), rsp.Frames[0].Meta.Stats[0].Value)
	})

	t.Run("malformed stats do not fail a valid query", func(t *testing.T) {
		rsp := read(t, `{"status":"success","data":{"resultType":"vector","result":`+instantResult+`,"stats":"not-an-object"}}`)
		require.Len(t, rsp.Frames, 1)
		require.Empty(t, rsp.Frames[0].Meta.Stats)
		custom := rsp.Frames[0].Meta.Custom.(map[string]any)
		require.Equal(t, "not-an-object", custom["stats"])
	})

	t.Run("malformed total omits only the typed stat", func(t *testing.T) {
		rsp := read(t, `{"status":"success","data":{"resultType":"vector","result":`+instantResult+`,"stats":{"samples":{"totalQueryableSamples":"unknown","totalQueryableSamplesPerStep":`+perStep+`}}}}`)
		require.Empty(t, rsp.Frames[0].Meta.Stats)
		custom := rsp.Frames[0].Meta.Custom.(map[string]any)
		require.NotNil(t, custom["stats"])
	})

	t.Run("missing stats leaves existing metadata unchanged", func(t *testing.T) {
		rsp := read(t, `{"status":"success","data":{"resultType":"vector","result":`+instantResult+`}}`)
		require.Empty(t, rsp.Frames[0].Meta.Stats)
		require.Equal(t, map[string]any{"resultType": "vector"}, rsp.Frames[0].Meta.Custom)
	})
}

func runScenario(name string, opts Options) func(t *testing.T) {
	return func(t *testing.T) {
		// Safe to disable, this is a test.
		// nolint:gosec
		f, err := os.Open(path.Join("testdata", name+".json"))
		require.NoError(t, err)

		iter := jsoniter.Parse(sdkjsoniter.ConfigDefault, f, 1024)
		rsp := ReadPrometheusStyleResult(iter, opts)

		if strings.Contains(name, "error") {
			require.Error(t, rsp.Error)
			return
		}

		if strings.Contains(name, "warnings") {
			hasWarning := false
			for _, frame := range rsp.Frames {
				for _, notice := range frame.Meta.Notices {
					if notice.Severity == data.NoticeSeverityWarning {
						hasWarning = true
						break
					}
				}
				if hasWarning {
					break
				}
			}

			require.True(t, hasWarning)
		}

		if strings.Contains(name, "infos") {
			hasInfo := false
			for _, frame := range rsp.Frames {
				for _, notice := range frame.Meta.Notices {
					if notice.Severity == data.NoticeSeverityInfo {
						hasInfo = true
						break
					}
				}
				if hasInfo {
					break
				}
			}

			require.True(t, hasInfo)
		}

		require.NoError(t, rsp.Error)

		fname := name + "-frame"
		experimental.CheckGoldenJSONResponse(t, "testdata", fname, &rsp, update)
	}
}

func TestTimeConversions(t *testing.T) {
	// include millisecond precision
	assert.Equal(t,
		time.Date(2020, time.September, 14, 15, 22, 25, 479000000, time.UTC),
		timeFromFloat(1600096945.479))

	ti, err := timeFromLokiString("1645030246277587968")
	require.NoError(t, err)
	// Loki date parsing
	assert.Equal(t,
		time.Date(2022, time.February, 16, 16, 50, 46, 277587968, time.UTC),
		ti)

	ti, err = timeFromLokiString("2000000000000000000")
	require.NoError(t, err)

	assert.Equal(t,
		time.Date(2033, time.May, 18, 3, 33, 20, 0, time.UTC),
		ti)
}

func TestReadPrometheusNumericStrings(t *testing.T) {
	t.Run("matrix", func(t *testing.T) {
		input := []byte(`{"status":"success","data":{"resultType":"matrix","result":[{"metric":{},"values":[[1,"1.25"],[2,"1.25e10"],[3,"NaN"],[4,"+Inf"],[5,"-Inf"]]}]}}`)
		rsp := ReadPrometheusStyleResult(jsoniter.ParseBytes(sdkjsoniter.ConfigDefault, input), Options{})
		require.NoError(t, rsp.Error)
		require.Len(t, rsp.Frames, 1)
		assertNumericStringValues(t, rsp.Frames[0].Fields[1])
	})

	t.Run("exemplars", func(t *testing.T) {
		input := []byte(`{"status":"success","data":[{"seriesLabels":{},"exemplars":[{"value":"1.25","timestamp":1},{"value":"1.25e10","timestamp":2},{"value":"NaN","timestamp":3},{"value":"+Inf","timestamp":4},{"value":"-Inf","timestamp":5}]}]}`)
		rsp := ReadPrometheusStyleResult(jsoniter.ParseBytes(sdkjsoniter.ConfigDefault, input), Options{})
		require.NoError(t, rsp.Error)
		require.Len(t, rsp.Frames, 1)
		assertNumericStringValues(t, rsp.Frames[0].Fields[1])
	})
}

func assertNumericStringValues(t *testing.T, field *data.Field) {
	t.Helper()
	require.Equal(t, 5, field.Len())
	assert.Equal(t, 1.25, field.At(0))
	assert.Equal(t, 1.25e10, field.At(1))
	assert.True(t, math.IsNaN(field.At(2).(float64)))
	assert.Equal(t, math.Inf(1), field.At(3))
	assert.Equal(t, math.Inf(-1), field.At(4))
}

func readTestdata(t *testing.T, name string, opt Options) backend.DataResponse {
	t.Helper()
	// nolint:gosec
	f, err := os.Open(path.Join("testdata", name+".json"))
	require.NoError(t, err)
	defer func() { _ = f.Close() }()
	return ReadPrometheusStyleResult(jsoniter.Parse(sdkjsoniter.ConfigDefault, f, 1024), opt)
}

func TestReadPrometheusStyleResultMaxSeries(t *testing.T) {
	read := readTestdata

	t.Run("series count at the limit is returned in full", func(t *testing.T) {
		rsp := read(t, "prom-vector", Options{MaxSeries: 5})
		require.NoError(t, rsp.Error)
		require.Len(t, rsp.Frames, 5)
	})

	t.Run("zero means no limit", func(t *testing.T) {
		rsp := read(t, "prom-vector", Options{})
		require.NoError(t, rsp.Error)
		require.Len(t, rsp.Frames, 5)
	})

	t.Run("series count over the limit fails without frames", func(t *testing.T) {
		for _, name := range []string{"prom-vector", "prom-matrix", "prom-matrix-histogram-partitioned"} {
			t.Run(name, func(t *testing.T) {
				rsp := read(t, name, Options{MaxSeries: 1})
				require.ErrorIs(t, rsp.Error, ErrMaxSeriesExceeded)
				require.ErrorContains(t, rsp.Error, "more than 1 series")
				require.ErrorContains(t, rsp.Error, "err-prometheus-max-series-per-query")
				require.Equal(t, backend.ErrorSourceDownstream, rsp.ErrorSource)
				require.Empty(t, rsp.Frames)
			})
		}
	})

	t.Run("a long vector over the limit fails without frames", func(t *testing.T) {
		rsp := read(t, "prom-vector", Options{MaxSeries: 1, LongVector: true})
		require.ErrorIs(t, rsp.Error, ErrMaxSeriesExceeded)
		require.Empty(t, rsp.Frames)
	})
}

// TestReadPrometheusStyleResultOnFrame makes sure that OnFrame gets each series but the last, in the order that
// ReadPrometheusStyleResult returns them, and that the result keeps only the last series.
func TestReadPrometheusStyleResultOnFrame(t *testing.T) {
	collect := func(written *data.Frames) func(*data.Frame) error {
		return func(f *data.Frame) error {
			*written = append(*written, f)
			return nil
		}
	}

	for _, name := range []string{
		"prom-matrix",
		"prom-query-range-big",
		"prom-vector",
		"prom-matrix-with-nans",
		"prom-matrix-histogram-partitioned",
		"prom-vector-histogram-no-labels",
	} {
		t.Run(name, func(t *testing.T) {
			expected := readTestdata(t, name, Options{})
			require.NoError(t, expected.Error)

			var written data.Frames
			rsp := readTestdata(t, name, Options{OnFrame: collect(&written)})
			require.NoError(t, rsp.Error)
			require.Len(t, rsp.Frames, 1)
			require.Len(t, written, len(expected.Frames)-1)
			// The JSON treats NaN and Inf values as equal.
			e, err := json.Marshal(expected.Frames)
			require.NoError(t, err)
			a, err := json.Marshal(append(written, rsp.Frames...))
			require.NoError(t, err)
			require.Equal(t, string(e), string(a))
		})
	}

	t.Run("notices go on the last series", func(t *testing.T) {
		for _, name := range []string{"prom-warnings", "prom-infos"} {
			t.Run(name, func(t *testing.T) {
				expected := readTestdata(t, name, Options{})
				require.NoError(t, expected.Error)

				var written data.Frames
				rsp := readTestdata(t, name, Options{OnFrame: collect(&written)})
				require.NoError(t, rsp.Error)
				require.NotEmpty(t, written)
				for _, f := range written {
					require.Empty(t, f.Meta.Notices)
				}
				require.Len(t, rsp.Frames, 1)
				require.NotEmpty(t, rsp.Frames[0].Meta.Notices)
				require.Equal(t, expected.Frames[0].Meta.Notices, rsp.Frames[0].Meta.Notices)
			})
		}
	})

	t.Run("an OnFrame error stops the read", func(t *testing.T) {
		writeErr := errors.New("write failed")
		calls := 0
		rsp := readTestdata(t, "prom-query-range-big", Options{OnFrame: func(*data.Frame) error {
			calls++
			return writeErr
		}})
		require.ErrorIs(t, rsp.Error, writeErr)
		require.Equal(t, 1, calls)
		require.Empty(t, rsp.Frames)
	})

	t.Run("the series limit still fails once the limit is sent", func(t *testing.T) {
		var written data.Frames
		rsp := readTestdata(t, "prom-vector", Options{MaxSeries: 2, OnFrame: collect(&written)})
		require.ErrorIs(t, rsp.Error, ErrMaxSeriesExceeded)
		require.Equal(t, backend.ErrorSourceDownstream, rsp.ErrorSource)
		require.Empty(t, rsp.Frames)
		require.Len(t, written, 2)
	})

	t.Run("a long vector ignores OnFrame", func(t *testing.T) {
		expected := readTestdata(t, "prom-vector", Options{LongVector: true})
		require.NoError(t, expected.Error)

		calls := 0
		rsp := readTestdata(t, "prom-vector", Options{LongVector: true, OnFrame: func(*data.Frame) error {
			calls++
			return nil
		}})
		require.NoError(t, rsp.Error)
		require.Zero(t, calls)
		e, err := json.Marshal(expected.Frames)
		require.NoError(t, err)
		a, err := json.Marshal(rsp.Frames)
		require.NoError(t, err)
		require.Equal(t, string(e), string(a))
	})

	t.Run("a long vector with one frame per series streams those frames", func(t *testing.T) {
		input := makeDistinctLabelVectorWorkload(200)
		read := func(opt Options) backend.DataResponse {
			return ReadPrometheusStyleResult(jsoniter.ParseBytes(sdkjsoniter.ConfigDefault, input), opt)
		}
		expected := read(Options{LongVector: true})
		require.NoError(t, expected.Error)
		require.Len(t, expected.Frames, 200)

		var written data.Frames
		rsp := read(Options{LongVector: true, OnFrame: collect(&written)})
		require.NoError(t, rsp.Error)
		require.Len(t, rsp.Frames, 1)
		require.Len(t, written, 199)
		e, err := json.Marshal(expected.Frames)
		require.NoError(t, err)
		a, err := json.Marshal(append(written, rsp.Frames...))
		require.NoError(t, err)
		require.Equal(t, string(e), string(a))
	})

	t.Run("an OnFrame error stops a long vector with one frame per series", func(t *testing.T) {
		writeErr := errors.New("write failed")
		calls := 0
		rsp := ReadPrometheusStyleResult(jsoniter.ParseBytes(sdkjsoniter.ConfigDefault, makeDistinctLabelVectorWorkload(200)),
			Options{LongVector: true, OnFrame: func(*data.Frame) error {
				calls++
				return writeErr
			}})
		require.ErrorIs(t, rsp.Error, writeErr)
		require.Empty(t, rsp.Frames)
		require.Equal(t, 1, calls)
	})
}
