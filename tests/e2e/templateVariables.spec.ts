import { DashboardPage, expect, type PluginTestCtx, test, type VariableEditPage } from '@grafana/plugin-e2e';
import { type APIRequestContext, type Page, type Request, type Response, type TestInfo } from '@playwright/test';

import { isCloudRun, resolveDataSource, type ResolvedDataSource } from './env';

// The provisioned data source that points straight at Prometheus, without the gzip proxy.
const LOCAL_DATA_SOURCE = 'prometheus-direct';

// The first queries after a cold PDC dial on Cloud can fail, so the backend-bound checks retry with backoff.
const RETRY = { intervals: [1_000, 2_000, 4_000, 8_000], timeout: isCloudRun ? 60_000 : 20_000 };

/**
 * A variable query that needs no scraped data: two labelled constants. `sort` orders them by value, so
 * the preview order doesn't depend on the backend. The "Query result" type turns each series into
 * `{<labels>} <value> <timestamp in ms>`.
 */
const VARIABLE_QUERY =
  'sort(label_replace(vector(1), "e4", "alpha", "", "") or label_replace(vector(2), "e4", "beta", "", ""))';
const VARIABLE_PREVIEWS = [/^\{e4="alpha"\} 1 \d+$/, /^\{e4="beta"\} 2 \d+$/];

// Fixed values for the interpolation cases, so that the expected query text doesn't depend on the backend.
const CUSTOM_VALUES = 'alpha,beta,gamma';

type QueryDataBody = {
  results?: Record<
    string,
    { error?: string; frames?: Array<{ schema?: { meta?: { executedQueryString?: string } } }> }
  >;
};

type SentQuery = { refId: string; expr?: string; datasource?: { uid?: string } };

// Dashboards that the current test created. afterEach deletes them, because the Cloud instance is shared.
let createdDashboardUids: string[] = [];

/** Saves a dashboard through the API, with a unique uid and title, and registers it for cleanup. */
async function createDashboard(
  request: APIRequestContext,
  testInfo: TestInfo,
  dashboard: Record<string, unknown>
): Promise<string> {
  const uid = `e4-prom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const response = await request.post('/api/dashboards/db', {
    data: {
      dashboard: { ...dashboard, uid, title: `E4 ${testInfo.title} ${uid}`, schemaVersion: 41 },
      overwrite: false,
    },
  });
  expect(response.ok(), `Creating dashboard ${uid} failed: HTTP ${response.status()} ${await response.text()}`).toBe(
    true
  );
  createdDashboardUids.push(uid);
  return uid;
}

/** Matches the save request on both the legacy route and the dashboard API route that Grafana 12+ uses. */
function isDashboardSave(uid: string): (response: Response) => boolean {
  const appPlatformRoute = new RegExp(`/apis/dashboard\\.grafana\\.app/[^/]+/namespaces/[^/]+/dashboards/${uid}$`);
  return (response) => {
    const method = response.request().method();
    if (method !== 'POST' && method !== 'PUT') {
      return false;
    }
    const { pathname } = new URL(response.url());
    return pathname.endsWith('/api/dashboards/db') || appPlatformRoute.test(pathname);
  };
}

/** Returns the query for refId A on the data source from the body of a query request. */
function sentQuery(request: Request, dataSourceUid: string): SentQuery | undefined {
  let body: { queries?: SentQuery[] } | null = null;
  try {
    body = request.postDataJSON();
  } catch {
    return undefined;
  }
  return body?.queries?.find((query) => query.refId === 'A' && query.datasource?.uid === dataSourceUid);
}

/** Selects a query type in the plugin's variable query editor. */
async function selectQueryType(page: Page, label: string): Promise<void> {
  await page.getByRole('combobox', { name: 'Query type', exact: true }).click();
  await page.getByRole('option', { name: label, exact: true }).click();
}

/**
 * Enters a "Query result" query. The editor reports the query to Grafana on blur, not on each
 * keystroke, so the field is blurred after the input.
 */
async function enterQueryResultQuery(
  variableEditPage: VariableEditPage,
  page: Page,
  selectors: PluginTestCtx['selectors'],
  query: string
): Promise<void> {
  const { variableQueryEditor } = selectors.components.DataSource.Prometheus;
  await expect(variableEditPage.getByGrafanaSelector(variableQueryEditor.queryType)).toBeVisible();
  await selectQueryType(page, 'Query result');

  const queryField = variableEditPage.getByGrafanaSelector(variableQueryEditor.varQueryResult);
  await queryField.fill(query);
  await queryField.blur();
}

/**
 * Opens a saved dashboard whose only panel queries `rawExpr`, with `selection` chosen for the variable
 * through the URL, and asserts on the expression that the plugin sends for the panel. The plugin
 * interpolates in the frontend, so the request body holds the interpolated text. The backend echoes
 * the expression it ran in the frame's executedQueryString, which the test also asserts.
 *
 * The panel queries when the page loads, so the response wait is registered before the navigation. A
 * retry refreshes the dashboard instead.
 */
async function expectInterpolatedQuery(
  ctx: PluginTestCtx,
  dataSource: ResolvedDataSource,
  variable: Record<string, unknown> & { name: string },
  selection: string[],
  rawExpr: string,
  expectedExpr: string
): Promise<void> {
  const datasource = { type: 'prometheus', uid: dataSource.uid };
  const uid = await createDashboard(ctx.page.request, ctx.testInfo, {
    templating: { list: [variable] },
    panels: [
      {
        id: 1,
        type: 'timeseries',
        title: 'E4 interpolation',
        gridPos: { x: 0, y: 0, w: 24, h: 8 },
        datasource,
        targets: [{ refId: 'A', datasource, expr: rawExpr, range: true, instant: false }],
      },
    ],
  });
  const queryParams = new URLSearchParams(selection.map((value) => [`var-${variable.name}`, value]));
  const dashboardPage = new DashboardPage(ctx, { uid, queryParams });

  let firstAttempt = true;
  await expect(async () => {
    const responsePromise = dashboardPage.waitForQueryDataResponseWithBody<QueryDataBody>((response) =>
      Boolean(sentQuery(response.request(), dataSource.uid))
    );
    if (firstAttempt) {
      firstAttempt = false;
      await dashboardPage.goto();
    } else {
      await dashboardPage.refreshDashboard();
    }
    const { response, body } = await responsePromise;

    expect(sentQuery(response.request(), dataSource.uid)?.expr).toBe(expectedExpr);

    const result = body?.results?.A;
    expect(response.ok(), `the query failed${result?.error ? `: ${result.error}` : ''}`).toBe(true);
    expect(result?.frames?.[0]?.schema?.meta?.executedQueryString).toContain(`Expr: ${expectedExpr}\n`);
  }).toPass(RETRY);
}

test.describe('Template variables', () => {
  test.afterEach(async ({ page }) => {
    const uids = createdDashboardUids;
    createdDashboardUids = [];
    for (const uid of uids) {
      const response = await page.request.delete(`/api/dashboards/uid/${uid}`);
      expect(
        response.ok() || response.status() === 404,
        `Deleting dashboard ${uid} failed: HTTP ${response.status()}`
      ).toBe(true);
    }
  });

  test(
    'renders the variable query editor and previews the query result',
    { tag: '@E4.render' },
    async ({ variableEditPage, page, selectors }) => {
      const dataSource = await resolveDataSource(page.request, LOCAL_DATA_SOURCE);
      await variableEditPage.setVariableType('Query');
      await variableEditPage.datasource.set(dataSource.name);

      await enterQueryResultQuery(variableEditPage, page, selectors, VARIABLE_QUERY);

      // The preview comes from the plugin backend (/api/v1/query through the resource route).
      await expect(async () => {
        await variableEditPage.runQuery();
        await expect(variableEditPage).toDisplayPreviews(VARIABLE_PREVIEWS);
      }).toPass(RETRY);
    }
  );

  test(
    'keeps the variable query after save and reload',
    { tag: '@E4.persist' },
    async ({ gotoVariableEditPage, page, selectors }, testInfo) => {
      const dataSource = await resolveDataSource(page.request, LOCAL_DATA_SOURCE);
      // A saved dashboard with an empty query variable on the data source. VariablePage.clickAddNew()
      // looks for the "New variable" button, which a saved dashboard without variables doesn't show.
      const uid = await createDashboard(page.request, testInfo, {
        templating: {
          list: [
            { type: 'query', name: 'e4persist', datasource: { type: 'prometheus', uid: dataSource.uid }, refresh: 1 },
          ],
        },
      });
      const variableEditPage = await gotoVariableEditPage({ dashboard: { uid }, id: '0' });

      await enterQueryResultQuery(variableEditPage, page, selectors, VARIABLE_QUERY);

      const saveResponse = page.waitForResponse(isDashboardSave(uid));
      await variableEditPage.getByGrafanaSelector(selectors.components.NavToolbar.editDashboard.saveButton).click();
      await variableEditPage.getByGrafanaSelector(selectors.components.Drawer.DashboardSaveDrawer.saveButton).click();
      const saved = await saveResponse;
      expect(saved.ok(), `Saving dashboard ${uid} failed: HTTP ${saved.status()}`).toBe(true);

      await page.reload();

      const { variableQueryEditor } = selectors.components.DataSource.Prometheus;
      await expect(variableEditPage.getByGrafanaSelector(variableQueryEditor.queryType)).toHaveText('Query result');
      await expect(variableEditPage.getByGrafanaSelector(variableQueryEditor.varQueryResult)).toHaveValue(
        VARIABLE_QUERY
      );
    }
  );

  test.describe('interpolation', () => {
    test(
      'interpolates a single-value variable into the panel query',
      { tag: '@E4.single-value' },
      async ({ page, selectors, grafanaVersion, request }, testInfo) => {
        const dataSource = await resolveDataSource(page.request, LOCAL_DATA_SOURCE);
        await expectInterpolatedQuery(
          { page, selectors, grafanaVersion, request, testInfo },
          dataSource,
          {
            type: 'custom',
            name: 'job',
            query: CUSTOM_VALUES,
            multi: false,
            includeAll: false,
            current: { text: 'alpha', value: 'alpha' },
          },
          ['beta'],
          'up{job="$job"}',
          'up{job="beta"}'
        );
      }
    );

    test(
      'interpolates a multi-value variable into a regex matcher',
      { tag: '@E4.multi-value' },
      async ({ page, selectors, grafanaVersion, request }, testInfo) => {
        const dataSource = await resolveDataSource(page.request, LOCAL_DATA_SOURCE);
        // PromQL has no IN operator. A multi-value variable in a regex matcher becomes an alternation.
        await expectInterpolatedQuery(
          { page, selectors, grafanaVersion, request, testInfo },
          dataSource,
          {
            type: 'custom',
            name: 'jobs',
            query: CUSTOM_VALUES,
            multi: true,
            includeAll: false,
            current: { text: ['alpha'], value: ['alpha'] },
          },
          ['alpha', 'gamma'],
          'up{job=~"$jobs"}',
          'up{job=~"(alpha|gamma)"}'
        );
      }
    );
  });
});
