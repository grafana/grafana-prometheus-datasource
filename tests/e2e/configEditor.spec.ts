import { type PromOptions } from '@grafana/prometheus';
import { expect, test } from '@grafana/plugin-e2e';
import { type Locator, type Page } from '@playwright/test';

import { DS_INSTANCE_URL, isCloudRun, isHealthCheckUrl, resolveDataSource, unreachableUrl } from './env';
import { isAnyDataSourceSave, isDataSourceSaveUrl } from './helpers';

const PLUGIN_TYPE = 'prometheus';
// The provisioned data source that points straight at Prometheus, without the gzip proxy.
const LOCAL_DATA_SOURCE = 'prometheus-direct';

// Grafana 13 migrated multiple UI surfaces from aria-label to data-testid
// (https://github.com/grafana/grafana/pull/121784). Helpers below match both shapes
// where applicable so tests work across Grafana versions, mirroring
// tests/e2e/queryEditor.spec.ts.
function getDataSourceConnectionUrlInput(page: Page): Locator {
  return page.locator(
    '[data-testid="data-testid Data source connection URL"], [aria-label="Data source connection URL"]'
  );
}

// Grafana removed the BasicSettings form (name input) from the datasource config page
// (https://github.com/grafana/grafana/pull/123965). The name is now shown as an h1
// heading with an inline "Edit title" button. This helper matches both shapes.
function getDataSourceNameField(page: Page): Locator {
  return page
    .locator(
      '[data-testid="data-testid Data source settings page name input field"], [aria-label="Data source settings page name input field"]'
    )
    .or(page.getByRole('button', { name: 'Edit title' }))
    .first();
}

test.describe('Config editor', () => {
  test.describe('rendering', () => {
    test(
      'smoke: should render config editor',
      { tag: ['@plugins', '@E1.render'] },
      async ({ createDataSourceConfigPage, page }) => {
        await createDataSourceConfigPage({ type: PLUGIN_TYPE });

        await expect(page.getByText(/Before you can use the Prometheus data source/)).toBeVisible();
        await expect(getDataSourceNameField(page)).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Connection', exact: true })).toBeVisible();
        await expect(getDataSourceConnectionUrlInput(page)).toBeVisible();
      }
    );

    test('should render the authentication section', async ({ createDataSourceConfigPage, page }) => {
      await createDataSourceConfigPage({ type: PLUGIN_TYPE });

      await expect(page.getByRole('heading', { name: 'Authentication', exact: true })).toBeVisible();
      await expect(page.getByRole('combobox', { name: 'Authentication method' })).toBeVisible();
    });
  });

  test.describe('provisioned datasource', () => {
    test(
      'should load the provisioned connection URL',
      { tag: '@E1.provisioned' },
      async ({ gotoDataSourceConfigPage, readProvisionedDataSource, page }) => {
        // Locally the expected URL comes from datasources.yml. The shared Cloud instance doesn't
        // carry that file, so a Cloud run checks its own data source against the URL from Vault.
        const expectedUrl = isCloudRun
          ? DS_INSTANCE_URL
          : (await readProvisionedDataSource<PromOptions>({ fileName: 'datasources.yml', name: LOCAL_DATA_SOURCE }))
              .url;
        const dataSource = await resolveDataSource(page.request, LOCAL_DATA_SOURCE);

        await gotoDataSourceConfigPage(dataSource.uid);

        await expect(getDataSourceConnectionUrlInput(page)).toHaveValue(expectedUrl);
      }
    );
  });

  test.describe('save & test', () => {
    test(
      'should pass health check for provisioned datasource',
      { tag: ['@E1.health-pass', '@E3.backend'] },
      async ({ gotoDataSourceConfigPage, page }) => {
        const dataSource = await resolveDataSource(page.request, LOCAL_DATA_SOURCE);

        // When the data source is editable, the button saves before it tests, and on Cloud this is the
        // instance's shared data source. The test needs only the health check, so it answers the save with
        // the stored settings and writes nothing. The health check itself still reaches the backend. Every
        // save of a data source that the page sends is counted, so a save the route doesn't answer fails
        // the test.
        let savesSent = 0;
        let savesAnswered = 0;
        page.on('request', (request) => {
          if (isAnyDataSourceSave(request)) {
            savesSent++;
          }
        });
        await page.route(
          (url) => isDataSourceSaveUrl(url.href, dataSource.uid),
          async (route) => {
            if (route.request().method() !== 'PUT') {
              return route.fallback();
            }
            const stored = await page.request.get(route.request().url());
            expect(stored.ok(), `Reading the stored data source failed: HTTP ${stored.status()}`).toBe(true);
            savesAnswered++;
            await route.fulfill({ response: stored });
          }
        );
        await gotoDataSourceConfigPage(dataSource.uid);

        // A provisioned data source shows "Test" when it isn't editable and "Save & test" when it is.
        const testButton = page.getByRole('button', { name: /^(Save & test|Test)$/ });

        // The first health check after a cold PDC dial on Cloud can fail, so retry with backoff.
        await expect(async () => {
          // Waiting on the plugin's own health route, which nothing mocks, is what makes this the
          // backend-driving case: it fails if the plugin backend doesn't answer.
          const healthResponse = page.waitForResponse((response) => isHealthCheckUrl(response.url(), dataSource.uid), {
            timeout: 15_000,
          });
          await testButton.click();
          expect((await healthResponse).ok()).toBe(true);
        }).toPass({ intervals: [1_000, 2_000, 4_000, 8_000], timeout: isCloudRun ? 60_000 : 20_000 });

        await expect(page.getByText('Successfully queried the Prometheus API.')).toBeVisible();
        expect(savesAnswered, 'a save of the data source reached Grafana').toBe(savesSent);
      }
    );

    test(
      'should show error alert when health check fails',
      { tag: '@E1.health-fail-config' },
      async ({ createDataSourceConfigPage, page }) => {
        const configPage = await createDataSourceConfigPage({ type: PLUGIN_TYPE });
        await getDataSourceConnectionUrlInput(page).fill(DS_INSTANCE_URL);
        await configPage.mockHealthCheckResponse(
          { status: 'ERROR', message: 'Bad config: mocked health check failure' },
          400
        );

        await expect(configPage.saveAndTest()).not.toBeOK();
        await expect(configPage).toHaveAlert('error', { hasText: 'Bad config: mocked health check failure' });
      }
    );

    test(
      'should show error alert when backend is unreachable',
      { tag: '@E1.health-fail-unreachable' },
      async ({ createDataSourceConfigPage, page }) => {
        const configPage = await createDataSourceConfigPage({ type: PLUGIN_TYPE });
        const url = unreachableUrl();
        await getDataSourceConnectionUrlInput(page).fill(url);

        // The message is read inside the predicate, while the response is live.
        let message = '';
        const healthResponse = page.waitForResponse(async (response) => {
          if (!isHealthCheckUrl(response.url(), configPage.datasource.uid)) {
            return false;
          }
          message = (await response.json().catch(() => null))?.message ?? '';
          return true;
        });
        await expect(configPage.saveAndTest()).not.toBeOK();
        await healthResponse;

        // The failure must be the connection to this URL, not another configuration error.
        expect(message).toContain(new URL(url).host);
        expect(message).toMatch(
          /connection refused|no such host|i\/o timeout|network is unreachable|context deadline exceeded/i
        );
        await expect(configPage).toHaveAlert('error');
      }
    );
  });
});
