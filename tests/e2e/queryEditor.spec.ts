import { type ExplorePage, expect, test } from '@grafana/plugin-e2e';
import { type Locator, type Page } from '@playwright/test';

import { isCloudRun, resolveDataSource, type ResolvedDataSource } from './env';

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

type EditorMode = 'Builder' | 'Code';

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
 * Selects an editor mode. The Explore URL doesn't reliably restore the mode, so a test always clicks
 * the radio button and waits for it to be checked.
 */
async function selectMode(queryRow: Locator, mode: EditorMode): Promise<void> {
  const radio = queryRow.getByRole('radio', { name: mode });
  await radio.click();
  await expect(radio).toBeChecked();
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
 * Opens Explore on the query, selects the mode and asserts that refId A returned a non-empty time
 * series frame. The response wait matches /api/ds/query and the query service path on Cloud stacks,
 * and reads the body while the response is live.
 *
 * The query runs when the page loads, so the wait is registered before the navigation. Clicking "Run
 * query" while that query is in flight would cancel it instead. The first queries after a cold PDC
 * dial on Cloud can return no frames, so a failed check reruns the query with backoff.
 */
async function expectQueryReturnsTimeSeries(
  page: Page,
  explorePage: ExplorePage,
  url: string,
  mode: EditorMode,
  runButton: Locator
): Promise<void> {
  let firstAttempt = true;
  await expect(async () => {
    const bodyPromise = explorePage.waitForQueryDataResponseWithBody<QueryDataBody>((response, body) =>
      Boolean(response.ok() && body?.results?.A)
    );
    if (firstAttempt) {
      firstAttempt = false;
      await page.goto(url);
      await selectMode(getQueryEditorRow(page, 'A'), mode);
    } else {
      await runButton.click();
    }
    const { body } = await bodyPromise;
    const result = body?.results?.A;
    const frame = result?.frames?.[0];

    expect(frame, `refId A returned no frame${result?.error ? `: ${result.error}` : ''}`).toBeDefined();
    // The value field is named after the series' metric (`up`), or `Value` when it has none
    // (`vector(1)`), so assert on the field types.
    expect(frame?.schema?.fields?.map(({ type }) => type)).toEqual(['time', 'number']);
    expect(frame?.schema?.fields?.[0]?.name).toBe('Time');
    expect(frame?.data?.values?.[0]?.length ?? 0).toBeGreaterThan(0);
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
    test('shows the metric select', { tag: '@E2.builder.render' }, async ({ explorePage, page, selectors }) => {
      const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
      await explorePage.datasource.set(dataSource.name);

      const queryRow = getQueryEditorRow(page, 'A');
      await selectMode(queryRow, 'Builder');

      await expect(
        queryRow.getByTestId(selectors.components.DataSource.Prometheus.queryEditor.builder.metricSelect)
      ).toBeVisible();
      await expect(queryRow.getByRole('button', { name: 'Operations' })).toBeVisible();
    });

    test(
      'selects the exact metric match on Enter in Builder mode',
      { tag: '@E2.builder.input' },
      async ({ explorePage, page, selectors }) => {
        const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
        await explorePage.datasource.set(dataSource.name);

        const queryRow = getQueryEditorRow(page, 'A');
        await selectMode(queryRow, 'Builder');

        // Prometheus scrapes itself and Grafana, so many metric names contain `up` and sort
        // ahead of the exact `up` match (for example `analytics_summaries_rollup_duration_seconds`).
        const metricSelect = queryRow.getByTestId(
          selectors.components.DataSource.Prometheus.queryEditor.builder.metricSelect
        );
        await metricSelect.click();
        await page.keyboard.type('up');
        await expect(page.getByRole('option', { name: 'up', exact: true })).toBeVisible();
        await expect(page.getByRole('option').first()).toHaveText('up');

        await page.keyboard.press('Enter');
        await expect(metricSelect).toHaveText('up');
      }
    );

    test('returns data for a metric', { tag: '@E2.builder.data' }, async ({ explorePage, page, selectors }) => {
      const dataSource = await resolveDataSource(page.request, 'prometheus-direct');

      // `up` is scraped on every Prometheus, locally within seconds of startup.
      await expectQueryReturnsTimeSeries(
        page,
        explorePage,
        exploreUrl(dataSource, 'up', 'Builder'),
        'Builder',
        explorePage.getByGrafanaSelector(selectors.components.RefreshPicker.runButtonV2)
      );
      await expect(
        getQueryEditorRow(page, 'A').getByTestId(
          selectors.components.DataSource.Prometheus.queryEditor.builder.metricSelect
        )
      ).toHaveText('up');
    });
  });

  test.describe('Code mode', () => {
    test(
      'renders the query field and accepts a query',
      { tag: ['@E2.code.render', '@E2.code.input'] },
      async ({ explorePage, page, selectors }) => {
        const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
        await explorePage.datasource.set(dataSource.name);

        const queryRow = getQueryEditorRow(page, 'A');
        await selectMode(queryRow, 'Code');

        const queryField = queryRow.getByTestId(selectors.components.DataSource.Prometheus.queryEditor.code.queryField);
        await expect(queryField).toBeVisible();
        await expect(queryRow.getByRole('button', { name: 'Metrics browser' })).toBeVisible();

        // Monaco needs keyboard input. Its textarea holds the line under the cursor, so a one-line query
        // can be asserted on its value. The editor is the element with the `code` role: Monaco adds a
        // second `.monaco-editor` element for its rename widget.
        const editor = queryField.getByRole('code');
        await editor.click();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('up == 1');

        await expect(editor.locator('textarea')).toHaveValue('up == 1');
      }
    );

    test('returns data for a query', { tag: '@E2.code.data' }, async ({ explorePage, page, selectors }) => {
      const dataSource = await resolveDataSource(page.request, 'prometheus-direct');

      // vector(1) needs no scraped data, so the result doesn't depend on what the backend holds.
      await expectQueryReturnsTimeSeries(
        page,
        explorePage,
        exploreUrl(dataSource, 'vector(1)', 'Code'),
        'Code',
        explorePage.getByGrafanaSelector(selectors.components.RefreshPicker.runButtonV2)
      );
    });
  });
});
