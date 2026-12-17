import { DashboardPage, type E2ESelectorGroups, expect, test } from '@grafana/plugin-e2e';
import { type Locator, type Page } from '@playwright/test';

import { isCloudRun, resolveDataSource } from './env';
import { getQueryEditorRow, isDataQueryUrl, typeIntoCodeEditor } from './helpers';

// vector(1) needs no scraped data, so its values don't depend on the backend or on when the query runs.
const QUERY = 'vector(1)';

/**
 * The query options that the panel and the alert rule preview share. The alert rule editor only takes a
 * relative time range ("Value not in relative time format" for an absolute one), so both use the last hour.
 * The backend aligns a range query's start and end to the step, so with a 5m interval both return the same
 * timestamps when they run inside the same 5-minute bucket.
 */
const OPTIONS = {
  from: 'now-1h',
  to: 'now',
  rangeMs: 3_600_000,
  maxDataPoints: 100,
  interval: '5m',
  intervalMs: 300_000,
  format: 'time_series',
};

type QueryModel = {
  refId: string;
  expr?: string;
  datasource?: { uid?: string };
  format?: string;
  range?: boolean;
  instant?: boolean;
  maxDataPoints?: number;
  intervalMs?: number;
};

type PanelQueryRequest = { from: string; to: string; queries: QueryModel[] };

type EvalRequest = {
  data: Array<{
    refId: string;
    datasourceUid: string;
    relativeTimeRange?: { from: number; to: number };
    model: QueryModel;
  }>;
};

type DataFrameJSON = {
  schema?: { name?: string; fields?: Array<{ name: string; type: string; typeInfo?: { frame?: string } }> };
  data?: { values?: unknown[][] };
};

type QueryResult = { status?: number; error?: string; frames?: DataFrameJSON[] };

type QueryDataBody = { results?: Record<string, QueryResult> };

type PanelCapture = { request: PanelQueryRequest; status: number; body?: QueryDataBody };

/** The options that decide what a Prometheus range query returns. A missing format means time series. */
function queryOptions(query: QueryModel | undefined, rangeMs: number) {
  return {
    rangeMs,
    maxDataPoints: query?.maxDataPoints,
    intervalMs: query?.intervalMs,
    format: query?.format ?? 'time_series',
    range: Boolean(query?.range),
    instant: Boolean(query?.instant),
  };
}

/**
 * The parts of the frames that E5 compares: frame count, field names, field types and values, with frames
 * sorted by name. The field type is the data frame type and its Go type. Nullability is left out: the
 * alerting pipeline marks every number field as nullable, which a panel response doesn't.
 */
function comparableFrames(frames: DataFrameJSON[] = []) {
  return frames
    .map((frame) => ({
      name: frame.schema?.name ?? '',
      fields: (frame.schema?.fields ?? []).map(({ name, type, typeInfo }) => ({
        name,
        type,
        frameType: typeInfo?.frame,
      })),
      values: frame.data?.values ?? [],
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function enterCodeQuery(page: Page, row: Locator, selectors: E2ESelectorGroups, expr: string): Promise<void> {
  const codeRadio = row.getByRole('radio', { name: 'Code' });
  await codeRadio.click();
  await expect(codeRadio).toBeChecked();

  // The editor is the element with the `code` role: Monaco adds a second `.monaco-editor` element for its
  // rename widget.
  const editor = row
    .getByTestId(selectors.components.DataSource.Prometheus.queryEditor.code.queryField)
    .getByRole('code');
  await typeIntoCodeEditor(page, editor, expr);
}

async function selectRangeQueryType(row: Locator, selectors: E2ESelectorGroups): Promise<void> {
  const { options, type } = selectors.components.DataSource.Prometheus.queryEditor;
  const optionsGroup = row.getByTestId(options);
  // The collapsed group summarises its settings in the toggle's name, for example "Options Legend: Auto ...".
  await optionsGroup.getByRole('button', { name: /^Options/ }).click();
  const rangeRadio = optionsGroup.getByTestId(type).getByRole('radio', { name: 'Range' });
  await rangeRadio.click();
  await expect(rangeRadio).toBeChecked();
}

const ALERT_OPTIONS_POPOVER = 'toggletip-content';

/**
 * Opens the alert query's Options popover unless it's open. Its toggle is the row's first button named
 * "Options": the Prometheus editor's Options group, further down, takes the same name when it's expanded.
 */
async function openAlertQueryOptions(page: Page, row: Locator): Promise<Locator> {
  const popover = page.getByTestId(ALERT_OPTIONS_POPOVER);
  if (!(await popover.isVisible())) {
    await row.getByRole('button', { name: 'Options', exact: true }).first().click();
  }
  await expect(popover).toBeVisible({ timeout: 2_000 });
  return popover;
}

async function closeAlertQueryOptions(page: Page): Promise<void> {
  const popover = page.getByTestId(ALERT_OPTIONS_POPOVER);
  await expect(async () => {
    if (await popover.isVisible()) {
      await popover.getByRole('button', { name: 'Close' }).click({ timeout: 1_000 });
    }
    await expect(popover).toBeHidden({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
}

/**
 * Sets one alert query option, then checks the row header, which summarises the options, for example
 * "1h to now, MD = 100, Min. Interval = 5m". Before Grafana 13.3, the rule editor remounts the popover on every
 * change to the query row, which closes it and commits the focused input. So each option is set on its own,
 * and the step reruns if the popover closes under it.
 */
async function setAlertQueryOption(
  page: Page,
  row: Locator,
  set: (popover: Locator) => Promise<void>,
  summary: Locator
): Promise<void> {
  await expect(async () => {
    await set(await openAlertQueryOptions(page, row));
    await expect(summary).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: isCloudRun ? 60_000 : 20_000 });
  await closeAlertQueryOptions(page);
}

/**
 * Returns the input named `name`, or `unnamed` when there's none. Before Grafana 13.1, the inputs of the alert
 * query options aren't associated with their labels, so they have no accessible name.
 */
async function namedInput(scope: Locator, role: 'spinbutton' | 'textbox', name: string, unnamed: Locator) {
  const named = scope.getByRole(role, { name });
  return (await named.count()) > 0 ? named : unnamed;
}

/**
 * Fills an input of the alert query's Options popover and commits it. Grafana 13.3 and later hold the values
 * until Apply. Earlier versions commit on blur, but moving focus out of the popover closes it before the input
 * commits, so focus moves to the other input. That commit unmounts the popover while a focus action runs,
 * which makes locator.focus() retry, so the focus goes through evaluate().
 */
async function fillAlertQueryOption(popover: Locator, label: 'Max data points' | 'Interval', value: string) {
  const maxDataPoints = await namedInput(
    popover,
    'spinbutton',
    'Max data points',
    popover.locator('input[type="number"]')
  );
  const interval = await namedInput(popover, 'textbox', 'Interval', popover.locator('input[type="text"]').first());
  const [input, otherInput] = label === 'Interval' ? [interval, maxDataPoints] : [maxDataPoints, interval];

  await input.fill(value, { timeout: 2_000 });
  const apply = popover.getByRole('button', { name: 'Apply', exact: true });
  if (await apply.isVisible()) {
    await apply.click({ timeout: 2_000 });
  } else {
    await otherInput.evaluate((element: HTMLElement) => element.focus(), undefined, { timeout: 2_000 });
  }
}

async function setAlertQueryOptions(page: Page, row: Locator): Promise<void> {
  await setAlertQueryOption(
    page,
    row,
    (popover) => fillAlertQueryOption(popover, 'Max data points', String(OPTIONS.maxDataPoints)),
    row.getByText(`MD = ${OPTIONS.maxDataPoints}`)
  );
  await setAlertQueryOption(
    page,
    row,
    (popover) => fillAlertQueryOption(popover, 'Interval', OPTIONS.interval),
    row.getByText(`Min. Interval = ${OPTIONS.interval}`)
  );
  await setAlertQueryOption(
    page,
    row,
    async (popover) => {
      await popover.getByRole('button', { name: / to now$/ }).click({ timeout: 2_000 });
      const timeRangePicker = popover.getByRole('dialog');
      // Unnamed before Grafana 13.1: the picker's two text inputs are From, then To. They have no `type`
      // attribute, and the quick ranges are checkboxes, so the text inputs are the ones that aren't checkboxes.
      const textInputs = timeRangePicker.locator('input:not([type="checkbox"])');
      const from = await namedInput(timeRangePicker, 'textbox', 'From', textInputs.nth(0));
      const to = await namedInput(timeRangePicker, 'textbox', 'To', textInputs.nth(1));
      await from.fill(OPTIONS.from, { timeout: 2_000 });
      await to.fill(OPTIONS.to, { timeout: 2_000 });
      await timeRangePicker.getByRole('button', { name: 'TimePicker submit button' }).click({ timeout: 2_000 });
    },
    // The header shows the range as "1h to now", with "1h" in its own element.
    row.getByText(OPTIONS.from.replace('now-', ''), { exact: true })
  );
}

/** Sets max data points and min interval in the panel's Query options. The inputs commit on blur. */
async function setPanelQueryOptions(page: Page, selectors: E2ESelectorGroups): Promise<void> {
  const queryTab = page.getByTestId(selectors.components.QueryTab.content);
  // The panel editor of the `queryEditorNext` feature toggle, on by default in Grafana 13.4, opens the
  // options from a "Query options" button and has no query tab content element.
  const queryOptionsButton = page.getByRole('button', { name: 'Query options', exact: true });
  const usesNextEditor = (await queryTab.count()) === 0;
  const scope = usesNextEditor ? page : queryTab;
  const maxDataPoints = scope.getByRole('spinbutton', { name: 'Max data points' });
  if (usesNextEditor) {
    await queryOptionsButton.click();
  } else {
    // At the default viewport the row's title is squeezed to no width, so the toggle opens the row. The
    // options row comes before the query rows, so its toggle is the first one.
    await queryTab.getByRole('button', { name: 'Expand query row' }).first().click();
  }
  await expect(maxDataPoints).toBeVisible();

  await maxDataPoints.fill(String(OPTIONS.maxDataPoints));
  await maxDataPoints.blur();
  const minInterval = scope.getByRole('textbox', { name: 'Min interval' });
  await minInterval.fill(OPTIONS.interval);
  await minInterval.blur();

  await expect(maxDataPoints).toHaveValue(String(OPTIONS.maxDataPoints));
  await expect(minInterval).toHaveValue(OPTIONS.interval);
  if (usesNextEditor) {
    // The options cover the query editor and make it inert until the same button closes them.
    await queryOptionsButton.click();
    await expect(maxDataPoints).toBeHidden();
  }
}

test.describe('Alert rule query', () => {
  test(
    'renders the query editor on the alert rule page and accepts a query',
    { tag: '@E5.editor' },
    async ({ alertRuleEditPage, page, selectors }) => {
      const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
      const queryRow = await alertRuleEditPage.getQueryRow();
      await queryRow.datasource.set(dataSource.name);

      // From Grafana 12.3, the plugin's minimum version, the rule editor shows the query editor inline. It
      // has no Edit query button to open first.
      const row = queryRow.locator;
      await expect(row.getByRole('radio', { name: 'Builder' })).toBeVisible();
      await expect(row.getByRole('button', { name: 'Kick start your query' })).toBeVisible();
      await enterCodeQuery(page, row, selectors, QUERY);
      // The Prometheus editor commits its query on blur.
      await alertRuleEditPage.alertRuleNameField.focus();

      // The preview sends the rule's query, so its request shows that the rule took the query.
      const evaluation = alertRuleEditPage.evaluate();
      await expect(evaluation).toBeOK();
      const query = ((await evaluation).request().postDataJSON() as EvalRequest).data.find(
        ({ refId }) => refId === 'A'
      );
      expect(query?.datasourceUid).toBe(dataSource.uid);
      expect(query?.model.expr).toBe(QUERY);
    }
  );

  test(
    'returns the same frames in the alert rule preview as in a panel',
    { tag: '@E5.parity' },
    async ({ alertRuleEditPage, page, context, selectors, grafanaVersion, request }, testInfo) => {
      // Two editors to set up, then a comparison that can rerun.
      test.slow();
      const dataSource = await resolveDataSource(page.request, 'prometheus-direct');

      const alertQueryRow = await alertRuleEditPage.getQueryRow();
      await alertQueryRow.datasource.set(dataSource.name);
      const alertRow = alertQueryRow.locator;
      // Any change to the query row closes the Options popover before Grafana 13.3, so the query comes first.
      await enterCodeQuery(page, alertRow, selectors, QUERY);
      await selectRangeQueryType(alertRow, selectors);
      await setAlertQueryOptions(page, alertRow);

      // The panel opens in a second tab, so that the panel query and the preview can run seconds apart and
      // land in the same step bucket.
      const panelTab = await context.newPage();
      try {
        const dashboardPage = new DashboardPage(
          { page: panelTab, selectors, grafanaVersion, request, testInfo },
          { timeRange: { from: OPTIONS.from, to: OPTIONS.to } }
        );
        await dashboardPage.goto();
        const panelEditPage = await dashboardPage.addPanel();
        await panelEditPage.datasource.set(dataSource.name);
        // plugin-e2e's row locator doesn't find the row in the `queryEditorNext` panel editor. The repo's helper
        // matches both editors.
        const panelRow = getQueryEditorRow(panelTab, 'A');
        await setPanelQueryOptions(panelTab, selectors);
        await enterCodeQuery(panelTab, panelRow, selectors, QUERY);
        await selectRangeQueryType(panelRow, selectors);
        expect(new URL(panelTab.url()).searchParams.get('to')).toBe(OPTIONS.to);

        // If the two runs straddle a step boundary, their timestamps differ by one step, so the pair reruns.
        await expect(async () => {
          // The predicate reads the body while the response is live, and keeps it here.
          const captured: { panel?: PanelCapture } = {};
          const panelResponse = await panelEditPage.refreshPanel({
            timeout: 15_000,
            waitForResponsePredicateCallback: async (response) => {
              if (!isDataQueryUrl(response.url())) {
                return false;
              }
              const body = response.request().postDataJSON() as PanelQueryRequest | null;
              if (!body?.queries?.some(({ refId, expr }) => refId === 'A' && expr === QUERY)) {
                return false;
              }
              captured.panel = {
                request: body,
                status: response.status(),
                body: await response.json().catch(() => undefined),
              };
              return true;
            },
          });
          const evaluation = alertRuleEditPage.evaluate({ timeout: 15_000 });
          await expect(evaluation).toBeOK();
          const evalResponse = await evaluation;

          const { panel } = captured;
          expect(panelResponse.ok(), `panel query failed with HTTP ${panel?.status}`).toBe(true);
          const panelQuery = panel?.request.queries.find(({ refId }) => refId === 'A');
          const alertQuery = (evalResponse.request().postDataJSON() as EvalRequest).data.find(
            ({ refId }) => refId === 'A'
          );
          const panelResult = panel?.body?.results?.A;
          const alertResult = ((await evalResponse.json()) as QueryDataBody).results?.A;

          // Both ran the query with the same options.
          expect(panelQuery?.datasource?.uid).toBe(dataSource.uid);
          expect(alertQuery?.datasourceUid).toBe(dataSource.uid);
          expect(alertQuery?.model.expr).toBe(QUERY);
          expect(alertQuery?.relativeTimeRange?.to).toBe(0);
          const panelOptions = queryOptions(panelQuery, Number(panel?.request.to) - Number(panel?.request.from));
          expect(panelOptions).toEqual({
            rangeMs: OPTIONS.rangeMs,
            maxDataPoints: OPTIONS.maxDataPoints,
            intervalMs: OPTIONS.intervalMs,
            format: OPTIONS.format,
            range: true,
            instant: false,
          });
          const alertRange = alertQuery?.relativeTimeRange;
          expect(queryOptions(alertQuery?.model, alertRange ? (alertRange.from - alertRange.to) * 1000 : NaN)).toEqual(
            panelOptions
          );

          // The backend aligns the start and the end of the hour to the 5m step, so vector(1) returns one series
          // of 13 samples, each 1. The preview must return the same frames.
          expect(
            panelResult?.frames,
            `panel returned no frame${panelResult?.error ? `: ${panelResult.error}` : ''}`
          ).toHaveLength(1);
          const [times = [], values = []] = panelResult?.frames?.[0]?.data?.values ?? [];
          expect(times).toHaveLength(13);
          expect(values).toEqual(Array(13).fill(1));
          expect(alertResult?.status, alertResult?.error).toBe(200);
          expect(comparableFrames(alertResult?.frames)).toEqual(comparableFrames(panelResult?.frames));
        }).toPass({ intervals: [1_000, 2_000, 4_000], timeout: isCloudRun ? 60_000 : 20_000 });
      } finally {
        await panelTab.close();
      }
    }
  );
});
