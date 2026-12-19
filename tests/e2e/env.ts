/// <reference types="node" />
import { type APIRequestContext } from '@playwright/test';

/**
 * Local runs and pull request CI use the data sources in provisioning/datasources/datasources.yml.
 * The nightly Cloud run (.github/workflows/cron.yml) targets the shared end-to-end instance instead,
 * which doesn't carry that provisioning, so the tests resolve its Prometheus data source at run time.
 */

/**
 * The Cloud workflow sets GRAFANA_URL. Local runs and pull request CI leave it unset, so it tells a
 * Cloud run apart independently of whether the Vault secrets resolved.
 */
export const isCloudRun = !!process.env.GRAFANA_URL;

/**
 * Returns a required value, or its local default outside Cloud. On a Cloud run a missing value is a
 * broken secret, so it throws: falling back to the local default would test local assumptions and
 * could leave the nightly green.
 */
function requireOnCloud(name: string, localDefault: string): string {
  // Vault values can carry a trailing newline, which corrupts URLs and names.
  const value = process.env[name]?.trim();
  if (value) {
    return value;
  }
  if (isCloudRun) {
    throw new Error(
      `${name} is not set, but GRAFANA_URL is, so this Cloud run expects it from Vault. ` +
        `Check the repo-secrets references in .github/workflows/cron.yml. ` +
        `They are relative to ci/repo/grafana/grafana-prometheus-datasource/.`
    );
  }
  return localDefault;
}

/** Name of the Prometheus data source on the shared Cloud instance. Unused on local runs. */
export const DS_INSTANCE_NAME = requireOnCloud('DS_INSTANCE_NAME', '');

/** Connection URL of the data source under test. Locally, the Docker Compose Prometheus service. */
export const DS_INSTANCE_URL = requireOnCloud('DS_INSTANCE_URL', 'http://prometheus:9090');

/**
 * A URL that nothing listens on: the data source URL with its port replaced. Built with the URL API
 * so that a URL without an explicit port stays valid.
 */
export function unreachableUrl(): string {
  const url = new URL(DS_INSTANCE_URL);
  url.port = '1';
  return url.toString();
}

export type ResolvedDataSource = { uid: string; name: string };

/**
 * Returns the data source a test runs against. Locally it's the provisioned data source named
 * `localName`, whose UID equals its name in datasources.yml. On Cloud it's the Prometheus data source
 * named DS_INSTANCE_NAME. DS_E2E_UID overrides both.
 */
export async function resolveDataSource(api: APIRequestContext, localName: string): Promise<ResolvedDataSource> {
  const override = process.env.DS_E2E_UID?.trim();
  if (!isCloudRun && !override) {
    return { uid: localName, name: localName };
  }

  const response = await api.get('/api/datasources');
  if (!response.ok()) {
    throw new Error(
      `Could not list data sources on ${process.env.GRAFANA_URL ?? 'Grafana'}: HTTP ${response.status()}`
    );
  }
  const candidates: ResolvedDataSource[] = (await response.json())
    .filter((dataSource: { type: string }) => dataSource.type === 'prometheus')
    .map(({ uid, name }: ResolvedDataSource) => ({ uid, name }));

  if (override) {
    const byUid = candidates.find((dataSource) => dataSource.uid === override);
    if (byUid) {
      return byUid;
    }
    throw new Error(`DS_E2E_UID="${override}" does not match any Prometheus data source.`);
  }

  const exactMatch = candidates.find((dataSource) => dataSource.name === DS_INSTANCE_NAME);
  if (exactMatch) {
    return exactMatch;
  }
  if (candidates.length === 1) {
    // A cosmetic name drift shouldn't hold the nightly red, so warn and use the only candidate.
    console.warn(
      `DS_INSTANCE_NAME does not match any data source. Using the only Prometheus data source ` +
        `("${candidates[0].name}"). Update the Vault secret.`
    );
    return candidates[0];
  }
  throw new Error(
    `Could not resolve a Prometheus data source matching DS_INSTANCE_NAME. Found ${candidates.length}: ` +
      `${JSON.stringify(candidates.map((dataSource) => dataSource.name))}.`
  );
}

/**
 * Matches a data source health check on both routes: /api/datasources/uid/<uid>/health, and the data
 * source API route that a stack uses when the datasources.apiserver.fe-allowed-types flag lists the
 * plugin under `health`.
 */
export function isHealthCheckUrl(url: string, uid: string): boolean {
  const { pathname } = new URL(url);
  return (
    pathname.endsWith(`/api/datasources/uid/${uid}/health`) ||
    new RegExp(`/apis/[^/]+\\.datasource\\.grafana\\.app/[^/]+/namespaces/[^/]+/datasources/${uid}/health$`).test(
      pathname
    )
  );
}
