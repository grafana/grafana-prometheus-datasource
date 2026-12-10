import { type E2ESelectorGroups, expect, type PanelEditPage, test } from '@grafana/plugin-e2e';
import { type APIRequestContext, type Locator, type Page, type Response } from '@playwright/test';

import { isCloudRun, resolveDataSource, type ResolvedDataSource } from './env';

// E6, query state persistence: the query text in the panel editor survives save and reload, a panel editor tab
// switch, opening and closing Query Inspector, and a round-trip between code and builder mode.

// Grafana 13 migrated query editor row selectors from aria-label to data-testid
// (https://github.com/grafana/grafana/pull/121784). This helper matches both so tests work across versions
// until @grafana/plugin-e2e ships a fix and this repo upgrades.
function getQueryEditorRow(page: Page, refId: string): Locator {
  return page.locator('[data-testid="data-testid Query editor row"], [aria-label="Query editor row"]').filter({
    has: page.locator(
      `[data-testid="data-testid Query editor row title ${refId}"], [aria-label="Query editor row title ${refId}"]`
    ),
  });
}

/** Dashboards that the current test created. `afterEach` deletes them, so the shared Cloud instance stays clean. */
const createdDashboardUids: string[] = [];

test.afterEach(async ({ page }) => {
  for (const uid of createdDashboardUids.splice(0)) {
    await page.request.delete(`/api/dashboards/uid/${uid}`);
  }
});

/**
 * Creates a dashboard with one Prometheus panel whose query is empty, and a custom variable `topk` for the
 * template variable round-trip. The uid is unique per test, so parallel workers and the shared Cloud instance
 * never collide. A dashboard uid holds at most 40 characters.
 */
async function createDashboard(api: APIRequestContext, dataSource: ResolvedDataSource): Promise<string> {
  const uid = `e6-persistence-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const datasource = { type: 'prometheus', uid: dataSource.uid };
  const response = await api.post('/api/dashboards/db', {
    data: {
      dashboard: {
        uid,
        title: `E6 query persistence ${uid}`,
        schemaVersion: 39,
        time: { from: 'now-15m', to: 'now' },
        templating: {
          list: [
            {
              type: 'custom',
              name: 'topk',
              label: 'topk',
              query: '3,5',
              current: { text: '3', value: '3' },
              options: [
                { text: '3', value: '3', selected: true },
                { text: '5', value: '5', selected: false },
              ],
            },
          ],
        },
        panels: [
          {
            id: 1,
            type: 'timeseries',
            title: 'Query persistence',
            gridPos: { x: 0, y: 0, w: 24, h: 8 },
            datasource,
            targets: [{ refId: 'A', datasource, expr: '', editorMode: 'code', range: true }],
          },
        ],
      },
      overwrite: false,
    },
  });
  expect(response.status(), await response.text()).toBe(200);
  createdDashboardUids.push(uid);
  return uid;
}

/** The Monaco code editor. Monaco adds a second `.monaco-editor` element for its rename widget, so match the `code` role. */
function codeEditor(panelEditPage: PanelEditPage, queryRow: Locator, selectors: E2ESelectorGroups): Locator {
  return panelEditPage
    .getByGrafanaSelector(selectors.components.DataSource.Prometheus.queryEditor.code.queryField, { root: queryRow })
    .getByRole('code');
}

/**
 * Monaco exposes the content as the value of its accessibility textarea. Its inner text is always empty, and
 * the queries here are one line, so the value holds the whole query.
 */
async function expectEditorValue(editor: Locator, expr: string): Promise<void> {
  await expect(editor.locator('textarea')).toHaveValue(expr);
}

/**
 * Opens the panel in the editor and selects Code mode. Every test starts from the empty query of
 * `createDashboard`, so the "Kick start your query" button is visible: `commitQuery` waits for it to go.
 */
async function openCodeEditor(
  gotoPanelEditPage: (args: { dashboard: { uid: string }; id: string }) => Promise<PanelEditPage>,
  page: Page,
  uid: string,
  selectors: E2ESelectorGroups
): Promise<{ panelEditPage: PanelEditPage; queryRow: Locator; editor: Locator }> {
  const panelEditPage = await gotoPanelEditPage({ dashboard: { uid }, id: '1' });
  const queryRow = getQueryEditorRow(page, 'A');
  await selectMode(queryRow, 'Code');
  await expect(
    panelEditPage.getByGrafanaSelector(selectors.components.QueryBuilder.queryPatterns, { root: queryRow })
  ).toBeVisible();
  return { panelEditPage, queryRow, editor: codeEditor(panelEditPage, queryRow, selectors) };
}

/**
 * Types a one-line query into Monaco and checks the result. Typing can trigger auto-closing brackets, and
 * keyboard input into Monaco sometimes doesn't land on the first try in headless Chromium, so the value is
 * checked and the typing retried. Select-all makes a retry replace the earlier attempt.
 */
async function typeQuery(page: Page, editor: Locator, expr: string): Promise<void> {
  await expect(async () => {
    await editor.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(expr);
    await expect(editor.locator('textarea')).toHaveValue(expr, { timeout: 2_000 });
  }).toPass({ intervals: [500, 1_000, 2_000], timeout: isCloudRun ? 60_000 : 20_000 });
}

/**
 * Moves focus out of the code editor and waits until the panel holds the typed query.
 *
 * The code editor reports its text only when it loses focus, and Monaco fires that blur from a timer. A
 * click whose mousedown and mouseup land within the same frame, such as Playwright's default click or a
 * touch tap, reaches the next control before the text is committed, and the query is lost. The test at
 * the end of this file reproduces that bug. So these tests commit the query first, as the editor's blur
 * does for a click at human speed, and then run the step under test with a plain click. The "Kick start
 * your query" button renders only while the query is empty, so its disappearance shows the commit landed.
 */
async function commitQuery(
  panelEditPage: PanelEditPage,
  queryRow: Locator,
  editor: Locator,
  selectors: E2ESelectorGroups
): Promise<void> {
  await editor.locator('textarea').blur();
  await expect(
    panelEditPage.getByGrafanaSelector(selectors.components.QueryBuilder.queryPatterns, { root: queryRow })
  ).toBeHidden();
}

type EditorMode = 'Builder' | 'Code';

async function selectMode(queryRow: Locator, mode: EditorMode): Promise<void> {
  const radio = queryRow.getByRole('radio', { name: mode });
  await radio.click();
  await expect(radio).toBeChecked();
}

/**
 * Switches to Builder mode. For a query that the builder can't parse, the editor asks first ("Parsing error:
 * Switch to the builder mode?"). That is the refusal with a message that E6 allows, so the helper asserts the
 * message and continues, as a user would. The caller then asserts what the builder shows, so a query that
 * loses parts on the way still fails the test.
 */
async function switchToBuilder(
  page: Page,
  panelEditPage: PanelEditPage,
  queryRow: Locator,
  selectors: E2ESelectorGroups
): Promise<void> {
  const radio = queryRow.getByRole('radio', { name: 'Builder' });
  await radio.click();

  const parseError = page.getByRole('dialog').filter({ hasText: 'Parsing error' });
  const metricSelect = panelEditPage.getByGrafanaSelector(
    selectors.components.DataSource.Prometheus.queryEditor.builder.metricSelect,
    { root: queryRow }
  );
  await expect(metricSelect.or(parseError)).toBeVisible();
  if (await parseError.isVisible()) {
    await expect(parseError).toContainText('Parts of the query may be lost');
    await parseError.getByRole('button', { name: 'Continue' }).click();
  }
  await expect(radio).toBeChecked();
}

/** The read-only preview of the query text that the builder renders under the operations. */
function builderPreview(queryRow: Locator): Locator {
  return queryRow.getByLabel('selector', { exact: true });
}

/** Matches a dashboard save on the legacy API and on the dashboard API that newer stacks use. */
function isDashboardSave(response: Response, uid: string): boolean {
  const { pathname } = new URL(response.url());
  const method = response.request().method();
  return (
    (method === 'POST' && pathname.endsWith('/api/dashboards/db')) ||
    (method === 'PUT' &&
      new RegExp(`/apis/dashboard\\.grafana\\.app/[^/]+/namespaces/[^/]+/dashboards/${uid}$`).test(pathname))
  );
}

test.describe('Query persistence', () => {
  // Every query here returns data without fixture data, so the tests run unchanged against the Cloud data source.

  test(
    'keeps the query after saving the dashboard and reloading the page',
    { tag: '@E6.reload' },
    async ({ gotoPanelEditPage, page, selectors }) => {
      const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
      const uid = await createDashboard(page.request, dataSource);
      const { panelEditPage, queryRow, editor } = await openCodeEditor(gotoPanelEditPage, page, uid, selectors);

      const expr = 'vector(1)';
      await typeQuery(page, editor, expr);
      await commitQuery(panelEditPage, queryRow, editor, selectors);

      const saveResponse = page.waitForResponse((response) => isDashboardSave(response, uid));
      await panelEditPage.getByGrafanaSelector(selectors.components.NavToolbar.editDashboard.saveButton).click();
      await panelEditPage.getByGrafanaSelector(selectors.components.Drawer.DashboardSaveDrawer.saveButton).click();
      await expect(saveResponse).toBeOK();

      await page.reload();

      // The saved query keeps its editor mode, so the editor reopens in Code mode.
      const reloadedRow = getQueryEditorRow(page, 'A');
      await expect(reloadedRow.getByRole('radio', { name: 'Code' })).toBeChecked();
      await expectEditorValue(codeEditor(panelEditPage, reloadedRow, selectors), expr);
    }
  );

  test(
    'keeps the query after switching to another panel editor tab and back',
    { tag: '@E6.tab-switch' },
    async ({ gotoPanelEditPage, page, selectors }) => {
      const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
      const uid = await createDashboard(page.request, dataSource);
      const { panelEditPage, queryRow, editor } = await openCodeEditor(gotoPanelEditPage, page, uid, selectors);

      const expr = 'vector(1)';
      await typeQuery(page, editor, expr);
      await commitQuery(panelEditPage, queryRow, editor, selectors);

      const transformationsTab = panelEditPage.getByGrafanaSelector(selectors.components.Tab.title('Transformations'));
      await transformationsTab.click();
      await expect(transformationsTab).toHaveAttribute('aria-selected', 'true');
      // The Transformations tab unmounts the query editor, so the query has to come back from the panel state.
      await expect(queryRow).toBeHidden();

      const queriesTab = panelEditPage.getByGrafanaSelector(selectors.components.Tab.title('Queries'));
      await queriesTab.click();
      await expect(queriesTab).toHaveAttribute('aria-selected', 'true');

      await expect(queryRow.getByRole('radio', { name: 'Code' })).toBeChecked();
      await expectEditorValue(editor, expr);
    }
  );

  test(
    'shows the query in Query Inspector and keeps it after closing the inspector',
    { tag: '@E6.inspector' },
    async ({ gotoPanelEditPage, page, selectors }) => {
      const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
      const uid = await createDashboard(page.request, dataSource);
      const { panelEditPage, queryRow, editor } = await openCodeEditor(gotoPanelEditPage, page, uid, selectors);

      const expr = 'vector(1)';
      await typeQuery(page, editor, expr);
      await commitQuery(panelEditPage, queryRow, editor, selectors);

      await panelEditPage.getByGrafanaSelector(selectors.components.QueryTab.queryInspectorButton).click();
      const inspector = page.getByRole('dialog', { name: /^Inspect: / });
      await expect(
        panelEditPage.getByGrafanaSelector(selectors.components.PanelInspector.Query.content, { root: inspector })
      ).toBeVisible();

      // The inspector collects a request only when it runs the query itself. It then lists, per query, the
      // query that the backend executed ("Expr: ..."). The `Query content` element wraps only the tab's
      // description, so the assertion is scoped to the inspector drawer. The first queries after a cold PDC
      // dial on Cloud can return no frames, so a check that fails runs the query again. Each attempt waits
      // for its response, so a click never cancels a query in flight.
      const refreshButton = panelEditPage.getByGrafanaSelector(
        selectors.components.PanelInspector.Query.refreshButton,
        {
          root: inspector,
        }
      );
      await expect(async () => {
        const queryResponse = panelEditPage.waitForQueryDataResponse();
        await refreshButton.click();
        await expect(queryResponse).toBeOK();
        await expect(inspector.getByText(`Expr: ${expr}`)).toBeVisible({ timeout: 5_000 });
      }).toPass({ intervals: [1_000, 2_000, 4_000], timeout: isCloudRun ? 60_000 : 20_000 });

      await panelEditPage.getByGrafanaSelector(selectors.components.Drawer.General.close, { root: inspector }).click();
      await expect(inspector).toBeHidden();

      await expect(queryRow.getByRole('radio', { name: 'Code' })).toBeChecked();
      await expectEditorValue(editor, expr);
    }
  );

  test.describe('code and builder round-trip', { tag: '@E6.round-trip' }, () => {
    test('keeps a query that the builder can represent', async ({ gotoPanelEditPage, page, selectors }) => {
      const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
      const uid = await createDashboard(page.request, dataSource);
      const { panelEditPage, queryRow, editor } = await openCodeEditor(gotoPanelEditPage, page, uid, selectors);

      // A `sum by` aggregation written in code mode must render as a Sum by operation in the builder.
      const expr = 'sum by (job) (up)';
      await typeQuery(page, editor, expr);
      await commitQuery(panelEditPage, queryRow, editor, selectors);

      await switchToBuilder(page, panelEditPage, queryRow, selectors);
      await expect(
        panelEditPage.getByGrafanaSelector(
          selectors.components.DataSource.Prometheus.queryEditor.builder.metricSelect,
          {
            root: queryRow,
          }
        )
      ).toHaveText('up');
      const operation = queryRow.getByTestId('operations.0.wrapper');
      await expect(operation).toContainText('Sum by');
      await expect(operation).toContainText('job');
      await expect(builderPreview(queryRow)).toHaveText(expr);

      await selectMode(queryRow, 'Code');
      await expectEditorValue(editor, expr);
    });

    test('keeps a query that contains a template variable', async ({ gotoPanelEditPage, page, selectors }) => {
      const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
      const uid = await createDashboard(page.request, dataSource);
      const { panelEditPage, queryRow, editor } = await openCodeEditor(gotoPanelEditPage, page, uid, selectors);

      // Switching code to builder on a query with a template variable as the `topk` parameter must keep
      // the query, with no parse error. `$topk` is the dashboard's custom variable.
      const expr = 'topk($topk, up)';
      await typeQuery(page, editor, expr);
      await commitQuery(panelEditPage, queryRow, editor, selectors);

      await switchToBuilder(page, panelEditPage, queryRow, selectors);
      await expect(
        panelEditPage.getByGrafanaSelector(
          selectors.components.DataSource.Prometheus.queryEditor.builder.metricSelect,
          {
            root: queryRow,
          }
        )
      ).toHaveText('up');
      const operation = queryRow.getByTestId('operations.0.wrapper');
      await expect(operation).toContainText('Topk');
      await expect(operation.getByRole('textbox')).toHaveValue('$topk');
      await expect(builderPreview(queryRow)).toHaveText(expr);

      await selectMode(queryRow, 'Code');
      await expectEditorValue(editor, expr);
    });
  });
});

test.describe('Query persistence on a touch device', () => {
  test.use({ hasTouch: true });

  // Reproduces the commit race that `commitQuery` works around. A tap fires mousedown, mouseup and click
  // together, so the mode switch reads the query before Monaco's deferred blur commits the typed text, and
  // Builder opens on an empty query without a message. Untagged: it is a bug report, not evidence for E6.
  test('keeps a typed query when Builder is tapped straight from the code editor', async ({
    gotoPanelEditPage,
    page,
    selectors,
  }) => {
    test.fail(
      true,
      'Code mode commits the query on a deferred Monaco blur, and the mode switch spreads the stale query, ' +
        'so a tap on Builder empties the query. Remove this marker when the fix merges.'
    );

    const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
    const uid = await createDashboard(page.request, dataSource);
    const { queryRow, editor } = await openCodeEditor(gotoPanelEditPage, page, uid, selectors);

    const expr = 'topk($topk, up)';
    await typeQuery(page, editor, expr);

    const builderRadio = queryRow.getByRole('radio', { name: 'Builder' });
    await builderRadio.tap();
    await expect(builderRadio).toBeChecked();
    // The first sign of the bug: the builder preview renders nothing because the query is empty.
    await expect(builderPreview(queryRow)).toHaveText(expr);
  });
});
