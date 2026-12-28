package client

import (
	"context"
	"fmt"
	"net/http"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	sdkhttpclient "github.com/grafana/grafana-plugin-sdk-go/backend/httpclient"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"

	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib/middleware"
)

// CreateTransportOptions creates options for the http client.
func CreateTransportOptions(
	ctx context.Context,
	settings backend.DataSourceInstanceSettings,
	httpMethod string,
	customQueryParameters string,
	maxSamplesProcessedWarningThreshold float64,
	maxSamplesProcessedErrorThreshold float64,
	queryStatsEnabled bool,
	oauth2Cfg middleware.OAuth2ClientCredentialsConfig,
	logger log.Logger,
) (*sdkhttpclient.Options, error) {
	opts, err := settings.HTTPClientOptions(ctx)
	if err != nil {
		return nil, fmt.Errorf("error getting HTTP options: %w", err)
	}

	middlewares := []sdkhttpclient.Middleware{
		middleware.CustomQueryParameters(logger, customQueryParameters, maxSamplesProcessedWarningThreshold, maxSamplesProcessedErrorThreshold, queryStatsEnabled),
	}
	if httpMethod == http.MethodGet {
		middlewares = append(middlewares, middleware.ForceHttpGet(logger))
	}
	opts.Middlewares = middlewares

	if oauth2Cfg.Enabled {
		// Install the OAuth2 client-credentials middleware as the LAST (innermost) middleware,
		// after the SDK's default middlewares that the provider appends (CustomHeaders, BasicAuth,
		// etc.). Appending it to opts.Middlewares here would place it before those defaults, so the
		// token request would pass through CustomHeadersMiddleware and carry the datasource's custom
		// headers (secure values included) and basic-auth credentials to the token endpoint. As the
		// innermost middleware its "next" is the base transport, so the token request uses only TLS
		// and the secure socks proxy. ConfigureMiddleware runs once the full chain (defaults included)
		// has been assembled; see httpclient.ConfigureBasicAuthAfterContextualMiddleware for the same
		// pattern.
		oauth2Middleware := middleware.OAuth2ClientCredentials(logger, oauth2Cfg)
		previousConfigure := opts.ConfigureMiddleware
		opts.ConfigureMiddleware = func(o sdkhttpclient.Options, existing []sdkhttpclient.Middleware) []sdkhttpclient.Middleware {
			if previousConfigure != nil {
				existing = previousConfigure(o, existing)
			}
			return append(existing, oauth2Middleware)
		}
	}

	// Forward Grafana-provided HTTP headers (e.g. FromAlert, X-Rule-*, X-Dashboard-*,
	// X-Panel-*, X-Grafana-Org-Id, X-Grafana-User) to the outgoing datasource request.
	// When running as an external plugin, Grafana's in-process header-forwarding
	// middleware does not cross the gRPC boundary, so the SDK's header middleware must
	// do the forwarding here.
	opts.ForwardHTTPHeaders = true

	return &opts, nil
}
