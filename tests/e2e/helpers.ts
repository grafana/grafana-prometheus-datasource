import { expect } from '@grafana/plugin-e2e';
import {
  type APIRequestContext,
  type Locator,
  type Page,
  type PlaywrightWorkerArgs,
  type Request,
  type Response,
  type TestInfo,
} from '@playwright/test';

import { isCloudRun } from './env';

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

/**
 * Types a one-line query into a Monaco editor (the element with the `code` role) and checks it landed.
 * Keystrokes that land outside the editor would set off Grafana's keyboard shortcuts, such as `c t`, which
 * saves a theme to the signed-in user's preferences, so the focus is checked first. Keyboard input into
 * Monaco sometimes doesn't land on the first try in headless Chromium, so the typing is retried, and
 * select-all makes a retry replace the earlier attempt.
 */
export async function typeIntoCodeEditor(page: Page, editor: Locator, expr: string): Promise<void> {
  const textarea = editor.locator('textarea');
  await expect(async () => {
    await editor.click();
    await expect(textarea).toBeFocused({ timeout: 2_000 });
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(expr);
    await expect(textarea).toHaveValue(expr, { timeout: 2_000 });
  }).toPass({ intervals: [500, 1_000, 2_000], timeout: isCloudRun ? 60_000 : 20_000 });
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

/** Matches a request that saves any data source, on the legacy API and on the data source API. */
export function isAnyDataSourceSave(request: Request): boolean {
  const { pathname } = new URL(request.url());
  return (
    request.method() === 'PUT' &&
    (/\/api\/datasources\/uid\/[^/]+$/.test(pathname) ||
      /\/apis\/[^/]+\.datasource\.grafana\.app\/[^/]+\/namespaces\/[^/]+\/datasources\/[^/]+$/.test(pathname))
  );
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

// Dashboards that createDashboard() made and that aren't deleted yet.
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

/** Deletes the dashboards in the list that it can, and keeps the ones whose delete failed. */
async function deleteListedDashboards(request: APIRequestContext): Promise<void> {
  for (const uid of [...createdDashboardUids]) {
    const response = await request.delete(`/api/dashboards/uid/${uid}`);
    if (response.ok() || response.status() === 404) {
      createdDashboardUids.splice(createdDashboardUids.indexOf(uid), 1);
    }
  }
}

/**
 * For afterEach: deletes the dashboards that createDashboard() made. A dashboard whose delete fails stays
 * in the list for deleteRemainingDashboards(), and this doesn't fail the test: in a test marked test.fail(),
 * a failure here would count as the expected failure and go unnoticed.
 */
export async function deleteCreatedDashboards(request: APIRequestContext): Promise<void> {
  await deleteListedDashboards(request);
}

/**
 * For afterAll: retries the deletes that failed, and fails if a dashboard is still left, so nothing stays
 * behind on the shared Cloud instance unnoticed. A failing afterAll fails the run, whatever the tests
 * expected. afterAll has no `request` fixture, so this makes a request context with the project's login.
 */
export async function deleteRemainingDashboards(
  playwright: PlaywrightWorkerArgs['playwright'],
  testInfo: TestInfo
): Promise<void> {
  if (createdDashboardUids.length === 0) {
    return;
  }
  const { baseURL, storageState } = testInfo.project.use;
  const request = await playwright.request.newContext({ baseURL, storageState });
  try {
    await expect(async () => {
      await deleteListedDashboards(request);
      expect(createdDashboardUids, 'Dashboards that could not be deleted from the instance').toEqual([]);
    }).toPass({ intervals: [1_000, 2_000, 4_000], timeout: 30_000 });
  } finally {
    await request.dispose();
  }
}
