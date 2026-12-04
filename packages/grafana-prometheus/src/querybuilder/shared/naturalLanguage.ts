import { t } from '@grafana/i18n';

/**
 * This component is exposed by the grafana-assistant-app plugin. If that component is not available, the
 * components won't be visible (but the rest of the explore page will still work)
 */
export const NATURAL_LANGUAGE_QUERY_COMPONENT_ID = 'grafana-assistant-app/natural-language-query/v1';

export const NATURAL_LANGUAGE_MODE = 'natural-language';

/** Shown on hover of the mode's experimental markers, the badge by its button and the toggle's icon. */
export const naturalLanguageExperimentalTooltip = () =>
  t(
    'grafana-prometheus.querybuilder.natural-language.experimental-tooltip',
    'This feature is experimental. The query it builds may not match what you meant, so check it before relying on it.'
  );

/** A change from the Assistant component. Fields it leaves out keep their current value in the query. */
export interface NaturalLanguageQueryUpdate {
  naturalLanguage: string;
  expr?: string;
  legendFormat?: string;
}

/** Props of the exposed component; the Assistant app owns the contract. */
export interface NaturalLanguageQueryProps {
  datasource: { uid: string; type: string; name: string };
  /** Lets the mode find this query in Explore's URL state to set the pane's time range. */
  refId?: string;
  naturalLanguage?: string;
  /** While false the component renders nothing and only reports availability. */
  active: boolean;
  onAvailabilityChange(available: boolean): void;
  onChange(update: NaturalLanguageQueryUpdate): void;
  onRunQuery(): void;
}
