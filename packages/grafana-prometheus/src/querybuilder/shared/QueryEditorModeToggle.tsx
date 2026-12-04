// Core Grafana history https://github.com/grafana/grafana/blob/v11.0.0-preview/public/app/plugins/datasource/prometheus/querybuilder/shared/QueryEditorModeToggle.tsx
import { css } from '@emotion/css';

import { type GrafanaTheme2 } from '@grafana/data';
import { t } from '@grafana/i18n';
import { type IconName, RadioButtonGroup, useStyles2 } from '@grafana/ui';

import { NATURAL_LANGUAGE_MODE, naturalLanguageExperimentalTooltip } from './naturalLanguage';
import { QueryEditorMode } from './types';

export type EditorView = QueryEditorMode | typeof NATURAL_LANGUAGE_MODE;

interface Props {
  mode: EditorView;
  onChange: (mode: EditorView) => void;
  /** Adds the natural language mode, when the Grafana Assistant app provides it. */
  naturalLanguage?: boolean;
}

// Rendered inside the option's label, so the toggle's styles can find that label with `:has()`.
// RadioButtonGroup takes no class name per option.
const NATURAL_LANGUAGE_OPTION_ATTRIBUTE = 'data-natural-language-option';
function NaturalLanguageOptionMarker() {
  return <span {...{ [NATURAL_LANGUAGE_OPTION_ATTRIBUTE]: '' }} hidden />;
}

export function QueryEditorModeToggle({ mode, onChange, naturalLanguage }: Props) {
  const styles = useStyles2(getStyles);
  const editorModes: Array<{
    label: string;
    value: EditorView;
    icon?: IconName;
    description?: string;
    component?: () => JSX.Element;
  }> = [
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
      component: NaturalLanguageOptionMarker,
    });
  }
  return (
    <div data-testid={'QueryEditorModeToggle'} className={styles.toggle}>
      <RadioButtonGroup options={editorModes} size="sm" value={mode} onChange={onChange} />
    </div>
  );
}

// The Assistant's AI gradient, as on "Query with Assistant", marks the option that uses AI. Grafana's
// `gradients.ai` token is newer than some hosts this plugin supports, so the same gradient is the fallback.
const AI_GRADIENT_FALLBACK = 'linear-gradient(90deg, rgb(168, 85, 247), rgb(249, 115, 22))';

const getStyles = (theme: GrafanaTheme2) => {
  const gradients: Record<string, string | undefined> = theme.colors.gradients;
  return {
    toggle: css({
      [`label:has([${NATURAL_LANGUAGE_OPTION_ATTRIBUTE}])`]: {
        position: 'relative',
        // A masked ring, so the label keeps its own selected and hover backgrounds.
        '&::before': {
          content: '""',
          position: 'absolute',
          inset: 0,
          padding: 1,
          borderRadius: 'inherit',
          background: gradients.ai ?? AI_GRADIENT_FALLBACK,
          mask: 'linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0)',
          pointerEvents: 'none',
        },
      },
    }),
  };
};
