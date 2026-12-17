package querydata

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/grafana/grafana-plugin-sdk-go/data"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib/models"
)

func TestIsPrometheusResponse(t *testing.T) {
	for _, code := range []int{200, 204, 299, 400, 422, 503} {
		assert.True(t, isPrometheusResponse(code), code)
	}
	for _, code := range []int{100, 300, 301, 401, 403, 404, 429, 500, 502, 504} {
		assert.False(t, isPrometheusResponse(code), code)
	}
}

func TestUnexpectedResponse(t *testing.T) {
	qd := QueryData{log: log.New()}
	q := &models.Query{Expr: "up", Step: 15 * time.Second}

	t.Run("sets the error, status, source and an empty frame", func(t *testing.T) {
		res := createMockResponse(http.StatusBadGateway, "bad gateway")
		rsp := qd.unexpectedResponse(context.Background(), q, res)

		require.EqualError(t, rsp.Error, "unexpected response with status code 502: bad gateway")
		assert.Equal(t, backend.Status(http.StatusBadGateway), rsp.Status)
		assert.Equal(t, backend.ErrorSourceFromHTTPStatus(http.StatusBadGateway), rsp.ErrorSource)
		require.Len(t, rsp.Frames, 1)
		assert.Equal(t, 0, rsp.Frames[0].Rows())
		require.NotNil(t, rsp.Frames[0].Meta)
		assert.Equal(t, "Expr: up\nStep: 15s", rsp.Frames[0].Meta.ExecutedQueryString)
	})

	t.Run("keeps the first 1024 bytes of the body", func(t *testing.T) {
		res := createMockResponse(http.StatusInternalServerError, strings.Repeat("x", 2000))
		rsp := qd.unexpectedResponse(context.Background(), q, res)

		require.EqualError(t, rsp.Error, "unexpected response with status code 500: "+strings.Repeat("x", 1024))
	})
}

func TestAddFirstFrameMetadata(t *testing.T) {
	q := &models.Query{Expr: "up", Step: 15 * time.Second}
	header := http.Header{"Server-Timing": []string{"equivalent_samples_read;val=20000"}}

	t.Run("adds the executed query, calculated min step and stats", func(t *testing.T) {
		frame := data.NewFrame("")
		addMetadataToMultiFrame(q, frame)
		addFirstFrameMetadata(q, frame, header, models.RangeQueryType)

		assert.Equal(t, "Expr: up\nStep: 15s", frame.Meta.ExecutedQueryString)
		assert.Equal(t, map[string]any{"calculatedMinStep": int64(15000)}, frame.Meta.Custom)
		assert.Equal(t, []data.QueryStat{
			{FieldConfig: data.FieldConfig{DisplayName: "Range: Equivalent samples read", Unit: "short"}, Value: 20000},
		}, frame.Meta.Stats)
	})

	t.Run("keeps existing custom metadata and stats", func(t *testing.T) {
		frame := data.NewFrame("")
		frame.Meta = &data.FrameMeta{
			Custom: map[string]any{"resultType": "matrix"},
			Stats:  []data.QueryStat{{FieldConfig: data.FieldConfig{DisplayName: "Total queryable samples"}, Value: 30}},
		}
		addFirstFrameMetadata(q, frame, header, models.RangeQueryType)

		assert.Equal(t, map[string]any{"resultType": "matrix", "calculatedMinStep": int64(15000)}, frame.Meta.Custom)
		require.Len(t, frame.Meta.Stats, 2)
		assert.Equal(t, "Total queryable samples", frame.Meta.Stats[0].DisplayName)
	})
}
