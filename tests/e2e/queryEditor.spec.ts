import { expect, test } from '@grafana/plugin-e2e';
import { type APIRequestContext, type Locator, type Page } from '@playwright/test';

import { isCloudRun, resolveDataSource, type ResolvedDataSource } from './env';
import {
  type EditorMode,
  getQueryEditorRow,
  selectMode,
  sentQuery,
  typeIntoCodeEditor,
  waitForQueryData,
} from './helpers';

/** Encodes the data source, one range query and a relative time range into the Explore `panes` parameter. */
function exploreUrl(dataSource: ResolvedDataSource, expr: string, editorMode: EditorMode): string {
  const panes = {
    a: {
      datasource: dataSource.uid,
      queries: [
        {
          refId: 'A',
          datasource: { type: 'prometheus', uid: dataSource.uid },
          expr,
          editorMode: editorMode.toLowerCase(),
          range: true,
          instant: false,
        },
      ],
      range: { from: 'now-15m', to: 'now' },
    },
  };
  return `/explore?orgId=1&schemaVersion=1&panes=${encodeURIComponent(JSON.stringify(panes))}`;
}

/**
 * Returns the metric names that have samples in the last 15 minutes, through the plugin's resource route.
 * The Cloud data source isn't provisioned by this repository, so the tests ask it what it holds.
 */
async function recentMetricNames(api: APIRequestContext, uid: string): Promise<string[]> {
  const start = Math.floor(Date.now() / 1000) - 15 * 60;
  const response = await api.get(`/api/datasources/uid/${uid}/resources/api/v1/label/__name__/values?start=${start}`);
  expect(response.ok(), `Listing metric names failed: HTTP ${response.status()}`).toBe(true);
  return (await response.json()).data ?? [];
}

/**
 * Picks the metric for the exact-match test: `up` when the data source has it, otherwise the shortest
 * name that other metric names contain, so that the exact match has competitors that sort ahead of it.
 */
function exactMatchMetric(names: string[]): string {
  expect(names.length, 'The data source has no metric with recent samples').toBeGreaterThan(0);
  if (names.includes('up')) {
    return 'up';
  }
  const contained = names.filter((name) => names.some((other) => other !== name && other.includes(name)));
  return [...(contained.length > 0 ? contained : names)].sort((a, b) => a.length - b.length)[0];
}

type QueryDataBody = {
  results?: Record<
    string,
    {
      error?: string;
      frames?: Array<{ schema?: { fields?: Array<{ name: string; type: string }> }; data?: { values?: unknown[][] } }>;
    }
  >;
};

/**
 * Opens Explore on the query, selects the mode and asserts that refId A returned a time series frame
 * with numbers in it, every one equal to `expectedValue` when given.
 *
 * The query runs when the page loads, so the wait is registered before the navigation. Clicking "Run
 * query" while that query is in flight would cancel it instead. The wait matches the query by its
 * request, whatever the response status, so a failed response fails the attempt rather than leaving it
 * waiting. The first queries after a cold PDC dial on Cloud can fail or return no frames, so a failed
 * check runs the query again with backoff.
 */
async function expectQueryReturnsTimeSeries(
  page: Page,
  dataSource: ResolvedDataSource,
  url: string,
  mode: EditorMode,
  runButton: Locator,
  expectedValue?: number
): Promise<void> {
  let firstAttempt = true;
  await expect(async () => {
    const wait = waitForQueryData<QueryDataBody>(
      page,
      (request) => sentQuery(request, dataSource.uid) !== undefined,
      isCloudRun ? 15_000 : 10_000
    );
    // A failed navigation leaves the wait unawaited, and its later timeout must not be an unhandled rejection.
    wait.catch(() => undefined);
    if (firstAttempt) {
      firstAttempt = false;
      await page.goto(url);
      await selectMode(getQueryEditorRow(page, 'A'), mode);
    } else {
      await runButton.click();
    }
    const { response, body } = await wait;
    const result = body?.results?.A;
    expect(response.ok(), `the query failed: HTTP ${response.status()}${result?.error ? ` ${result.error}` : ''}`).toBe(
      true
    );

    const frame = result?.frames?.[0];
    expect(frame, `refId A returned no frame${result?.error ? `: ${result.error}` : ''}`).toBeDefined();
    // The value field is named after the series' metric (`up`), or `Value` when it has none
    // (`vector(1)`), so assert on the field types.
    expect(frame?.schema?.fields?.map(({ type }) => type)).toEqual(['time', 'number']);
    expect(frame?.schema?.fields?.[0]?.name).toBe('Time');

    const [times = [], values = []] = frame?.data?.values ?? [];
    expect(times.length, 'the frame has no samples').toBeGreaterThan(0);
    expect(values, 'the value field has a value for every timestamp').toHaveLength(times.length);
    const numbers = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
    expect(numbers.length, 'the value field holds no number').toBeGreaterThan(0);
    if (expectedValue !== undefined) {
      expect(
        values.every((value) => value === expectedValue),
        `every value is ${expectedValue}`
      ).toBe(true);
    }
  }).toPass({ intervals: [1_000, 2_000, 4_000, 8_000], timeout: isCloudRun ? 60_000 : 20_000 });
}

test.describe('Query editor', () => {
  test('smoke: renders query editor controls', { tag: '@plugins' }, async ({ explorePage, page }) => {
    const dataSource = await resolveDataSource(page.request, 'prometheus-gzip');
    await explorePage.datasource.set(dataSource.name);

    const queryRow = getQueryEditorRow(page, 'A');
    await expect(queryRow.getByRole('button', { name: 'Kick start your query' })).toBeVisible();
    await expect(queryRow.getByText('Explain', { exact: true })).toBeVisible();
    await expect(queryRow.getByRole('radio', { name: 'Builder' })).toBeVisible();
    await expect(queryRow.getByRole('radio', { name: 'Code' })).toBeVisible();
  });

  test.describe('Builder mode', () => {
    test(
      'shows the metric select',
      { tag: ['@plugins', '@E2.builder.render'] },
      async ({ explorePage, page, selectors }) => {
        const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
        await explorePage.datasource.set(dataSource.name);

        const queryRow = getQueryEditorRow(page, 'A');
        await selectMode(queryRow, 'Builder');

        await expect(
          queryRow.getByTestId(selectors.components.DataSource.Prometheus.queryEditor.builder.metricSelect)
        ).toBeVisible();
        await expect(queryRow.getByRole('button', { name: 'Operations' })).toBeVisible();
      }
    );

    test(
      'selects the exact metric match on Enter in Builder mode',
      { tag: '@E2.builder.input' },
      async ({ page, selectors }) => {
        const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
        const metric = exactMatchMetric(await recentMetricNames(page.request, dataSource.uid));
        // Open Explore on the data source through the URL. Switching the data source in the picker remounts
        // the query editor, and under load that can land after the test has typed into the old one.
        await page.goto(exploreUrl(dataSource, '', 'Builder'));

        const queryRow = getQueryEditorRow(page, 'A');
        await selectMode(queryRow, 'Builder');

        // Other metric names contain the typed one and sort ahead of the exact match, for example
        // `analytics_summaries_rollup_duration_seconds` ahead of `up`.
        const metricSelect = queryRow.getByTestId(
          selectors.components.DataSource.Prometheus.queryEditor.builder.metricSelect
        );
        // Type only once the select's own input has focus: under load the menu opens late, and keystrokes
        // that land elsewhere are lost or set off Grafana's keyboard shortcuts. The options come from the
        // backend, so they get longer than the default to appear.
        const metricInput = queryRow.getByTestId(
          `${selectors.components.DataSource.Prometheus.queryEditor.builder.metricSelect}-input`
        );
        await metricSelect.click();
        await expect(metricInput).toBeFocused();
        await metricInput.pressSequentially(metric);
        await expect(page.getByRole('option', { name: metric, exact: true })).toBeVisible({
          timeout: isCloudRun ? 30_000 : 15_000,
        });
        await expect(page.getByRole('option').first()).toHaveText(metric);

        await page.keyboard.press('Enter');
        await expect(metricSelect).toHaveText(metric);
      }
    );

    test('returns data for a metric', { tag: '@E2.builder.data' }, async ({ explorePage, page, selectors }) => {
      const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
      // The builder needs a metric. Use `up` when the data source has recent samples of it, else any
      // metric that it has.
      const names = await recentMetricNames(page.request, dataSource.uid);
      expect(names.length, 'The data source has no metric with recent samples').toBeGreaterThan(0);
      const metric = names.includes('up') ? 'up' : names[0];

      await expectQueryReturnsTimeSeries(
        page,
        dataSource,
        exploreUrl(dataSource, metric, 'Builder'),
        'Builder',
        explorePage.getByGrafanaSelector(selectors.components.RefreshPicker.runButtonV2)
      );
      await expect(
        getQueryEditorRow(page, 'A').getByTestId(
          selectors.components.DataSource.Prometheus.queryEditor.builder.metricSelect
        )
      ).toHaveText(metric);
    });
  });

  test.describe('Code mode', () => {
    test(
      'renders the query field and accepts a query',
      { tag: ['@plugins', '@E2.code.render', '@E2.code.input'] },
      async ({ explorePage, page, selectors }) => {
        const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
        await explorePage.datasource.set(dataSource.name);

        const queryRow = getQueryEditorRow(page, 'A');
        await selectMode(queryRow, 'Code');

        const queryField = queryRow.getByTestId(selectors.components.DataSource.Prometheus.queryEditor.code.queryField);
        await expect(queryField).toBeVisible();
        await expect(queryRow.getByRole('button', { name: 'Metrics browser' })).toBeVisible();

        // The editor is the element with the `code` role: Monaco adds a second `.monaco-editor` element
        // for its rename widget.
        const expr = 'up == 1';
        const editor = queryField.getByRole('code');
        const textarea = editor.locator('textarea');
        await typeIntoCodeEditor(page, editor, expr);

        // The editor sends its text to the query only when it loses focus. Running the query shows that
        // the typed text reached it.
        await textarea.blur();
        const runButton = explorePage.getByGrafanaSelector(selectors.components.RefreshPicker.runButtonV2);
        await expect(async () => {
          const wait = waitForQueryData(page, (request) => sentQuery(request, dataSource.uid)?.expr === expr, 5_000);
          wait.catch(() => undefined);
          await runButton.click();
          await wait;
        }).toPass({ intervals: [500, 1_000, 2_000], timeout: isCloudRun ? 60_000 : 20_000 });
      }
    );

    test('returns data for a query', { tag: '@E2.code.data' }, async ({ explorePage, page, selectors }) => {
      const dataSource = await resolveDataSource(page.request, 'prometheus-direct');

      // vector(1) needs no scraped data, so the result doesn't depend on what the backend holds, and
      // every sample is 1.
      await expectQueryReturnsTimeSeries(
        page,
        dataSource,
        exploreUrl(dataSource, 'vector(1)', 'Code'),
        'Code',
        explorePage.getByGrafanaSelector(selectors.components.RefreshPicker.runButtonV2),
        1
      );
    });
  });
});
