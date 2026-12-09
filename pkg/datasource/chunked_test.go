package datasource

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/grafana/grafana-plugin-sdk-go/experimental/datasourcetest"
	"github.com/stretchr/testify/require"
)

var rangeQuery = []backend.DataQuery{{
	RefID:     "A",
	JSON:      []byte(`{"expr":"up","range":true}`),
	Interval:  15 * time.Second,
	TimeRange: backend.TimeRange{From: time.Unix(1435781430, 0), To: time.Unix(1435781460, 0)},
}}

// managePlugin serves the plugin over gRPC with the SDK middleware, as Grafana calls it. The SDK registers its
// metrics globally, so a test binary can call it only once.
func managePlugin(t *testing.T) datasourcetest.TestPlugin {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	addr := l.Addr().String()
	require.NoError(t, l.Close())

	plugin, err := datasourcetest.Manage(NewInstanceFactory(), datasourcetest.ManageOpts{Address: addr})
	require.NoError(t, err)
	t.Cleanup(func() { _ = plugin.Shutdown() })
	return plugin
}

var formats = []backend.DataFrameFormat{backend.DataFrameFormat_ARROW, backend.DataFrameFormat_JSON}

var formatName = map[backend.DataFrameFormat]string{backend.DataFrameFormat_ARROW: "arrow", backend.DataFrameFormat_JSON: "json"}

// TestQueryChunkedData compares both methods through the plugin's gRPC server.
func TestQueryChunkedData(t *testing.T) {
	plugin := managePlugin(t)
	t.Run("same frames as QueryData", func(t *testing.T) { testChunkedFrames(t, plugin) })
	t.Run("instance error of QueryData", func(t *testing.T) { testChunkedInstanceError(t, plugin) })
	t.Run("connection error of QueryData", func(t *testing.T) { testChunkedConnectionError(t, plugin) })
	t.Run("response limit of QueryData", func(t *testing.T) { testChunkedResponseLimit(t, plugin) })
}

func testChunkedFrames(t *testing.T, plugin datasourcetest.TestPlugin) {
	matrix, err := os.ReadFile("../promlib/converter/testdata/prom-matrix.json")
	require.NoError(t, err)

	var mu sync.Mutex
	var authorization []string
	prom := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		authorization = append(authorization, r.Header.Get("Authorization"))
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(matrix)
	}))
	t.Cleanup(prom.Close)

	pCtx := pluginContext(1, prom.URL)
	pCtx.DataSourceInstanceSettings.JSONData = []byte(`{"oauthPassThru":true}`)
	const token = "Bearer test-token"

	unaryReq := &backend.QueryDataRequest{PluginContext: pCtx, Queries: rangeQuery}
	unaryReq.SetHTTPHeader(backend.OAuthIdentityTokenHeaderName, token)
	unary, err := plugin.Client.QueryData(context.Background(), unaryReq)
	require.NoError(t, err)
	expected := unary.Responses["A"]
	require.NoError(t, expected.Error)
	require.NotEmpty(t, expected.Frames)
	e, err := json.Marshal(expected.Frames)
	require.NoError(t, err)

	for _, format := range formats {
		t.Run(formatName[format], func(t *testing.T) {
			req := &backend.QueryChunkedDataRequest{PluginContext: pCtx, Queries: rangeQuery, Format: format}
			req.SetHTTPHeader(backend.OAuthIdentityTokenHeaderName, token)
			chunked, err := plugin.Client.QueryChunkedData(context.Background(), req)
			require.NoError(t, err)

			actual := chunked.Responses["A"]
			require.NoError(t, actual.Error)
			require.Len(t, actual.Frames, len(expected.Frames))
			a, err := json.Marshal(actual.Frames)
			require.NoError(t, err)
			require.JSONEq(t, string(e), string(a))
		})
	}

	mu.Lock()
	defer mu.Unlock()
	require.Equal(t, []string{token, token, token}, authorization, "both methods forward the OAuth token")
}

func testChunkedInstanceError(t *testing.T, plugin datasourcetest.TestPlugin) {
	pCtx := brokenSettings(pluginContext(2, "http://localhost:9090"))

	_, queryDataErr := plugin.Client.QueryData(context.Background(), &backend.QueryDataRequest{PluginContext: pCtx, Queries: rangeQuery})
	require.ErrorContains(t, queryDataErr, "error reading settings")

	for _, format := range formats {
		t.Run(formatName[format], func(t *testing.T) {
			req := &backend.QueryChunkedDataRequest{PluginContext: pCtx, Queries: rangeQuery, Format: format}
			_, err := plugin.Client.QueryChunkedData(context.Background(), req)
			require.EqualError(t, err, queryDataErr.Error())
		})
	}
}

func testChunkedConnectionError(t *testing.T, plugin datasourcetest.TestPlugin) {
	prom := httptest.NewServer(http.NotFoundHandler())
	url := prom.URL
	prom.Close()

	pCtx := pluginContext(3, url)

	unary, err := plugin.Client.QueryData(context.Background(), &backend.QueryDataRequest{PluginContext: pCtx, Queries: rangeQuery})
	require.NoError(t, err)
	expected := unary.Responses["A"]
	require.Error(t, expected.Error)
	require.NotZero(t, expected.Status)

	for _, format := range formats {
		t.Run(formatName[format], func(t *testing.T) {
			req := &backend.QueryChunkedDataRequest{PluginContext: pCtx, Queries: rangeQuery, Format: format}
			chunked, err := plugin.Client.QueryChunkedData(context.Background(), req)
			require.NoError(t, err)

			actual := chunked.Responses["A"]
			require.EqualError(t, actual.Error, expected.Error.Error())
			require.Equal(t, expected.Status, actual.Status)
			require.Equal(t, expected.ErrorSource, actual.ErrorSource)
		})
	}
}

func testChunkedResponseLimit(t *testing.T, plugin datasourcetest.TestPlugin) {
	matrix, err := os.ReadFile("../promlib/converter/testdata/prom-matrix.json")
	require.NoError(t, err)
	prom := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(matrix)
	}))
	t.Cleanup(prom.Close)

	pCtx := pluginContext(4, prom.URL)
	pCtx.GrafanaConfig = config.NewGrafanaCfg(map[string]string{
		"GF_INSTANCE_FEATURE_TOGGLES_ENABLE": "ttlPluginInstanceManager",
		config.ResponseLimit:                 "10",
	})

	unary, err := plugin.Client.QueryData(context.Background(), &backend.QueryDataRequest{PluginContext: pCtx, Queries: rangeQuery})
	require.NoError(t, err)
	expected := unary.Responses["A"]
	require.ErrorContains(t, expected.Error, "limit")

	for _, format := range formats {
		t.Run(formatName[format], func(t *testing.T) {
			req := &backend.QueryChunkedDataRequest{PluginContext: pCtx, Queries: rangeQuery, Format: format}
			chunked, err := plugin.Client.QueryChunkedData(context.Background(), req)
			require.NoError(t, err)

			actual := chunked.Responses["A"]
			require.Len(t, actual.Frames, len(expected.Frames))
			require.EqualError(t, actual.Error, expected.Error.Error())
			require.Equal(t, expected.Status, actual.Status)
			require.Equal(t, expected.ErrorSource, actual.ErrorSource)
		})
	}
}
