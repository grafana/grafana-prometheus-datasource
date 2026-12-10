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
 * Opens the panel in the editor and selects Code mode. Every test starts from the empty query of
 * `createPanelDashboard`, so the "Kick start your query" button is visible: `commitQuery` waits for it to go.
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

/**
 * How a test acts on the next control after typing.
 *
 * - `tap`: taps the control straight away, as a user on a touch screen does. A tap fires mousedown, mouseup
 *   and click together. The code editor sends its text to the panel only on blur, which Monaco fires from a
 *   timer, so a tap reaches the next control before the text is committed. This is the E6 evidence.
 * - `commit`: moves focus out of the editor and waits until the panel holds the query, the path that a click
 *   at human speed takes. It shows that the panel keeps a committed query.
 */
type Interaction = 'tap' | 'commit';

async function afterTyping(
  interaction: Interaction,
  panelEditPage: PanelEditPage,
  queryRow: Locator,
  editor: Locator,
  selectors: E2ESelectorGroups
): Promise<void> {
  if (interaction === 'tap') {
    return;
  }
  await editor.locator('textarea').blur();
  // "Kick start your query" renders only while the query is empty, so its disappearance shows the commit.
  await expect(
    panelEditPage.getByGrafanaSelector(selectors.components.QueryBuilder.queryPatterns, { root: queryRow })
  ).toBeHidden();
}

function press(control: Locator, interaction: Interaction): Promise<void> {
  return interaction === 'tap' ? control.tap() : control.click();
}

/**
 * Switches to Builder mode. For a query that the builder can't parse, the editor asks first ("Parsing error:
 * Switch to the builder mode?"). That is the refusal with a message that E6 allows, so the helper asserts the
 * message and continues, as a user would. The caller then asserts what the builder shows, so a query that
 * loses parts on the way still fails the test.
 */
async function switchToBuilder(
  { page, selectors }: Fixtures,
  panelEditPage: PanelEditPage,
  queryRow: Locator,
  interaction: Interaction
): Promise<void> {
  const radio = queryRow.getByRole('radio', { name: 'Builder' });
  await press(radio, interaction);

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

async function expectQueryKeptAfterReload(fixtures: Fixtures, interaction: Interaction): Promise<void> {
  const { page, selectors } = fixtures;
  const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
  const uid = await createPanelDashboard(page.request, dataSource);
  const { panelEditPage, queryRow, editor } = await openCodeEditor(fixtures, uid);

  const expr = 'vector(1)';
  await typeIntoCodeEditor(page, editor, expr);
  await afterTyping(interaction, panelEditPage, queryRow, editor, selectors);

  const saveResponse = page.waitForResponse((response) => isDashboardSave(response, uid));
  await press(
    panelEditPage.getByGrafanaSelector(selectors.components.NavToolbar.editDashboard.saveButton),
    interaction
  );
  await press(
    panelEditPage.getByGrafanaSelector(selectors.components.Drawer.DashboardSaveDrawer.saveButton),
    interaction
  );
  await expect(saveResponse).toBeOK();

  await page.reload();

  // The saved query keeps its editor mode, so the editor reopens in Code mode.
  const reloadedRow = getQueryEditorRow(page, 'A');
  await expect(reloadedRow.getByRole('radio', { name: 'Code' })).toBeChecked();
  await expect(codeEditor(panelEditPage, reloadedRow, selectors).locator('textarea')).toHaveValue(expr);
}

async function expectQueryKeptAfterTabSwitch(fixtures: Fixtures, interaction: Interaction): Promise<void> {
  const { page, selectors } = fixtures;
  const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
  const uid = await createPanelDashboard(page.request, dataSource);
  const { panelEditPage, queryRow, editor } = await openCodeEditor(fixtures, uid);

  const expr = 'vector(1)';
  await typeIntoCodeEditor(page, editor, expr);
  await afterTyping(interaction, panelEditPage, queryRow, editor, selectors);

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

  await press(away, interaction);
  await expect(away).toHaveAttribute(selectedAttribute, 'true');
  // Leaving the queries unmounts the query editor, so the query has to come back from the panel state.
  await expect(queryRow).toBeHidden();

  await press(back, interaction);
  await expect(back).toHaveAttribute(selectedAttribute, 'true');

  await expect(queryRow.getByRole('radio', { name: 'Code' })).toBeChecked();
  await expect(editor.locator('textarea')).toHaveValue(expr);
}

async function expectQueryKeptThroughInspector(fixtures: Fixtures, interaction: Interaction): Promise<void> {
  const { page, selectors } = fixtures;
  const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
  const uid = await createPanelDashboard(page.request, dataSource);
  const { panelEditPage, queryRow, editor } = await openCodeEditor(fixtures, uid);

  const expr = 'vector(1)';
  await typeIntoCodeEditor(page, editor, expr);
  await afterTyping(interaction, panelEditPage, queryRow, editor, selectors);

  // The `queryEditorNext` panel editor names the button "Query inspector" but drops the classic selector.
  const inspectorButton = panelEditPage
    .getByGrafanaSelector(selectors.components.QueryTab.queryInspectorButton)
    .or(page.getByRole('button', { name: 'Query inspector', exact: true }));
  await press(inspectorButton, interaction);
  const inspector = page.getByRole('dialog', { name: /^Inspect: / });
  await expect(
    panelEditPage.getByGrafanaSelector(selectors.components.PanelInspector.Query.content, { root: inspector })
  ).toBeVisible();

  // The inspector collects a request only when it runs the query itself. It then lists, per query, the
  // query that the backend executed ("Expr: ..."). The `Query content` element wraps only the tab's
  // description, so the assertion is scoped to the inspector drawer. The first queries after a cold PDC
  // dial on Cloud can return no frames, so a check that fails runs the query again. Each attempt waits
  // for its response, so a click never cancels a query in flight.
  const refreshButton = panelEditPage.getByGrafanaSelector(selectors.components.PanelInspector.Query.refreshButton, {
    root: inspector,
  });
  await expect(async () => {
    const queryResponse = waitForQueryData(page, (request) => sentQuery(request, dataSource.uid) !== undefined, 10_000);
    queryResponse.catch(() => undefined);
    await refreshButton.click();
    expect((await queryResponse).response.ok()).toBe(true);
    await expect(inspector.getByText(`Expr: ${expr}`)).toBeVisible({ timeout: 5_000 });
  }).toPass({ intervals: [1_000, 2_000, 4_000], timeout: isCloudRun ? 60_000 : 20_000 });

  await panelEditPage.getByGrafanaSelector(selectors.components.Drawer.General.close, { root: inspector }).click();
  await expect(inspector).toBeHidden();

  await expect(queryRow.getByRole('radio', { name: 'Code' })).toBeChecked();
  await expect(editor.locator('textarea')).toHaveValue(expr);
}

/** Types `expr` in code mode, switches to Builder, checks what the builder shows, and switches back. */
async function expectQueryKeptThroughRoundTrip(
  fixtures: Fixtures,
  interaction: Interaction,
  expr: string,
  expectBuilder: (queryRow: Locator) => Promise<void>
): Promise<void> {
  const { page, selectors } = fixtures;
  const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
  const uid = await createPanelDashboard(page.request, dataSource);
  const { panelEditPage, queryRow, editor } = await openCodeEditor(fixtures, uid);

  await typeIntoCodeEditor(page, editor, expr);
  await afterTyping(interaction, panelEditPage, queryRow, editor, selectors);

  await switchToBuilder(fixtures, panelEditPage, queryRow, interaction);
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

// A `sum by` aggregation written in code mode must render as a Sum by operation in the builder.
const SUM_BY = 'sum by (job) (up)';
async function expectSumBy(queryRow: Locator): Promise<void> {
  const operation = queryRow.getByTestId('operations.0.wrapper');
  await expect(operation).toContainText('Sum by');
  await expect(operation).toContainText('job');
}

// A template variable as the `topk` parameter must survive the switch, with no parse error. `$topk` is the
// dashboard's custom variable.
const TOPK_VARIABLE = 'topk($topk, up)';
async function expectTopkVariable(queryRow: Locator): Promise<void> {
  const operation = queryRow.getByTestId('operations.0.wrapper');
  await expect(operation).toContainText('Topk');
  await expect(operation.getByRole('textbox')).toHaveValue('$topk');
}

/**
 * A tap reaches the next control before the code editor commits the typed text on its deferred blur, so the
 * query is lost: MonacoQueryField sends the text only on blur, and the mode switch and the tab switch read
 * the query from before it. Those tests are expected to fail, so E6 doesn't report a pass while the bug
 * exists. When the fix merges they pass, Playwright reports that as unexpected, and the markers come out.
 *
 * A tap on Save races the same commit: whether the save holds the query depends on timing, and it differs
 * between Grafana versions and runners. A test can't assert either outcome reliably, so the reload case
 * commits the query first and checks the save and reload themselves.
 */
const QUERY_LOST_ON_TAP = 'The code editor loses a query that is followed straight away by a tap. Remove when fixed.';

test.describe('Query persistence', () => {
  // The E6 evidence: after typing, each test taps the next control straight away.
  test.use({ hasTouch: true });

  test(
    'keeps the query after saving the dashboard and reloading the page',
    { tag: '@E6.reload' },
    async ({ gotoPanelEditPage, page, selectors }) => {
      await expectQueryKeptAfterReload({ gotoPanelEditPage, page, selectors }, 'commit');
    }
  );

  test(
    'keeps the query after switching to another panel editor tab and back',
    { tag: '@E6.tab-switch' },
    async ({ gotoPanelEditPage, page, selectors }) => {
      test.fail(true, QUERY_LOST_ON_TAP);
      await expectQueryKeptAfterTabSwitch({ gotoPanelEditPage, page, selectors }, 'tap');
    }
  );

  test(
    'shows the query in Query Inspector and keeps it after closing the inspector',
    { tag: '@E6.inspector' },
    async ({ gotoPanelEditPage, page, selectors }) => {
      await expectQueryKeptThroughInspector({ gotoPanelEditPage, page, selectors }, 'tap');
    }
  );

  test.describe('code and builder round-trip', { tag: '@E6.round-trip' }, () => {
    test('keeps a query that the builder can represent', async ({ gotoPanelEditPage, page, selectors }) => {
      test.fail(true, QUERY_LOST_ON_TAP);
      await expectQueryKeptThroughRoundTrip({ gotoPanelEditPage, page, selectors }, 'tap', SUM_BY, expectSumBy);
    });

    test('keeps a query that contains a template variable', async ({ gotoPanelEditPage, page, selectors }) => {
      test.fail(true, QUERY_LOST_ON_TAP);
      await expectQueryKeptThroughRoundTrip(
        { gotoPanelEditPage, page, selectors },
        'tap',
        TOPK_VARIABLE,
        expectTopkVariable
      );
    });
  });
});

// The same steps after the editor commits the query. They show that the panel keeps a committed query,
// separately from the commit bug. Untagged: the tagged tests above are the E6 evidence.
test.describe('Query persistence after the editor commits', () => {
  test('keeps the query after switching to another panel editor tab and back', async ({
    gotoPanelEditPage,
    page,
    selectors,
  }) => {
    await expectQueryKeptAfterTabSwitch({ gotoPanelEditPage, page, selectors }, 'commit');
  });

  test('shows the query in Query Inspector and keeps it after closing the inspector', async ({
    gotoPanelEditPage,
    page,
    selectors,
  }) => {
    await expectQueryKeptThroughInspector({ gotoPanelEditPage, page, selectors }, 'commit');
  });

  test('keeps a query that the builder can represent', async ({ gotoPanelEditPage, page, selectors }) => {
    await expectQueryKeptThroughRoundTrip({ gotoPanelEditPage, page, selectors }, 'commit', SUM_BY, expectSumBy);
  });

  test('keeps a query that contains a template variable', async ({ gotoPanelEditPage, page, selectors }) => {
    await expectQueryKeptThroughRoundTrip(
      { gotoPanelEditPage, page, selectors },
      'commit',
      TOPK_VARIABLE,
      expectTopkVariable
    );
  });
});
