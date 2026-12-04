// Core Grafana history https://github.com/grafana/grafana/blob/v11.0.0-preview/public/app/plugins/datasource/prometheus/querybuilder/shared/QueryEditorModeToggle.tsx
import { t } from '@grafana/i18n';
import { type IconName, RadioButtonGroup } from '@grafana/ui';

import { NATURAL_LANGUAGE_MODE, naturalLanguageExperimentalTooltip } from './naturalLanguage';
import { QueryEditorMode } from './types';

export type EditorView = QueryEditorMode | typeof NATURAL_LANGUAGE_MODE;

interface Props {
  mode: EditorView;
  onChange: (mode: EditorView) => void;
  /** Adds the natural language mode, when the Grafana Assistant app provides it. */
  naturalLanguage?: boolean;
}

export function QueryEditorModeToggle({ mode, onChange, naturalLanguage }: Props) {
  const editorModes: Array<{ label: string; value: EditorView; icon?: IconName; description?: string }> = [
    {
      label: t('grafana-prometheus.querybuilder.query-editor-mode-toggle.editor-modes.label-builder', 'Builder'),
      value: QueryEditorMode.Builder,
    },
    {
      label: t('grafana-prometheus.querybuilder.query-editor-mode-toggle.editor-modes.label-code', 'Code'),
      value: QueryEditorMode.Code,
    },
  ];
  if (naturalLanguage) {
    editorModes.push({
      label: t(
        'grafana-prometheus.querybuilder.query-editor-mode-toggle.editor-modes.label-natural-language',
        'Natural language'
      ),
      value: NATURAL_LANGUAGE_MODE,
      // A labs icon marks it experimental where it's picked; the tooltip shows on hover and keyboard focus.
      icon: 'flask',
      description: naturalLanguageExperimentalTooltip(),
    });
  }
  return (
    <div data-testid={'QueryEditorModeToggle'}>
      <RadioButtonGroup options={editorModes} size="sm" value={mode} onChange={onChange} />
    </div>
  );
}
