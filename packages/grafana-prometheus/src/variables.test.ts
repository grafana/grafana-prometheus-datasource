import { lastValueFrom, of } from 'rxjs';

import { type DataSourceInstanceSettings } from '@grafana/data';
import { getBackendSrv, setBackendSrv, type TemplateSrv } from '@grafana/runtime';

import { PrometheusDatasource } from './datasource';
import { createDataRequest } from './test/mocks/datasource';
import { type PromOptions } from './types';
import { PrometheusVariableSupport } from './variables';

describe('Prometheus variable request headers', () => {
  const backendSrv = getBackendSrv();
  const fetch = jest.fn();

  beforeEach(() => {
    fetch.mockReset();
    setBackendSrv({ ...backendSrv, fetch });
  });

  afterEach(() => setBackendSrv(backendSrv));

  async function runVariableQuery(query: string, httpMethod: string, dashboardUID?: string) {
    const settings = {
      uid: 'prom-1',
      access: 'proxy',
      jsonData: { httpMethod },
    } as DataSourceInstanceSettings<PromOptions>;
    const templateSrv = { replace: (value: string) => value } as TemplateSrv;
    const datasource = new PrometheusDatasource(settings, templateSrv);
    const variables = new PrometheusVariableSupport(datasource, templateSrv);

    await lastValueFrom(variables.query({ ...createDataRequest([]), targets: [{ refId: 'A', query }], dashboardUID }));
    expect(fetch).toHaveBeenCalledTimes(1);
    return fetch.mock.calls[0][0];
  }

  it.each([
    { query: 'query_result(up)', method: 'GET', endpoint: 'query', result: { resultType: 'vector', result: [] } },
    { query: 'up{job="api"}', method: 'POST', endpoint: 'series', result: [] },
  ])('forwards the dashboard and datasource UIDs for $query', async ({ query, method, endpoint, result }) => {
    fetch.mockReturnValueOnce(of({ data: { data: result } }));

    const request = await runVariableQuery(query, method, 'dashboard-1');

    expect(request).toMatchObject({
      method,
      url: `/api/datasources/uid/prom-1/resources/api/v1/${endpoint}`,
      headers: { 'X-Dashboard-Uid': 'dashboard-1', 'X-Datasource-Uid': 'prom-1' },
    });
  });

  it('keeps the datasource UID without adding a dashboard header when the UID is missing', async () => {
    fetch.mockReturnValueOnce(of({ data: { data: [] } }));

    const request = await runVariableQuery('up', 'GET');

    expect(request.headers['X-Datasource-Uid']).toBe('prom-1');
    expect(request.headers).not.toHaveProperty('X-Dashboard-Uid');
  });
});
