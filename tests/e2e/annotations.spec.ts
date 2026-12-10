import { expect, test } from '@grafana/plugin-e2e';
import { type Response } from '@playwright/test';

import { isCloudRun, resolveDataSource } from './env';

/**
 * vector(1) returns a sample of 1 at every step of any time range, so it needs no scraped or fixture
 * data and runs the same on the local Prometheus and on the Cloud data source.
 */
const ANNOTATION_EXPR = 'vector(1)';

/** prepareAnnotation in packages/grafana-prometheus/src/annotations.ts gives the annotation target this refId. */
const ANNOTATION_REF_ID = 'Anno';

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
 * True when the response answers the annotation query against this data source. The editor also
 * runs the query when the code editor loses focus, so the predicate matches the query itself rather
 * than the first data request after the click.
 */
function isAnnotationQueryResponse(response: Response, uid: string): boolean {
  try {
    const queries = response.request().postDataJSON()?.queries;
    return (
      Array.isArray(queries) &&
      queries.some(
        (query: { expr?: string; datasource?: { uid?: string } }) =>
          query?.expr === ANNOTATION_EXPR && query?.datasource?.uid === uid
      )
    );
  } catch {
    return false;
  }
}

test.describe('Annotations', () => {
  test(
    'renders the annotation query editor',
    { tag: '@E7.render' },
    async ({ annotationEditPage, page, selectors }) => {
      const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
      await annotationEditPage.datasource.set(dataSource.name);
      await expect(
        annotationEditPage.getByGrafanaSelector(selectors.components.DataSourcePicker.inputV2)
      ).toHaveAttribute('placeholder', dataSource.name);

      const { annotations, queryEditor } = selectors.components.DataSource.Prometheus;
      const queryField = annotationEditPage.getByGrafanaSelector(queryEditor.code.queryField);
      await expect(queryField.getByRole('code')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Metrics browser' })).toBeVisible();
      await expect(annotationEditPage.getByGrafanaSelector(annotations.minStep)).toBeVisible();
      await expect(annotationEditPage.getByGrafanaSelector(annotations.title)).toBeVisible();
      await expect(annotationEditPage.getByGrafanaSelector(annotations.tags)).toBeVisible();
      await expect(annotationEditPage.getByGrafanaSelector(annotations.text)).toBeVisible();
      // The switch input has opacity 0, which Playwright still counts as visible.
      await expect(annotationEditPage.getByGrafanaSelector(annotations.seriesValueAsTimestamp)).toBeVisible();
    }
  );

  test(
    'returns events for an annotation query',
    { tag: '@E7.events' },
    async ({ annotationEditPage, page, selectors }) => {
      // The annotation editor runs on a new, unsaved dashboard, so the test creates nothing on the shared
      // instance that needs cleaning up.
      const dataSource = await resolveDataSource(page.request, 'prometheus-direct');
      await annotationEditPage.datasource.set(dataSource.name);
      await expect(
        annotationEditPage.getByGrafanaSelector(selectors.components.DataSourcePicker.inputV2)
      ).toHaveAttribute('placeholder', dataSource.name);

      // The element with the `code` role is the Monaco editor: Monaco adds a second `.monaco-editor`
      // element for its rename widget.
      const editor = annotationEditPage
        .getByGrafanaSelector(selectors.components.DataSource.Prometheus.queryEditor.code.queryField)
        .getByRole('code');
      const textarea = editor.locator('textarea');
      const queryResult = annotationEditPage.getByGrafanaSelector(
        selectors.components.Annotations.editor.resultContainer
      );

      // Each attempt types the query again: the editor of the previous data source can still be mounted
      // right after the switch, and Monaco typing can come up empty in headless Chromium. The first
      // queries after a cold PDC dial on Cloud can return no frames, so a failed check reruns the query.
      await expect(async () => {
        await editor.click();
        // Typing outside the editor would trigger Grafana keyboard shortcuts, such as `c t`, which
        // changes the theme preference of the shared admin user.
        await expect(textarea).toBeFocused();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type(ANNOTATION_EXPR);
        await expect(textarea).toHaveValue(ANNOTATION_EXPR);

        // The body is read inside the predicate, while the response buffer is live.
        const bodyPromise = annotationEditPage.waitForQueryDataResponseWithBody<QueryDataBody>((response, body) =>
          Boolean(isAnnotationQueryResponse(response, dataSource.uid) && body?.results)
        );
        // A failed attempt leaves this promise pending, so mark it handled. It's still awaited below.
        bodyPromise.catch(() => undefined);

        await expect(annotationEditPage.runQuery({ timeout: isCloudRun ? 30_000 : 10_000 })).toBeOK();

        const { response, body } = await bodyPromise;
        expect(response.ok(), `annotation query returned HTTP ${response.status()}`).toBe(true);
        const result = body?.results?.[ANNOTATION_REF_ID];
        const frames = result?.frames ?? [];
        expect(
          frames.length,
          `annotation query returned no frame${result?.error ? `: ${result.error}` : ''}`
        ).toBeGreaterThan(0);
        expect(frames[0]?.schema?.fields?.map(({ type }) => type)).toEqual(['time', 'number']);

        // The plugin turns every run of samples above 0 into an event (processEvents in
        // packages/grafana-prometheus/src/annotations.ts), so at least one such sample means that the
        // response holds at least one event.
        const activeSamples = frames.flatMap(({ data }) =>
          (data?.values?.[1] ?? []).filter((value) => Number(value) > 0)
        );
        expect(activeSamples.length, 'annotation query returned no sample above 0, so no event').toBeGreaterThan(0);

        // The editor shows the number of events that the plugin built from the response, for example
        // "1 events (from 2 fields)".
        await expect(queryResult.getByText(/^[1-9]\d* events \(from \d+ fields\)$/)).toBeVisible();
      }).toPass({ intervals: [1_000, 2_000, 4_000, 8_000], timeout: isCloudRun ? 60_000 : 20_000 });
    }
  );
});
