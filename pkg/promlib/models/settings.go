package models

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

// PromOptions holds the typed datasource configuration stored in jsonData.
type PromOptions struct {
	// Strict: httpMethod is validated below, and timeInterval/queryTimeout were already
	// strict before #220. See lenient.go.
	HTTPMethod   string `json:"httpMethod"`
	TimeInterval string `json:"timeInterval"`
	QueryTimeout string `json:"queryTimeout"`
	// Following fields are parsed for schema completeness but not yet consumed directly
	// by the backend. They are currently read via opts.CustomOptions["grafanaData"]
	// managed by the Grafana plugin SDK. TODO: migrate in a follow-up PR.
	CustomQueryParameters               LenientString  `json:"customQueryParameters"`
	MaxSamplesProcessedWarningThreshold LenientFloat64 `json:"maxSamplesProcessedWarningThreshold"`
	MaxSamplesProcessedErrorThreshold   LenientFloat64 `json:"maxSamplesProcessedErrorThreshold"`
	QueryStatsEnabled                   LenientBool    `json:"queryStatsEnabled"`

	// Frontend only types
	PrometheusType                LenientString                      `json:"prometheusType"`
	PrometheusVersion             LenientString                      `json:"prometheusVersion"`
	DisableMetricsLookup          LenientBool                        `json:"disableMetricsLookup"`
	CacheLevel                    LenientString                      `json:"cacheLevel"`
	DefaultEditor                 LenientString                      `json:"defaultEditor"`
	IncrementalQuerying           LenientBool                        `json:"incrementalQuerying"`
	IncrementalQueryOverlapWindow LenientString                      `json:"incrementalQueryOverlapWindow"`
	DisableRecordingRules         LenientBool                        `json:"disableRecordingRules"`
	OauthPassThru                 LenientBool                        `json:"oauthPassThru"`
	SeriesEndpoint                LenientBool                        `json:"seriesEndpoint"`
	SeriesLimit                   *LenientFloat64                    `json:"seriesLimit"`
	ExemplarTraceIDDestinations   LenientExemplarTraceIDDestinations `json:"exemplarTraceIdDestinations"`
	ManageAlerts                  LenientBool                        `json:"manageAlerts"`
	AllowAsRecordingRulesTarget   LenientBool                        `json:"allowAsRecordingRulesTarget"`

	// Following fields are not directly used by prom datasource.
	// These fields are managed by the Grafana plugin SDK.
	TimeOut                LenientFloat64     `json:"timeout"`
	KeepCookies            LenientStringSlice `json:"keepCookies"`
	TLSAuth                LenientBool        `json:"tlsAuth"`
	ServerName             LenientString      `json:"serverName"`
	TLSAuthWithCACert      LenientBool        `json:"tlsAuthWithCACert"`
	TLSSkipVerify          LenientBool        `json:"tlsSkipVerify"`
	EnableSecureSocksProxy LenientBool        `json:"enableSecureSocksProxy"`

	// OAuth2 client-credentials grant. The client secret is not part of this struct;
	// it is read directly from DecryptedSecureJSONData["oauth2ClientSecret"], same as
	// how the basic-auth password bypasses this struct.
	OAuth2ClientCredentialsEnabled  LenientBool        `json:"oauth2ClientCredentialsEnabled"`
	OAuth2ClientCredentialsID       LenientString      `json:"oauth2ClientId"`
	OAuth2ClientCredentialsTokenURL LenientString      `json:"oauth2TokenUrl"`
	OAuth2ClientCredentialsScopes   LenientStringSlice `json:"oauth2Scopes"`
}

// ExemplarTraceIDDestination mirrors the frontend ExemplarTraceIdDestination type.
type ExemplarTraceIDDestination struct {
	Name            string `json:"name"`
	URL             string `json:"url,omitempty"`
	URLDisplayLabel string `json:"urlDisplayLabel,omitempty"`
	DatasourceUID   string `json:"datasourceUid,omitempty"`
}

// PromApplication mirrors the frontend PromApplication enum
type PromApplication string

const (
	PromApplicationPrometheus PromApplication = "Prometheus"
	PromApplicationCortex     PromApplication = "Cortex"
	PromApplicationMimir      PromApplication = "Mimir"
	PromApplicationThanos     PromApplication = "Thanos"
)

// PrometheusCacheLevel mirrors the frontend PrometheusCacheLevel enum
type PrometheusCacheLevel string

const (
	PrometheusCacheLevelLow    PrometheusCacheLevel = "Low"
	PrometheusCacheLevelMedium PrometheusCacheLevel = "Medium"
	PrometheusCacheLevelHigh   PrometheusCacheLevel = "High"
	PrometheusCacheLevelNone   PrometheusCacheLevel = "None"
)

// ParsePromOptions deserialises the datasource jsonData blob into a typed PromOptions
// struct and validates the fields that are actively used by the backend.
func ParsePromOptions(settings backend.DataSourceInstanceSettings) (*PromOptions, error) {
	var opts PromOptions
	data := settings.JSONData
	if len(data) == 0 {
		data = []byte("{}")
	}
	if err := json.Unmarshal(data, &opts); err != nil {
		return nil, fmt.Errorf("error unmarshalling JSONData: %w", err)
	}
	opts.clearDroppedPointers(data)
	opts.ApplyDefaults()
	if err := opts.Validate(); err != nil {
		return nil, err
	}
	return &opts, nil
}

// ApplyDefaults normalises fields and sets missing values to their defaults.
func (o *PromOptions) ApplyDefaults() {
	o.HTTPMethod = strings.ToUpper(strings.TrimSpace(o.HTTPMethod))
	if o.HTTPMethod == "" {
		o.HTTPMethod = http.MethodPost
	}
}

// Validate checks the fields of PromOptions that are consumed by the backend.
// Only fields that are actually read during query/resource/transport setup are validated.
func (o *PromOptions) Validate() error {
	// HTTPMethod: must be empty (defaults to POST), GET, or POST.
	if m := strings.ToUpper(o.HTTPMethod); m != "" && m != http.MethodGet && m != http.MethodPost {
		return fmt.Errorf("invalid httpMethod %q: must be GET or POST", o.HTTPMethod)
	}

	if o.OAuth2ClientCredentialsEnabled {
		if o.OAuth2ClientCredentialsID == "" {
			return fmt.Errorf("oauth2ClientId is required when OAuth2 client credentials is enabled")
		}
		tokenURL := string(o.OAuth2ClientCredentialsTokenURL)
		if tokenURL == "" {
			return fmt.Errorf("oauth2TokenUrl is required when OAuth2 client credentials is enabled")
		}
		parsed, err := url.ParseRequestURI(tokenURL)
		if err != nil {
			return fmt.Errorf("invalid oauth2TokenUrl %q: %w", tokenURL, err)
		}
		if parsed.Scheme != "http" && parsed.Scheme != "https" {
			return fmt.Errorf("invalid oauth2TokenUrl %q: scheme must be http or https", tokenURL)
		}
	}

	return nil
}
