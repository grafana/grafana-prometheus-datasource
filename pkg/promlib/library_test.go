package promlib

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/datasource"
	sdkhttpclient "github.com/grafana/grafana-plugin-sdk-go/backend/httpclient"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/stretchr/testify/require"
)

type fakeSender struct {
	Responses []*backend.CallResourceResponse
}

func (sender *fakeSender) Send(resp *backend.CallResourceResponse) error {
	sender.Responses = append(sender.Responses, resp)
	return nil
}

type fakeRoundtripper struct {
	Req *http.Request
}

func (rt *fakeRoundtripper) RoundTrip(req *http.Request) (*http.Response, error) {
	rt.Req = req
	return &http.Response{
		Status:        "200",
		StatusCode:    200,
		Header:        nil,
		Body:          io.NopCloser(http.NoBody),
		ContentLength: 0,
	}, nil
}

type fakeHTTPClientProvider struct {
	sdkhttpclient.Provider
	Roundtripper *fakeRoundtripper
}

func (provider *fakeHTTPClientProvider) New(opts ...sdkhttpclient.Options) (*http.Client, error) {
	client := &http.Client{}
	provider.Roundtripper = &fakeRoundtripper{}
	client.Transport = provider.Roundtripper
	return client, nil
}

func (provider *fakeHTTPClientProvider) GetTransport(opts ...sdkhttpclient.Options) (http.RoundTripper, error) {
	return &fakeRoundtripper{}, nil
}

func getMockPromTestSDKProvider(f *fakeHTTPClientProvider) *sdkhttpclient.Provider {
	anotherFN := func(o sdkhttpclient.Options, next http.RoundTripper) http.RoundTripper {
		_, _ = f.New()
		return f.Roundtripper
	}
	fn := sdkhttpclient.MiddlewareFunc(anotherFN)
	mid := sdkhttpclient.NamedMiddlewareFunc("mock", fn)
	return sdkhttpclient.NewProvider(sdkhttpclient.ProviderOptions{Middlewares: []sdkhttpclient.Middleware{mid}})
}

func mockExtendTransportOptions(ctx context.Context, settings backend.DataSourceInstanceSettings, clientOpts *sdkhttpclient.Options, log log.Logger) error {
	return nil
}

func TestService(t *testing.T) {
	t.Run("Service", func(t *testing.T) {
		t.Run("CallResource", func(t *testing.T) {
			t.Run("creates correct request", func(t *testing.T) {
				f := &fakeHTTPClientProvider{}
				httpProvider := getMockPromTestSDKProvider(f)
				service := NewService(httpProvider, backend.NewLoggerWith("logger", "test"), mockExtendTransportOptions)

				req := mockRequest()
				sender := &fakeSender{}
				err := service.CallResource(context.Background(), req, sender)
				require.NoError(t, err)
				require.Equal(
					t,
					http.Header{
						"Accept-Encoding": {"gzip"},
						"Content-Type":    {"application/x-www-form-urlencoded"},
						"Idempotency-Key": []string(nil),
					},
					f.Roundtripper.Req.Header)
				require.Equal(t, http.MethodPost, f.Roundtripper.Req.Method)
				body, err := io.ReadAll(f.Roundtripper.Req.Body)
				require.NoError(t, err)
				require.Equal(t, []byte("match%5B%5D: ALERTS\nstart: 1655271408\nend: 1655293008"), body)
				require.Equal(t, "http://localhost:9090/api/v1/series", f.Roundtripper.Req.URL.String())
			})
		})
	})

	t.Run("no extendOptions function provided", func(t *testing.T) {
		f := &fakeHTTPClientProvider{}
		httpProvider := getMockPromTestSDKProvider(f)
		service := NewService(httpProvider, backend.NewLoggerWith("logger", "test"), nil)
		require.NotNil(t, service)
		require.NotNil(t, service.im)
	})

	t.Run("extendOptions function provided", func(t *testing.T) {
		f := &fakeHTTPClientProvider{}
		httpProvider := getMockPromTestSDKProvider(f)
		service := NewService(httpProvider, backend.NewLoggerWith("logger", "test"), func(ctx context.Context, settings backend.DataSourceInstanceSettings, clientOpts *sdkhttpclient.Options, log log.Logger) error {
			fmt.Println(ctx, settings, clientOpts)
			require.NotNil(t, ctx)
			require.NotNil(t, settings)
			require.Equal(t, "test-prom", settings.Name)
			return nil
		})

		req := mockRequest()
		sender := &fakeSender{}
		err := service.CallResource(context.Background(), req, sender)
		require.NoError(t, err)
	})

	t.Run("suggest resource", func(t *testing.T) {
		f := &fakeHTTPClientProvider{}
		httpProvider := getMockPromTestSDKProvider(f)
		l := backend.NewLoggerWith("logger", "test")
		service := NewService(httpProvider, l, mockExtendTransportOptions)

		req := mockSuggestResource()
		sender := &fakeSender{}
		err := service.CallResource(context.Background(), req, sender)
		require.NoError(t, err)
		require.Equal(t, `http://localhost:9090/api/v1/labels?end=2022-06-01T12%3A00%3A00Z&limit=10&match%5B%5D=go_cgo_go_to_c_calls_calls_total%7Bjob%3D~%22.%2B%22%7D&match%5B%5D=up%7Bjob%3D~%22.%2B%22%7D&start=2022-06-01T00%3A00%3A00Z`, f.Roundtripper.Req.URL.String())
	})

	t.Run("search resource uses streaming handler", func(t *testing.T) {
		f := &fakeHTTPClientProvider{}
		httpProvider := getMockPromTestSDKProvider(f)
		service := NewService(httpProvider, backend.NewLoggerWith("logger", "test"), mockExtendTransportOptions)

		req := mockRequest()
		req.Path = "api/v1/search/metric_names"
		req.URL = "/api/v1/search/metric_names?limit=100"
		req.Method = http.MethodGet
		req.Body = nil
		sender := &fakeSender{}

		err := service.CallResource(context.Background(), req, sender)

		require.NoError(t, err)
		require.Equal(t, "gzip", f.Roundtripper.Req.Header.Get("Accept-Encoding"))
		require.Equal(t, "http://localhost:9090/api/v1/search/metric_names?limit=100", f.Roundtripper.Req.URL.String())
		require.Len(t, sender.Responses, 1)
		require.Equal(t, "application/x-ndjson; charset=utf-8", http.Header(sender.Responses[0].Headers).Get("Content-Type"))
	})
}

func mockRequest() *backend.CallResourceRequest {
	return &backend.CallResourceRequest{
		PluginContext: backend.PluginContext{
			OrgID:               0,
			PluginID:            "prometheus",
			User:                nil,
			AppInstanceSettings: nil,
			DataSourceInstanceSettings: &backend.DataSourceInstanceSettings{
				ID:               0,
				UID:              "",
				Type:             "prometheus",
				Name:             "test-prom",
				URL:              "http://localhost:9090",
				User:             "",
				Database:         "",
				BasicAuthEnabled: true,
				BasicAuthUser:    "admin",
				Updated:          time.Time{},
				JSONData:         []byte("{}"),
			},
		},
		Path:   "/api/v1/series",
		Method: http.MethodPost,
		URL:    "/api/v1/series",
		Body:   []byte("match%5B%5D: ALERTS\nstart: 1655271408\nend: 1655293008"),
	}
}

func mockSuggestResource() *backend.CallResourceRequest {
	return &backend.CallResourceRequest{
		PluginContext: backend.PluginContext{
			OrgID:               0,
			PluginID:            "prometheus",
			User:                nil,
			AppInstanceSettings: nil,
			DataSourceInstanceSettings: &backend.DataSourceInstanceSettings{
				ID:               0,
				UID:              "",
				Type:             "prometheus",
				Name:             "test-prom",
				URL:              "http://localhost:9090",
				User:             "",
				Database:         "",
				BasicAuthEnabled: true,
				BasicAuthUser:    "admin",
				Updated:          time.Time{},
				JSONData:         []byte("{}"),
			},
		},
		Path:   "suggestions",
		URL:    "suggestions",
		Method: http.MethodPost,
		Body: []byte(`
			{
				"queries": ["up + 1", "go_cgo_go_to_c_calls_calls_total + 2"],
				"scopes": [{
					"key": "job",
					"value": ".+",
					"operator": "regex-match"
				}],
				"start": "2022-06-01T00:00:00Z",
				"end": "2022-06-01T12:00:00Z",
				"limit": 10
			}`),
	}
}

func TestService_QueryData_hideWarnings(t *testing.T) {
	const resBody = `{"status":"success","warnings":["a warning"],"data":{"resultType":"vector","result":[{"metric":{"__name__":"up"},"value":[1.1,"2"]}]}}`

	run := func(t *testing.T, jsonData string) *backend.QueryDataResponse {
		t.Helper()
		rt := heuristicsSuccessRoundTripper{
			res:    io.NopCloser(strings.NewReader(resBody)),
			status: http.StatusOK,
		}
		logger := backend.NewLoggerWith("logger", "test")
		s := &Service{
			im:     datasource.NewInstanceManager(newInstanceSettings(newHeuristicsSDKProvider(rt), logger, mockExtendClientOpts)),
			logger: logger,
		}

		pluginCtx := getPluginContext()
		pluginCtx.DataSourceInstanceSettings.JSONData = []byte(jsonData)

		now := time.Now()
		res, err := s.QueryData(context.Background(), &backend.QueryDataRequest{
			PluginContext: pluginCtx,
			Queries: []backend.DataQuery{{
				RefID:     "A",
				QueryType: "instant",
				TimeRange: backend.TimeRange{From: now.Add(-time.Hour), To: now},
				Interval:  15 * time.Second,
				JSON:      []byte(`{"expr":"up","instant":true,"refId":"A"}`),
			}},
		})
		require.NoError(t, err)
		require.Contains(t, res.Responses, "A")
		require.NoError(t, res.Responses["A"].Error)
		require.Len(t, res.Responses["A"].Frames, 1)
		return res
	}

	t.Run("warnings reach the frames when the option is off", func(t *testing.T) {
		res := run(t, `{"httpMethod":"POST"}`)
		notices := res.Responses["A"].Frames[0].Meta.Notices
		require.Len(t, notices, 1)
		require.Equal(t, "a warning", notices[0].Text)
	})

	t.Run("warnings are dropped when hideWarnings is set", func(t *testing.T) {
		res := run(t, `{"httpMethod":"POST","hideWarnings":true}`)
		require.Empty(t, res.Responses["A"].Frames[0].Meta.Notices)
	})
}
