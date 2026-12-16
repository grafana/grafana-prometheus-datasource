package querydata_test

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/grafana/grafana-plugin-sdk-go/genproto/pluginv2"
	"github.com/stretchr/testify/require"
)

// vectorBody makes an instant vector response with n series, with the labels that labels returns for each.
func vectorBody(n int, labels func(s int) string) []byte {
	var b strings.Builder
	b.WriteString(`{"status":"success","data":{"resultType":"vector","result":[`)
	for s := range n {
		if s > 0 {
			b.WriteByte(',')
		}
		fmt.Fprintf(&b, `{"metric":{%s},"value":[1700000000,"%d"]}`, labels(s), s)
	}
	b.WriteString(`]}}`)
	return []byte(b.String())
}

// sharedLabels gives each series the same 10 label names, with a unique instance.
func sharedLabels(s int) string {
	l := fmt.Sprintf(`"__name__":"http_requests_total","job":"api","instance":"10.%d.%d.%d:9090"`, s/65536, s/256%256, s%256)
	for k := range 7 {
		l += fmt.Sprintf(`,"label_%d":"value_%d"`, k, (s+k)%10)
	}
	return l
}

// raggedLabels adds 3 of 200 extra label names to the shared ones.
func raggedLabels(s int) string {
	l := sharedLabels(s)
	for k := range 3 {
		l += fmt.Sprintf(`,"extra_%d":"x"`, (s+k*67)%200)
	}
	return l
}

func oneLabel(s int) string {
	return fmt.Sprintf(`"instance":"10.%d.%d.%d:9090"`, s/65536, s/256%256, s%256)
}

func ownLabelName(s int) string { return fmt.Sprintf(`"l%d":"v"`, s) }

// BenchmarkInstantTable compares Execute and ExecuteChunked on instant table queries (grafana/data-sources#3062):
// the grafana/grafana#133856 shape, one long frame of up to 200,000 series, ragged labels and the #468 fallback to
// one frame per series.
//
//	go test -run '^$' -bench BenchmarkInstantTable -benchmem -count 6 ./querydata/ | tee instant-table.txt
//	benchstat -col /method instant-table.txt
func BenchmarkInstantTable(b *testing.B) {
	table := func(refID, expr string) backend.DataQuery {
		return rawQuery(refID, fmt.Sprintf(`{"expr":%q,"instant":true,"format":"table","longVector":true}`, expr))
	}
	big := vectorBody(25000, sharedLabels)
	small := vectorBody(25000, oneLabel)
	shape133856 := []backend.DataQuery{table("Q0", "big")}
	for i := 1; i < 8; i++ {
		shape133856 = append(shape133856, table(fmt.Sprintf("Q%d", i), "small"))
	}
	one := []backend.DataQuery{table("A", "q")}

	workloads := []struct {
		name    string
		bodies  map[string][]byte
		queries []backend.DataQuery
	}{
		{"shape-133856", map[string][]byte{"big": big, "small": small}, shape133856},
		{"one-25000", map[string][]byte{"q": big}, one},
		{"one-100000", map[string][]byte{"q": vectorBody(100000, sharedLabels)}, one},
		{"one-200000", map[string][]byte{"q": vectorBody(200000, sharedLabels)}, one},
		{"ragged-25000", map[string][]byte{"q": vectorBody(25000, raggedLabels)}, one},
		{"fallback-25000", map[string][]byte{"q": vectorBody(25000, ownLabelName)}, one},
	}

	grafanaCfg := config.NewGrafanaCfg(map[string]string{config.ConcurrentQueryCount: "10"})
	pluginCtx := backend.PluginContext{GrafanaConfig: grafanaCfg}
	ctx := config.WithGrafanaConfig(context.Background(), grafanaCfg)

	for _, wl := range workloads {
		tctx, err := setup()
		require.NoError(b, err)
		tctx.httpProvider.roundTrip = func(req *http.Request) (*http.Response, error) {
			if err := req.ParseForm(); err != nil {
				return nil, err
			}
			body, ok := wl.bodies[req.Form.Get("query")]
			if !ok || req.URL.Path != "/api/v1/query" {
				return nil, fmt.Errorf("no fixture for %s", req.URL)
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(bytes.NewReader(body))}, nil
		}

		execute := func() {
			rsp, err := tctx.queryData.Execute(ctx, &backend.QueryDataRequest{Queries: wl.queries, PluginContext: pluginCtx})
			require.NoError(b, err)
			for refID, r := range rsp.Responses {
				require.NoError(b, r.Error, refID)
			}
			_, err = backend.ToProto().QueryDataResponse(backend.DataFrameFormat_ARROW, rsp)
			require.NoError(b, err)
		}
		b.Run(wl.name+"/method=Execute", func(b *testing.B) {
			peak := peakHeap(execute)
			b.ReportAllocs()
			for b.Loop() {
				execute()
			}
			b.ReportMetric(peak, "peak_heap_bytes")
		})

		executeChunked := func() {
			w := backend.NewChunkedDataWriter(backend.DataFrameFormat_ARROW, func(c *pluginv2.QueryChunkedDataResponse) error {
				if c.Error != "" {
					return fmt.Errorf("%s: %s", c.RefId, c.Error)
				}
				return nil
			})
			req := &backend.QueryChunkedDataRequest{Queries: wl.queries, PluginContext: pluginCtx, Format: backend.DataFrameFormat_ARROW}
			require.NoError(b, tctx.queryData.ExecuteChunked(ctx, req, w))
		}
		b.Run(wl.name+"/method=ExecuteChunked", func(b *testing.B) {
			peak := peakHeap(executeChunked)
			b.ReportAllocs()
			for b.Loop() {
				executeChunked()
			}
			b.ReportMetric(peak, "peak_heap_bytes")
		})
	}
}
