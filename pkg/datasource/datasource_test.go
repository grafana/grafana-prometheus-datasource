package datasource

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	sdkdatasource "github.com/grafana/grafana-plugin-sdk-go/backend/datasource"
	"github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/grafana/grafana-plugin-sdk-go/experimental/datasourcetest"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/stretchr/testify/require"
)

// TestQueryChunkedDataMatchesQueryData runs both methods through the plugin's gRPC server, with the SDK middleware,
// against a fake Prometheus.
func TestQueryChunkedDataMatchesQueryData(t *testing.T) {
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

	plugin, err := datasourcetest.Manage(NewInstanceFactory(), datasourcetest.ManageOpts{Address: freeAddress(t)})
	require.NoError(t, err)
	t.Cleanup(func() { _ = plugin.Shutdown() })

	pluginCtx := backend.PluginContext{DataSourceInstanceSettings: &backend.DataSourceInstanceSettings{
		UID:      "prometheus",
		URL:      prom.URL,
		JSONData: json.RawMessage(`{"oauthPassThru":true}`),
	}}
	queries := []backend.DataQuery{{
		RefID:     "A",
		JSON:      []byte(`{"expr":"up","range":true}`),
		Interval:  15 * time.Second,
		TimeRange: backend.TimeRange{From: time.Unix(1435781430, 0), To: time.Unix(1435781460, 0)},
	}}
	const token = "Bearer test-token"

	unaryReq := &backend.QueryDataRequest{PluginContext: pluginCtx, Queries: queries}
	unaryReq.SetHTTPHeader(backend.OAuthIdentityTokenHeaderName, token)
	unary, err := plugin.Client.QueryData(context.Background(), unaryReq)
	require.NoError(t, err)

	for _, format := range []backend.DataFrameFormat{backend.DataFrameFormat_ARROW, backend.DataFrameFormat_JSON} {
		chunkedReq := &backend.QueryChunkedDataRequest{PluginContext: pluginCtx, Queries: queries, Format: format}
		chunkedReq.SetHTTPHeader(backend.OAuthIdentityTokenHeaderName, token)
		chunked, err := plugin.Client.QueryChunkedData(context.Background(), chunkedReq)
		require.NoError(t, err)

		expected := unary.Responses["A"]
		actual := chunked.Responses["A"]
		require.NoError(t, expected.Error)
		require.NoError(t, actual.Error)
		require.Len(t, actual.Frames, len(expected.Frames))
		e, err := json.Marshal(expected.Frames)
		require.NoError(t, err)
		a, err := json.Marshal(actual.Frames)
		require.NoError(t, err)
		require.JSONEq(t, string(e), string(a))
	}

	mu.Lock()
	defer mu.Unlock()
	require.Equal(t, []string{token, token, token}, authorization, "both methods forward the OAuth token")
}

func freeAddress(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	addr := l.Addr().String()
	require.NoError(t, l.Close())
	return addr
}

const vectorResponse = `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"__name__":"up"},"value":[1795100000,"1"]}]}}`

var ttlConfig = config.NewGrafanaCfg(map[string]string{"GF_INSTANCE_FEATURE_TOGGLES_ENABLE": "ttlPluginInstanceManager"})

func pluginContext(id int, url string) backend.PluginContext {
	return backend.PluginContext{
		Namespace:     "stacks-1",
		GrafanaConfig: ttlConfig,
		DataSourceInstanceSettings: &backend.DataSourceInstanceSettings{
			ID:       int64(id),
			UID:      fmt.Sprintf("ds-%d", id),
			Type:     "prometheus",
			URL:      url,
			JSONData: []byte(`{}`),
		},
	}
}

func queryUp(t *testing.T, ds *Datasource, pCtx backend.PluginContext) {
	t.Helper()
	ctx := config.WithGrafanaConfig(context.Background(), ttlConfig)
	res, err := ds.QueryData(ctx, &backend.QueryDataRequest{
		PluginContext: pCtx,
		Queries: []backend.DataQuery{{
			RefID:     "A",
			JSON:      []byte(`{"expr":"up","instant":true}`),
			TimeRange: backend.TimeRange{From: time.Unix(1795099940, 0), To: time.Unix(1795100000, 0)},
		}},
	})
	require.NoError(t, err)
	require.NoError(t, res.Responses["A"].Error)
}

func activeInstances(t *testing.T) float64 {
	t.Helper()
	families, err := prometheus.DefaultGatherer.Gather()
	require.NoError(t, err)
	for _, f := range families {
		if f.GetName() == "plugins_active_instances" {
			return f.GetMetric()[0].GetGauge().GetValue()
		}
	}
	t.Fatal("plugins_active_instances is not registered")
	return 0
}

func TestInstanceFactoryCachesEachDataSourceOnce(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Connection", "close")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(vectorResponse))
	}))
	t.Cleanup(srv.Close)

	im := sdkdatasource.NewInstanceManager(NewInstanceFactory())
	query := func(id int) {
		pCtx := pluginContext(id, srv.URL)
		inst, err := im.Get(config.WithGrafanaConfig(context.Background(), ttlConfig), pCtx)
		require.NoError(t, err)
		queryUp(t, inst.(*Datasource), pCtx)
	}

	query(0)
	instancesBefore, goroutinesBefore := activeInstances(t), runtime.NumGoroutine()
	const dataSources = 50
	for id := 1; id <= dataSources; id++ {
		query(id)
	}

	require.Equal(t, float64(dataSources), activeInstances(t)-instancesBefore)
	require.Less(t, runtime.NumGoroutine()-goroutinesBefore, dataSources/5)
}

func TestDatasourceDisposeClosesIdleConnections(t *testing.T) {
	closed := make(chan struct{}, 1)
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(vectorResponse))
	}))
	srv.Config.ConnState = func(_ net.Conn, state http.ConnState) {
		if state == http.StateClosed {
			select {
			case closed <- struct{}{}:
			default:
			}
		}
	}
	srv.Start()
	t.Cleanup(srv.Close)

	pCtx := pluginContext(1, srv.URL)
	inst, err := NewInstanceFactory()(config.WithGrafanaConfig(context.Background(), ttlConfig), *pCtx.DataSourceInstanceSettings)
	require.NoError(t, err)
	ds := inst.(*Datasource)
	queryUp(t, ds, pCtx)

	ds.Dispose()

	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Fatal("the idle upstream connection is still open after Dispose")
	}
}

func brokenSettings(pCtx backend.PluginContext) backend.PluginContext {
	settings := *pCtx.DataSourceInstanceSettings
	settings.Updated = settings.Updated.Add(time.Minute)
	settings.JSONData = []byte(`{`)
	pCtx.DataSourceInstanceSettings = &settings
	return pCtx
}

func TestBrokenSettingsKeepActiveInstancesCount(t *testing.T) {
	pCtx := pluginContext(1, "http://localhost:9090")
	pCtx.GrafanaConfig = config.NewGrafanaCfg(nil)
	ctx := config.WithGrafanaConfig(context.Background(), pCtx.GrafanaConfig)
	im := sdkdatasource.NewInstanceManager(NewInstanceFactory())
	before := activeInstances(t)

	_, err := im.Get(ctx, pCtx)
	require.NoError(t, err)
	broken := brokenSettings(pCtx)
	for range 3 {
		_, _ = im.Get(ctx, broken)
	}

	// The SDK disposes a replaced instance, and decrements the gauge, 5 s after the replacement.
	time.Sleep(6 * time.Second)
	require.Equal(t, before+1, activeInstances(t))
}

func TestInstanceFactoryReturnsBuildErrorFromHandlers(t *testing.T) {
	pCtx := brokenSettings(pluginContext(1, "http://localhost:9090"))
	ctx := config.WithGrafanaConfig(context.Background(), ttlConfig)
	inst, err := NewInstanceFactory()(ctx, *pCtx.DataSourceInstanceSettings)
	require.NoError(t, err)
	ds := inst.(*Datasource)

	_, err = ds.QueryData(ctx, &backend.QueryDataRequest{PluginContext: pCtx, Queries: []backend.DataQuery{{RefID: "A"}}})
	require.ErrorContains(t, err, "error reading settings")

	health, err := ds.CheckHealth(ctx, &backend.CheckHealthRequest{PluginContext: pCtx})
	require.NoError(t, err)
	require.Equal(t, backend.HealthStatusError, health.Status)
	require.Contains(t, health.Message, "error reading settings")
	require.True(t, strings.HasSuffix(health.Message, " - error getting datasource info"), health.Message)
}
