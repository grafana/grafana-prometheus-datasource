import { useEffect } from 'react';

import { usePluginComponent } from '@grafana/runtime';

import { NATURAL_LANGUAGE_QUERY_COMPONENT_ID, type NaturalLanguageQueryProps } from '../shared/naturalLanguage';

interface Props extends NaturalLanguageQueryProps {
  className: string;
}

/**
 * Looks up the Assistant app's natural language component and renders it. It is its own component so
 * that only an editor offering the mode loads the Assistant app. Until the component resolves, or when
 * the app is missing, it renders nothing and the mode is not offered; Builder and Code don't wait on it.
 */
export function NaturalLanguageQueryMode({ className, ...props }: Props) {
  const { component: NaturalLanguageQuery } = usePluginComponent<NaturalLanguageQueryProps>(
    NATURAL_LANGUAGE_QUERY_COMPONENT_ID
  );
  const { onAvailabilityChange } = props;
  const missing = !NaturalLanguageQuery;
  // Only the component reports the mode available, so this covers a component that goes away.
  useEffect(() => {
    if (missing) {
      onAvailabilityChange(false);
    }
  }, [missing, onAvailabilityChange]);
  if (!NaturalLanguageQuery) {
    return null;
  }
  return (
    <div className={className}>
      <NaturalLanguageQuery {...props} />
    </div>
  );
}
