import { expect } from '@grafana/plugin-e2e';
import { type APIRequestContext, type Locator, type Page, type Request, type Response } from '@playwright/test';

// Grafana 13 migrated query editor row selectors from aria-label to data-testid
// (https://github.com/grafana/grafana/pull/121784). This helper matches both so tests work across versions
// until @grafana/plugin-e2e ships a fix and this repo upgrades.
export function getQueryEditorRow(page: Page, refId: string): Locator {
  return page.locator('[data-testid="data-testid Query editor row"], [aria-label="Query editor row"]').filter({
    has: page.locator(
      `[data-testid="data-testid Query editor row title ${refId}"], [aria-label="Query editor row title ${refId}"]`
    ),
  });
}

export type EditorMode = 'Builder' | 'Code';

/**
 * Selects an editor mode. The Explore URL doesn't reliably restore the mode, so a test always clicks
 * the radio button and waits for it to be checked.
 */
export async function selectMode(queryRow: Locator, mode: EditorMode): Promise<void> {
  const radio = queryRow.getByRole('radio', { name: mode });
  await radio.click();
  await expect(radio).toBeChecked();
}

/** Matches a data query on /api/ds/query and on the query service path that Cloud stacks use. */
export function isDataQueryUrl(url: string): boolean {
  const { pathname } = new URL(url);
  return pathname.endsWith('/api/ds/query') || /\/apis\/[^/]+\/[^/]+\/namespaces\/[^/]+\/query$/.test(pathname);
}

export type SentQuery = { refId: string; expr?: string; datasource?: { uid?: string } };

/** Returns the query with `refId` on the data source from the body of a data query request. */
export function sentQuery(request: Request, dataSourceUid: string, refId = 'A'): SentQuery | undefined {
  const body: { queries?: SentQuery[] } | null = request.postDataJSON();
  return body?.queries?.find((query) => query.refId === refId && query.datasource?.uid === dataSourceUid);
}

/**
 * Waits for the data query response whose request `matches`, whatever its status, and reads its body while
 * the response is live. A failed response resolves the wait too, so the caller can assert on it and run the
 * query again, instead of waiting for a response that never comes. `timeout` bounds each wait.
 */
export async function waitForQueryData<T>(
  page: Page,
  matches: (request: Request) => boolean,
  timeout: number
): Promise<{ response: Response; body: T | null }> {
  let body: T | null = null;
  const response = await page.waitForResponse(
    async (candidate) => {
      if (!isDataQueryUrl(candidate.url()) || !matches(candidate.request())) {
        return false;
      }
      body = await candidate.json().catch(() => null);
      return true;
    },
    { timeout }
  );
  return { response, body };
}

/** Matches the route that saves the data source `uid`, on the legacy API and on the data source API. */
export function isDataSourceSaveUrl(url: string, uid: string): boolean {
  const { pathname } = new URL(url);
  return (
    pathname.endsWith(`/api/datasources/uid/${uid}`) ||
    new RegExp(`/apis/[^/]+\\.datasource\\.grafana\\.app/[^/]+/namespaces/[^/]+/datasources/${uid}$`).test(pathname)
  );
}

/** Matches a dashboard save on the legacy route and on the dashboard API route of Grafana 12 and later. */
export function isDashboardSave(response: Response, uid: string): boolean {
  const method = response.request().method();
  if (method !== 'POST' && method !== 'PUT') {
    return false;
  }
  const { pathname } = new URL(response.url());
  return (
    pathname.endsWith('/api/dashboards/db') ||
    new RegExp(`/apis/dashboard\\.grafana\\.app/[^/]+/namespaces/[^/]+/dashboards/${uid}$`).test(pathname)
  );
}

// Dashboards that the running test created. deleteCreatedDashboards() removes them in afterEach.
const createdDashboardUids: string[] = [];

/**
 * Saves `dashboard` through the API with a unique uid and registers it for deleteCreatedDashboards(). The
 * uid also goes into the title, because titles must be unique in a folder. A dashboard uid holds at most 40
 * characters, so keep `prefix` short.
 */
export async function createDashboard(
  request: APIRequestContext,
  prefix: string,
  dashboard: Record<string, unknown> & { title?: string }
): Promise<string> {
  const uid = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const title = dashboard.title ? `${dashboard.title} ${uid}` : uid;
  const response = await request.post('/api/dashboards/db', {
    data: { dashboard: { ...dashboard, uid, title }, overwrite: false },
  });
  expect(response.ok(), `Creating dashboard ${uid} failed: HTTP ${response.status()} ${await response.text()}`).toBe(
    true
  );
  createdDashboardUids.push(uid);
  return uid;
}

/**
 * Deletes the dashboards that createDashboard() made, retrying transient failures. A dashboard that can't
 * be deleted fails the test, so nothing stays behind on the shared Cloud instance unnoticed.
 */
export async function deleteCreatedDashboards(request: APIRequestContext): Promise<void> {
  for (const uid of createdDashboardUids.splice(0)) {
    await expect(async () => {
      const response = await request.delete(`/api/dashboards/uid/${uid}`);
      expect(response.ok() || response.status() === 404, `Deleting dashboard ${uid}: HTTP ${response.status()}`).toBe(
        true
      );
    }).toPass({ intervals: [1_000, 2_000, 4_000], timeout: 15_000 });
  }
}
