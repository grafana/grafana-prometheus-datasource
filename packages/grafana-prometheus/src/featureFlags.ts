import { useEffect, useState } from 'react';

import * as runtime from '@grafana/runtime';
import { config } from '@grafana/runtime';

/**
 * Gates Explore's natural language mode, the button and the editor mode toggle option that open it.
 * It's a goff flag, served to the browser through Grafana's OpenFeature endpoint, so it must be public.
 */
export const NATURAL_LANGUAGE_MODE_FLAG = 'prometheus.frontend.natural-language-mode';

// OpenFeature is a page-wide singleton, so this package keeps its own domain to avoid changing
// Grafana's or another plugin's provider.
const OPEN_FEATURE_DOMAIN = 'grafana-prometheus';

let ready: Promise<void> | undefined;

/** Sets this package's provider once. Flags read their defaults until it is ready, or if it fails. */
function initFeatureFlags(): Promise<void> {
  ready ??= (async () => {
    const { OpenFeature } = await import('@openfeature/web-sdk');
    if (OpenFeature.getProvider(OPEN_FEATURE_DOMAIN) !== OpenFeature.getProvider()) {
      return;
    }
    // Grafana 13.3.2 added a proxy to its own provider; this package builds against an older
    // @grafana/runtime, and older hosts lack it, so it's looked up rather than imported.
    const createShared = (runtime as Record<string, unknown>).createOpenFeatureOFREPWebProvider;
    if (typeof createShared === 'function') {
      await OpenFeature.setProviderAndWait(OPEN_FEATURE_DOMAIN, createShared());
      return;
    }
    const { OFREPWebProvider } = await import('@openfeature/ofrep-web-provider');
    await OpenFeature.setProviderAndWait(
      OPEN_FEATURE_DOMAIN,
      new OFREPWebProvider({
        baseUrl: `${config.appSubUrl ?? ''}/apis/features.grafana.app/v0alpha1/namespaces/${config.namespace}`,
        disableVisibilityRefresh: true,
        cacheMode: 'disabled',
        timeoutMs: 5_000,
      }),
      { ...config.openFeatureContext, targetingKey: config.namespace, namespace: config.namespace }
    );
  })().catch((error: unknown) => {
    console.error('Prometheus feature flags failed to load', error);
  });
  return ready;
}

/** A boolean goff flag, false until flags load, and updated when they change. */
export function useBooleanFlag(key: string): boolean {
  const [value, setValue] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let unsubscribe = () => {};
    initFeatureFlags().then(async () => {
      const { OpenFeature, ProviderEvents } = await import('@openfeature/web-sdk');
      if (cancelled) {
        return;
      }
      const client = OpenFeature.getClient(OPEN_FEATURE_DOMAIN);
      const read = () => setValue(client.getBooleanValue(key, false));
      read();
      client.addHandler(ProviderEvents.ConfigurationChanged, read);
      unsubscribe = () => client.removeHandler(ProviderEvents.ConfigurationChanged, read);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [key]);
  return value;
}
