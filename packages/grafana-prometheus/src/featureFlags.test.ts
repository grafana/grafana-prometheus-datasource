import { InMemoryProvider, OpenFeature } from '@openfeature/web-sdk';
import { act, renderHook, waitFor } from '@testing-library/react';

import { NATURAL_LANGUAGE_MODE_FLAG, useBooleanFlag } from './featureFlags';

const flags = (on: boolean) => ({
  [NATURAL_LANGUAGE_MODE_FLAG]: {
    variants: { on: true, off: false },
    defaultVariant: on ? 'on' : 'off',
    disabled: false,
  },
});

describe('useBooleanFlag', () => {
  const provider = new InMemoryProvider(flags(true));

  beforeAll(async () => {
    await OpenFeature.setProviderAndWait('grafana-prometheus', provider);
  });

  afterAll(async () => {
    await OpenFeature.clearProviders();
  });

  it('reads the flag from this package’s domain and follows changes', async () => {
    const { result } = renderHook(() => useBooleanFlag(NATURAL_LANGUAGE_MODE_FLAG));
    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));

    await act(() => provider.putConfiguration(flags(false)));
    await waitFor(() => expect(result.current).toBe(false));
  });

  it('is false for a flag goff does not have', async () => {
    const { result } = renderHook(() => useBooleanFlag('prometheus.frontend.missing'));
    await act(async () => {});
    expect(result.current).toBe(false);
  });
});
