import { type E2ESelectorGroups, expect, type PanelEditPage, test } from '@grafana/plugin-e2e';
import { type APIRequestContext, type Locator, type Page } from '@playwright/test';

import { isCloudRun, resolveDataSource, type ResolvedDataSource } from './env';
import {
  createDashboard,
  deleteCreatedDashboards,
  deleteRemainingDashboards,
  getQueryEditorRow,
  isDashboardSave,
  selectMode,
  sentQuery,
  typeIntoCodeEditor,
  waitForQueryData,
} from './helpers';

// E6, query state persistence: the query text in the panel editor survives save and reload, a panel editor tab
// switch, opening and closing Query Inspector, and a round-trip between code and builder mode.

test.afterEach(async ({ page }) => {
  await deleteCreatedDashboards(page.request);
});

test.afterAll(async ({ playwright }, testInfo) => {
  await deleteRemainingDashboards(playwright, testInfo);
});

type Fixtures = {
  gotoPanelEditPage: (args: { dashboard: { uid: string }; id: string }) => Promise<PanelEditPage>;
  page: Page;
  selectors: E2ESelectorGroups;
};

/**
 * Creates a dashboard with one Prometheus panel whose query is empty, and a custom variable `topk` for the
 * template variable round-trip.
 */
async function createPanelDashboard(api: APIRequestContext, dataSource: ResolvedDataSource): Promise<string> {
  const datasource = { type: 'prometheus', uid: dataSource.uid };
  return createDashboard(api, 'e6', {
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
  });
}

/**
 * The Monaco code editor. Monaco adds a second `.monaco-editor` element for its rename widget, so match the
 * `code` role. Monaco exposes its content as the value of its accessibility textarea, and its inner text is
 * always empty. The queries here are one line, so the textarea value holds the whole query.
 */
function codeEditor(panelEditPage: PanelEditPage, queryRow: Locator, selectors: E2ESelectorGroups): Locator {
  return panelEditPage
    .getByGrafanaSelector(selectors.components.DataSource.Prometheus.queryEditor.code.queryField, { root: queryRow })
    .getByRole('code');
}

/**
 * Opens the panel in the editor and selects Code mode. "Kick start your query" renders only while the query is
 * empty, so it shows that the editor starts from the empty query of `createPanelDashboard`.
 */
async function openCodeEditor({ gotoPanelEditPage, page, selectors }: Fixtures, uid: string) {
  const panelEditPage = await gotoPanelEditPage({ dashboard: { uid }, id: '1' });
  const queryRow = getQueryEditorRow(page, 'A');
  await selectMode(queryRow, 'Code');
  await expect(
    panelEditPage.getByGrafanaSelector(selectors.components.QueryBuilder.queryPatterns, { root: queryRow })
  ).toBeVisible();
  return { panelEditPage, queryRow, editor: codeEditor(panelEditPage, queryRow, selectors) };
}

/** Creates the dashboard, opens the panel's code editor and types `expr` into it. */
async function typeQuery(fixtures: Fixtures, expr: string) {
  const { page } = fixtures;
  const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
  const uid = await createPanelDashboard(page.request, dataSource);
  const opened = await openCodeEditor(fixtures, uid);
  await typeIntoCodeEditor(page, opened.editor, expr);
  return { ...opened, dataSource, uid };
}

/**
 * Taps Builder. For a query that the builder can't parse, the editor asks first ("Parsing error: Switch to
 * the builder mode?"). That is the refusal with a message that E6 allows, so the helper asserts the message
 * and continues, as a user would. The caller then asserts what the builder shows, so a query that loses parts
 * on the way still fails the test.
 */
async function switchToBuilder({ page, selectors }: Fixtures, panelEditPage: PanelEditPage, queryRow: Locator) {
  const radio = queryRow.getByRole('radio', { name: 'Builder' });
  await radio.tap();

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

/**
 * Types `expr` in code mode, taps Builder, checks what the builder shows, and switches back.
 *
 * The editor commits the query before the tap. In the narrow query pane of the `queryEditorNext` panel editor,
 * on by default in Grafana 13.4, the editor header wraps, and the commit hides "Kick start your query", which
 * moves the mode toggle. A tap straight after typing would land where Builder was. The tests above tap straight
 * after typing, so they cover the commit itself.
 */
async function expectQueryKeptThroughRoundTrip(
  fixtures: Fixtures,
  expr: string,
  expectBuilder: (queryRow: Locator) => Promise<void>
): Promise<void> {
  const { selectors } = fixtures;
  const { panelEditPage, queryRow, editor } = await typeQuery(fixtures, expr);
  await editor.locator('textarea').blur();
  await expect(
    panelEditPage.getByGrafanaSelector(selectors.components.QueryBuilder.queryPatterns, { root: queryRow })
  ).toBeHidden();

  await switchToBuilder(fixtures, panelEditPage, queryRow);
  await expect(
    panelEditPage.getByGrafanaSelector(selectors.components.DataSource.Prometheus.queryEditor.builder.metricSelect, {
      root: queryRow,
    })
  ).toHaveText('up');
  await expectBuilder(queryRow);
  await expect(builderPreview(queryRow)).toHaveText(expr);

  await selectMode(queryRow, 'Code');
  await expect(editor.locator('textarea')).toHaveValue(expr);
}

const QUERY = 'vector(1)';

test.describe('Query persistence', () => {
  // After typing, each test taps the next control straight away, as a user on a touch screen does. A tap fires
  // mousedown, mouseup and click together, so the control handles its click before Monaco reports the blur of
  // the editor widget from its timer. The editor has to have committed the query when its text lost focus.
  test.use({ hasTouch: true });

  test(
    'keeps the query after saving the dashboard and reloading the page',
    { tag: '@E6.reload' },
    async ({ gotoPanelEditPage, page, selectors }) => {
      const { panelEditPage, uid } = await typeQuery({ gotoPanelEditPage, page, selectors }, QUERY);

      const saveResponse = page.waitForResponse((response) => isDashboardSave(response, uid));
      await panelEditPage.getByGrafanaSelector(selectors.components.NavToolbar.editDashboard.saveButton).tap();
      await panelEditPage.getByGrafanaSelector(selectors.components.Drawer.DashboardSaveDrawer.saveButton).tap();
      await expect(saveResponse).toBeOK();

      await page.reload();

      // The saved query keeps its editor mode, so the editor reopens in Code mode.
      const reloadedRow = getQueryEditorRow(page, 'A');
      await expect(reloadedRow.getByRole('radio', { name: 'Code' })).toBeChecked();
      await expect(codeEditor(panelEditPage, reloadedRow, selectors).locator('textarea')).toHaveValue(QUERY);
    }
  );

  test(
    'keeps the query after switching to another panel editor tab and back',
    { tag: '@E6.tab-switch' },
    async ({ gotoPanelEditPage, page, selectors }) => {
      const { panelEditPage, queryRow, editor } = await typeQuery({ gotoPanelEditPage, page, selectors }, QUERY);

      // The panel editor of the `queryEditorNext` feature toggle, on by default in Grafana 13.4, has Data and
      // Alerts radios where the classic editor has Queries and Transformations tabs.
      const alertsRadio = page.getByRole('radio', { name: /^Alerts/ });
      const usesNextEditor = await alertsRadio.isVisible();
      const [away, back, selectedAttribute] = usesNextEditor
        ? [alertsRadio, page.getByRole('radio', { name: 'Data', exact: true }), 'aria-checked']
        : [
            panelEditPage.getByGrafanaSelector(selectors.components.Tab.title('Transformations')),
            panelEditPage.getByGrafanaSelector(selectors.components.Tab.title('Queries')),
            'aria-selected',
          ];

      await away.tap();
      await expect(away).toHaveAttribute(selectedAttribute, 'true');
      // Leaving the queries unmounts the query editor, so the query has to come back from the panel state.
      await expect(queryRow).toBeHidden();

      await back.tap();
      await expect(back).toHaveAttribute(selectedAttribute, 'true');

      await expect(queryRow.getByRole('radio', { name: 'Code' })).toBeChecked();
      await expect(editor.locator('textarea')).toHaveValue(QUERY);
    }
  );

  test(
    'shows the query in Query Inspector and keeps it after closing the inspector',
    { tag: '@E6.inspector' },
    async ({ gotoPanelEditPage, page, selectors }) => {
      const { panelEditPage, queryRow, editor, dataSource } = await typeQuery(
        { gotoPanelEditPage, page, selectors },
        QUERY
      );

      // The `queryEditorNext` panel editor names the button "Query inspector" but drops the classic selector.
      const inspectorButton = panelEditPage
        .getByGrafanaSelector(selectors.components.QueryTab.queryInspectorButton)
        .or(page.getByRole('button', { name: 'Query inspector', exact: true }));
      await inspectorButton.tap();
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
        const queryResponse = waitForQueryData(
          page,
          (request) => sentQuery(request, dataSource.uid) !== undefined,
          10_000
        );
        queryResponse.catch(() => undefined);
        await refreshButton.click();
        expect((await queryResponse).response.ok()).toBe(true);
        await expect(inspector.getByText(`Expr: ${QUERY}`)).toBeVisible({ timeout: 5_000 });
      }).toPass({ intervals: [1_000, 2_000, 4_000], timeout: isCloudRun ? 60_000 : 20_000 });

      await panelEditPage.getByGrafanaSelector(selectors.components.Drawer.General.close, { root: inspector }).click();
      await expect(inspector).toBeHidden();

      await expect(queryRow.getByRole('radio', { name: 'Code' })).toBeChecked();
      await expect(editor.locator('textarea')).toHaveValue(QUERY);
    }
  );

  test.describe('code and builder round-trip', { tag: '@E6.round-trip' }, () => {
    test('keeps a query that the builder can represent', async ({ gotoPanelEditPage, page, selectors }) => {
      // A `sum by` aggregation written in code mode must render as a Sum by operation in the builder.
      await expectQueryKeptThroughRoundTrip(
        { gotoPanelEditPage, page, selectors },
        'sum by (job) (up)',
        async (queryRow) => {
          const operation = queryRow.getByTestId('operations.0.wrapper');
          await expect(operation).toContainText('Sum by');
          await expect(operation).toContainText('job');
        }
      );
    });

    test('keeps a query that contains a template variable', async ({ gotoPanelEditPage, page, selectors }) => {
      // `$topk` is the dashboard's custom variable. As the `topk` parameter it must survive the switch, with no
      // parse error.
      await expectQueryKeptThroughRoundTrip(
        { gotoPanelEditPage, page, selectors },
        'topk($topk, up)',
        async (queryRow) => {
          const operation = queryRow.getByTestId('operations.0.wrapper');
          await expect(operation).toContainText('Topk');
          await expect(operation.getByRole('textbox')).toHaveValue('$topk');
        }
      );
    });
  });
});
