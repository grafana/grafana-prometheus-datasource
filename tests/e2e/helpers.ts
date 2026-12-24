import { type Request } from '@playwright/test';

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
