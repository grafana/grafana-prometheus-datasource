/**
 * The Grafana Assistant app exposes this component. The editor offers the natural language mode
 * only while it is installed and reports itself available, so without it nothing changes.
 */
export const NATURAL_LANGUAGE_QUERY_COMPONENT_ID = 'grafana-assistant-app/natural-language-query/v1';

/** The mode exists only in the editor. Queries keep `editorMode: 'code'`, so they open anywhere. */
export const NATURAL_LANGUAGE_MODE = 'natural-language';

/** What the mode writes into the query. `expr` and `legendFormat` are left out until a metric matches. */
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
  /** Leaves the mode for Code with the query it built. The button shows only when this is given. */
  onEditAsCode?(): void;
}
