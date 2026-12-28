package middleware

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/httpclient"
	"github.com/stretchr/testify/require"
)

func TestOAuth2ClientCredentialsMiddleware(t *testing.T) {
	logger := backend.NewLoggerWith("logger", "test")

	t.Run("Name should be correct", func(t *testing.T) {
		mw := OAuth2ClientCredentials(logger, OAuth2ClientCredentialsConfig{Enabled: true, ClientSecret: "secret"})
		middlewareName, ok := mw.(httpclient.MiddlewareName)
		require.True(t, ok)
		require.Equal(t, oauth2ClientCredentialsMiddlewareName, middlewareName.MiddlewareName())
	})

	t.Run("With a zero config should not apply middleware", func(t *testing.T) {
		finalRoundTripper := httpclient.RoundTripperFunc(func(req *http.Request) (*http.Response, error) {
			require.Empty(t, req.Header.Get("Authorization"))
			return &http.Response{StatusCode: http.StatusOK, Body: http.NoBody}, nil
		})
		mw := OAuth2ClientCredentials(logger, OAuth2ClientCredentialsConfig{})
		rt := mw.CreateMiddleware(httpclient.Options{}, finalRoundTripper)
		require.NotNil(t, rt)

		req, err := http.NewRequest(http.MethodGet, "http://example.com", nil)
		require.NoError(t, err)
		res, err := rt.RoundTrip(req)
		require.NoError(t, err)
		require.NotNil(t, res)
	})

	t.Run("With Enabled=false should not apply middleware", func(t *testing.T) {
		finalRoundTripper := httpclient.RoundTripperFunc(func(req *http.Request) (*http.Response, error) {
			require.Empty(t, req.Header.Get("Authorization"))
			return &http.Response{StatusCode: http.StatusOK, Body: http.NoBody}, nil
		})
		mw := OAuth2ClientCredentials(logger, OAuth2ClientCredentialsConfig{Enabled: false, ClientSecret: "secret"})
		rt := mw.CreateMiddleware(httpclient.Options{}, finalRoundTripper)
		require.NotNil(t, rt)

		req, err := http.NewRequest(http.MethodGet, "http://example.com", nil)
		require.NoError(t, err)
		res, err := rt.RoundTrip(req)
		require.NoError(t, err)
		require.NotNil(t, res)
	})

	t.Run("When enabled fetches a token and attaches it as a Bearer Authorization header", func(t *testing.T) {
		tokenServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			require.Equal(t, "/oauth2/token", r.URL.Path)
			w.Header().Set("Content-Type", "application/json")
			_, err := w.Write([]byte(`{"access_token":"test-access-token","token_type":"Bearer","expires_in":3600}`))
			require.NoError(t, err)
		}))
		defer tokenServer.Close()

		var gotAuthHeader string
		finalRoundTripper := httpclient.RoundTripperFunc(func(req *http.Request) (*http.Response, error) {
			if req.URL.Path == "/oauth2/token" {
				return http.DefaultTransport.RoundTrip(req)
			}
			gotAuthHeader = req.Header.Get("Authorization")
			return &http.Response{StatusCode: http.StatusOK, Body: http.NoBody}, nil
		})

		mw := OAuth2ClientCredentials(logger, OAuth2ClientCredentialsConfig{
			Enabled:      true,
			ClientID:     "test-client-id",
			ClientSecret: "test-client-secret",
			TokenURL:     tokenServer.URL + "/oauth2/token",
			Scopes:       []string{"read", "write"},
		})
		rt := mw.CreateMiddleware(httpclient.Options{}, finalRoundTripper)
		require.NotNil(t, rt)

		req, err := http.NewRequest(http.MethodGet, "http://prometheus.example.com/api/v1/query", nil)
		require.NoError(t, err)
		res, err := rt.RoundTrip(req)
		require.NoError(t, err)
		require.NotNil(t, res)
		require.Equal(t, "Bearer test-access-token", gotAuthHeader)
	})

	t.Run("Sends the client credentials in the Authorization header (AuthStyleInHeader)", func(t *testing.T) {
		var gotTokenAuthHeader string
		var gotTokenMethod string
		tokenServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotTokenAuthHeader = r.Header.Get("Authorization")
			gotTokenMethod = r.Method
			w.Header().Set("Content-Type", "application/json")
			_, err := w.Write([]byte(`{"access_token":"test-access-token","token_type":"Bearer","expires_in":3600}`))
			require.NoError(t, err)
		}))
		defer tokenServer.Close()

		finalRoundTripper := httpclient.RoundTripperFunc(func(req *http.Request) (*http.Response, error) {
			if req.URL.Path == "/oauth2/token" {
				return http.DefaultTransport.RoundTrip(req)
			}
			return &http.Response{StatusCode: http.StatusOK, Body: http.NoBody}, nil
		})

		mw := OAuth2ClientCredentials(logger, OAuth2ClientCredentialsConfig{
			Enabled:      true,
			ClientID:     "test-client-id",
			ClientSecret: "test-client-secret",
			TokenURL:     tokenServer.URL + "/oauth2/token",
		})
		rt := mw.CreateMiddleware(httpclient.Options{}, finalRoundTripper)

		req, err := http.NewRequest(http.MethodGet, "http://prometheus.example.com/api/v1/query", nil)
		require.NoError(t, err)
		_, err = rt.RoundTrip(req)
		require.NoError(t, err)

		// The token request uses HTTP Basic auth with the client credentials, and is a POST.
		require.Equal(t, http.MethodPost, gotTokenMethod)
		require.True(t, strings.HasPrefix(gotTokenAuthHeader, "Basic "), "token request should carry a Basic Authorization header, got %q", gotTokenAuthHeader)
		user, pass, ok := (&http.Request{Header: http.Header{"Authorization": []string{gotTokenAuthHeader}}}).BasicAuth()
		require.True(t, ok)
		require.Equal(t, "test-client-id", user)
		require.Equal(t, "test-client-secret", pass)
	})
}
