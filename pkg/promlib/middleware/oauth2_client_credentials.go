package middleware

import (
	"context"
	"errors"
	"net/http"
	"time"

	sdkhttpclient "github.com/grafana/grafana-plugin-sdk-go/backend/httpclient"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"golang.org/x/oauth2"
	"golang.org/x/oauth2/clientcredentials"
)

const oauth2ClientCredentialsMiddlewareName = "prom-oauth2-client-credentials"

// errNoRedirect stops the token HTTP client from following redirects. After a failed
// header-style attempt the client credentials would otherwise be re-sent in the form
// body to the redirect target, which can leak the secret to an unexpected host.
var errNoRedirect = errors.New("oauth2 client credentials: refusing to follow redirect on token request")

// OAuth2ClientCredentialsConfig holds the OAuth2 client-credentials grant settings read
// from the datasource configuration. ClientSecret comes from
// DecryptedSecureJSONData["oauth2ClientSecret"], the rest from jsonData.
type OAuth2ClientCredentialsConfig struct {
	Enabled      bool
	ClientID     string
	ClientSecret string
	TokenURL     string
	Scopes       []string
}

// OAuth2ClientCredentials returns a middleware that, when enabled in the datasource
// configuration, fetches and caches an OAuth2 access token via the client-credentials
// grant and attaches it as an Authorization: Bearer header to outgoing Prometheus
// requests.
//
// This middleware must be installed as the LAST (innermost) middleware in the chain so
// that "next" is the base transport (TLS and secure socks proxy only). The token request
// is sent through "next", so installing it last keeps the datasource's custom headers,
// basic-auth credentials and forced GET method off the token endpoint while still honoring
// the datasource's TLS/proxy configuration. See client.CreateTransportOptions, which wires
// it via Options.ConfigureMiddleware.
//
// Token caching, expiry-based refresh and single-flight (so concurrent queries share one
// in-flight token request) are provided by x/oauth2's reuse token source. Each token
// request is bounded by the datasource timeout and uses a fixed AuthStyle so the library
// does not probe both credential-passing styles.
func OAuth2ClientCredentials(_ log.Logger, oauth2Cfg OAuth2ClientCredentialsConfig) sdkhttpclient.Middleware {
	return sdkhttpclient.NamedMiddlewareFunc(oauth2ClientCredentialsMiddlewareName, func(opts sdkhttpclient.Options, next http.RoundTripper) http.RoundTripper {
		if !oauth2Cfg.Enabled {
			return next
		}

		cfg := &clientcredentials.Config{
			ClientID:     oauth2Cfg.ClientID,
			ClientSecret: oauth2Cfg.ClientSecret,
			TokenURL:     oauth2Cfg.TokenURL,
			Scopes:       oauth2Cfg.Scopes,
			// Pass the client credentials in the Authorization header. Without an explicit
			// style x/oauth2 probes the header style first and, on failure, retries with the
			// params style, which doubles the wait when the token endpoint is slow.
			AuthStyle: oauth2.AuthStyleInHeader,
		}

		// The token request shares the datasource's base transport (TLS + secure socks proxy)
		// but not its middlewares, and is bounded by the datasource timeout so that one slow
		// token endpoint cannot hold a query past its deadline in a multi-tenant process.
		var timeout time.Duration
		if opts.Timeouts != nil {
			timeout = opts.Timeouts.Timeout
		}
		tokenClient := &http.Client{
			Transport: next,
			Timeout:   timeout,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
				return errNoRedirect
			},
		}
		ctx := context.WithValue(context.Background(), oauth2.HTTPClient, tokenClient)

		return &oauth2.Transport{
			Base:   next,
			Source: cfg.TokenSource(ctx),
		}
	})
}
