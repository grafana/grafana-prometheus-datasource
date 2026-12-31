package client

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	sdkhttpclient "github.com/grafana/grafana-plugin-sdk-go/backend/httpclient"
	"github.com/stretchr/testify/require"

	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib/middleware"
	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib/models"
)

func TestCreateTransportOptions(t *testing.T) {
	t.Run("creates correct options object", func(t *testing.T) {
		settings := backend.DataSourceInstanceSettings{
			BasicAuthEnabled: false,
			BasicAuthUser:    "",
			JSONData:         []byte(`{"httpHeaderName1": "foo"}`),
			DecryptedSecureJSONData: map[string]string{
				"httpHeaderValue1": "bar",
			},
		}
		jsonData, err := models.ParsePromOptions(settings)
		require.NoError(t, err)
		opts, err := CreateTransportOptions(
			context.Background(),
			settings,
			jsonData.HTTPMethod,
			string(jsonData.CustomQueryParameters),
			float64(jsonData.MaxSamplesProcessedWarningThreshold),
			float64(jsonData.MaxSamplesProcessedErrorThreshold),
			bool(jsonData.QueryStatsEnabled),
			middleware.OAuth2ClientCredentialsConfig{},
			backend.NewLoggerWith("logger", "test"),
		)
		require.NoError(t, err)
		require.Equal(t, http.Header{"Foo": []string{"bar"}}, opts.Header)
		require.Equal(t, 1, len(opts.Middlewares))
	})

	t.Run("enables ForwardHTTPHeaders so Grafana headers (FromAlert, X-Rule-*, X-Dashboard-*, X-Panel-*, X-Grafana-*) are forwarded to the datasource", func(t *testing.T) {
		settings := backend.DataSourceInstanceSettings{}
		jsonData, err := models.ParsePromOptions(settings)
		require.NoError(t, err)
		opts, err := CreateTransportOptions(
			context.Background(),
			settings,
			jsonData.HTTPMethod,
			string(jsonData.CustomQueryParameters),
			float64(jsonData.MaxSamplesProcessedWarningThreshold),
			float64(jsonData.MaxSamplesProcessedErrorThreshold),
			bool(jsonData.QueryStatsEnabled),
			middleware.OAuth2ClientCredentialsConfig{},
			backend.NewLoggerWith("logger", "test"),
		)
		require.NoError(t, err)
		require.True(t, opts.ForwardHTTPHeaders)
	})

	t.Run("with OAuth2 enabled, the token request bypasses the datasource custom headers and the ForceHttpGet middleware, while the Prometheus request still gets the custom header plus the bearer token", func(t *testing.T) {
		const customHeaderName = "X-Custom-Header"

		var tokenReqMethod, tokenReqCustomHeader, tokenReqAuth string
		tokenServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			tokenReqMethod = r.Method
			tokenReqCustomHeader = r.Header.Get(customHeaderName)
			tokenReqAuth = r.Header.Get("Authorization")
			w.Header().Set("Content-Type", "application/json")
			_, err := w.Write([]byte(`{"access_token":"test-access-token","token_type":"Bearer","expires_in":3600}`))
			require.NoError(t, err)
		}))
		defer tokenServer.Close()

		var promReqMethod, promReqCustomHeader, promReqAuth string
		promServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			promReqMethod = r.Method
			promReqCustomHeader = r.Header.Get(customHeaderName)
			promReqAuth = r.Header.Get("Authorization")
			w.WriteHeader(http.StatusOK)
		}))
		defer promServer.Close()

		settings := backend.DataSourceInstanceSettings{
			URL:      promServer.URL,
			JSONData: []byte(`{"httpMethod":"GET","httpHeaderName1":"` + customHeaderName + `"}`),
			DecryptedSecureJSONData: map[string]string{
				"httpHeaderValue1": "secret-header-value",
			},
		}
		jsonData, err := models.ParsePromOptions(settings)
		require.NoError(t, err)

		opts, err := CreateTransportOptions(
			context.Background(),
			settings,
			jsonData.HTTPMethod,
			string(jsonData.CustomQueryParameters),
			float64(jsonData.MaxSamplesProcessedWarningThreshold),
			float64(jsonData.MaxSamplesProcessedErrorThreshold),
			bool(jsonData.QueryStatsEnabled),
			middleware.OAuth2ClientCredentialsConfig{
				Enabled:      true,
				ClientID:     "test-client-id",
				ClientSecret: "test-client-secret",
				TokenURL:     tokenServer.URL + "/oauth2/token",
			},
			backend.NewLoggerWith("logger", "test"),
		)
		require.NoError(t, err)

		httpClient, err := sdkhttpclient.NewProvider().New(*opts)
		require.NoError(t, err)

		// Send a GET (ForceHttpGet turns a POST into a 405 so the Prometheus client library
		// retries as GET; here we send the GET that reaches the transport after that retry).
		req, err := http.NewRequest(http.MethodGet, promServer.URL+"/api/v1/query", nil)
		require.NoError(t, err)
		res, err := httpClient.Do(req)
		require.NoError(t, err)
		require.NoError(t, res.Body.Close())
		require.Equal(t, http.StatusOK, res.StatusCode)

		// The token request uses only the base transport: no custom headers and no bearer token.
		// It is a successful POST, which proves the ForceHttpGet middleware (which would turn a
		// POST into a 405) is not in front of the token request.
		require.Equal(t, http.MethodPost, tokenReqMethod)
		require.Empty(t, tokenReqCustomHeader, "custom headers must not reach the token endpoint")
		require.NotContains(t, tokenReqAuth, "Bearer", "token request must not carry a bearer token")

		// The Prometheus request keeps the datasource custom header and carries the fetched
		// bearer token.
		require.Equal(t, http.MethodGet, promReqMethod)
		require.Equal(t, "secret-header-value", promReqCustomHeader)
		require.Equal(t, "Bearer test-access-token", promReqAuth)
	})
}
