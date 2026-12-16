package datasource

import (
	"context"
	"os"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	sdkdatasource "github.com/grafana/grafana-plugin-sdk-go/backend/datasource"
	sdkhttpclient "github.com/grafana/grafana-plugin-sdk-go/backend/httpclient"
	"github.com/grafana/grafana-plugin-sdk-go/backend/instancemgmt"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/grafana/grafana-plugin-sdk-go/config"

	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib"
	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib/instrumentation"
	"github.com/grafana/grafana-prometheus-datasource/pkg/promlib/querydata"
)

// replySizeGuardEnv turns the reply size guard off when set to false or 0. Grafana passes [plugin.<id>] reply_size_guard as this variable.
const replySizeGuardEnv = "GF_PLUGIN_REPLY_SIZE_GUARD"

// NewInstanceFactory returns the function that datasource.Manage calls to create the instance of each data source.
func NewInstanceFactory() sdkdatasource.InstanceFactoryFunc {
	plog := backend.NewLoggerWith("logger", "tsdb.prometheus")
	newService := promlib.NewServiceFactory(sdkhttpclient.NewProvider(), plog, nil)
	var maxReplySize int64
	if v := os.Getenv(replySizeGuardEnv); v != "false" && v != "0" {
		maxReplySize = querydata.MaxReplySize
	}
	return func(ctx context.Context, settings backend.DataSourceInstanceSettings) (instancemgmt.Instance, error) {
		return &Datasource{Service: newService(ctx, settings), log: plog, maxReplySize: maxReplySize}, nil
	}
}

type Datasource struct {
	Service      *promlib.Service
	log          log.Logger
	maxReplySize int64
}

var _ backend.QueryChunkedDataHandler = (*Datasource)(nil)

func (d *Datasource) Dispose() {
	d.Service.Dispose()
}

func (d *Datasource) QueryData(ctx context.Context, req *backend.QueryDataRequest) (*backend.QueryDataResponse, error) {
	ctx = d.contextualMiddlewares(ctx)
	resp, err := d.Service.QueryData(ctx, req)
	if err != nil || d.maxReplySize == 0 {
		return resp, err
	}
	if size, rejected := querydata.RejectOversizedReply(resp, d.maxReplySize); rejected {
		instrumentation.UpdateReplySizeGuardMetrics()
		d.log.FromContext(ctx).Warn("Rejected a query reply over the message size limit", "bytesAtLeast", size, "limit", d.maxReplySize, "queries", len(req.Queries))
	}
	return resp, nil
}

func (d *Datasource) QueryChunkedData(ctx context.Context, req *backend.QueryChunkedDataRequest, w backend.ChunkedDataWriter) error {
	ctx = d.contextualMiddlewares(ctx)
	return d.Service.QueryChunkedData(ctx, req, w)
}

func (d *Datasource) CallResource(ctx context.Context, req *backend.CallResourceRequest, sender backend.CallResourceResponseSender) error {
	ctx = d.contextualMiddlewares(ctx)
	return d.Service.CallResource(ctx, req, sender)
}

func (d *Datasource) GetBuildInfo(ctx context.Context, req promlib.BuildInfoRequest) (*promlib.BuildInfoResponse, error) {
	ctx = d.contextualMiddlewares(ctx)
	return d.Service.GetBuildInfo(ctx, req)
}

func (d *Datasource) GetHeuristics(ctx context.Context, req promlib.HeuristicsRequest) (*promlib.Heuristics, error) {
	ctx = d.contextualMiddlewares(ctx)
	return d.Service.GetHeuristics(ctx, req)
}

func (d *Datasource) CheckHealth(ctx context.Context, req *backend.CheckHealthRequest) (*backend.CheckHealthResult,
	error) {
	ctx = d.contextualMiddlewares(ctx)
	return d.Service.CheckHealth(ctx, req)
}

func (d *Datasource) contextualMiddlewares(ctx context.Context) context.Context {
	cfg := config.GrafanaConfigFromContext(ctx)

	middlewares := []sdkhttpclient.Middleware{
		sdkhttpclient.ResponseLimitMiddleware(cfg.ResponseLimit()),
	}

	return sdkhttpclient.WithContextualMiddleware(ctx, middlewares...)
}
