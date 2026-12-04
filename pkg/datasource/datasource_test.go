package datasource

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	sdkdatasource "github.com/grafana/grafana-plugin-sdk-go/backend/datasource"
	sdkhttpclient "github.com/grafana/grafana-plugin-sdk-go/backend/httpclient"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/grafana/grafana-plugin-sdk-go/config"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/stretchr/testify/require"

	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib"
	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib/querydata"
)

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

func replySizeRejections(t *testing.T) float64 {
	t.Helper()
	families, err := prometheus.DefaultGatherer.Gather()
	require.NoError(t, err)
	for _, f := range families {
		if f.GetName() == "grafana_prometheus_plugin_backend_reply_size_guard_rejected_count" {
			return f.GetMetric()[0].GetCounter().GetValue()
		}
	}
	return 0
}

func queryThreeSeries(t *testing.T, maxReplySize int64) backend.DataResponse {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"status":"success","data":{"resultType":"vector","result":[`+
			`{"metric":{"__name__":"up","job":"a"},"value":[1,"1"]},`+
			`{"metric":{"__name__":"up","job":"b"},"value":[1,"0"]},`+
			`{"metric":{"__name__":"up","job":"c"},"value":[1,"1"]}]}}`)
	}))
	t.Cleanup(srv.Close)

	d := &Datasource{Service: promlib.NewService(sdkhttpclient.NewProvider(), log.NewNullLogger(), nil), log: log.NewNullLogger(), maxReplySize: maxReplySize}
	resp, err := d.QueryData(context.Background(), &backend.QueryDataRequest{
		PluginContext: backend.PluginContext{
			DataSourceInstanceSettings: &backend.DataSourceInstanceSettings{UID: "prom", URL: srv.URL, JSONData: []byte("{}")},
			GrafanaConfig:              config.NewGrafanaCfg(map[string]string{"concurrent_query_count": "10"}),
		},
		Queries: []backend.DataQuery{{RefID: "A", JSON: []byte(`{"expr":"up","instant":true}`), TimeRange: backend.TimeRange{From: time.Unix(0, 0), To: time.Unix(600, 0)}}},
	})
	require.NoError(t, err)
	return resp.Responses["A"]
}

func TestQueryDataReplySizeGuard(t *testing.T) {
	tests := []struct {
		name         string
		maxReplySize int64
		rejected     bool
	}{
		{name: "fails a reply over the limit", maxReplySize: 64, rejected: true},
		{name: "keeps a reply under the limit", maxReplySize: querydata.MaxReplySize},
		{name: "keeps every reply when off", maxReplySize: 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			before := replySizeRejections(t)
			res := queryThreeSeries(t, tt.maxReplySize)
			if tt.rejected {
				require.ErrorIs(t, res.Error, querydata.ErrReplyTooLarge)
				require.Equal(t, backend.ErrorSourceDownstream, res.ErrorSource)
				require.Empty(t, res.Frames)
				require.Equal(t, before+1, replySizeRejections(t))
				return
			}
			require.NoError(t, res.Error)
			require.Len(t, res.Frames, 3)
			require.Equal(t, before, replySizeRejections(t))
		})
	}
}

func TestInstanceFactoryReadsTheReplySizeGuardSwitch(t *testing.T) {
	tests := []struct {
		value string
		want  int64
	}{
		{value: "", want: querydata.MaxReplySize},
		{value: "true", want: querydata.MaxReplySize},
		{value: "false", want: 0},
		{value: "0", want: 0},
	}
	for _, tt := range tests {
		t.Run("value="+tt.value, func(t *testing.T) {
			t.Setenv(replySizeGuardEnv, tt.value)
			inst, err := NewInstanceFactory()(context.Background(), backend.DataSourceInstanceSettings{})
			require.NoError(t, err)
			d, ok := inst.(*Datasource)
			require.True(t, ok)
			require.Equal(t, tt.want, d.maxReplySize)
		})
	}
}
