// Core Grafana history https://github.com/grafana/grafana/blob/v11.0.0-preview/public/app/plugins/datasource/prometheus/querybuilder/shared/QueryEditorModeToggle.tsx
import { css } from '@emotion/css';
import { useId } from 'react';

import { t } from '@grafana/i18n';
import { Icon, RadioButtonGroup, useStyles2 } from '@grafana/ui';

import { NATURAL_LANGUAGE_MODE, naturalLanguageExperimentalTooltip } from './naturalLanguage';
import { QueryEditorMode } from './types';

export type EditorView = QueryEditorMode | typeof NATURAL_LANGUAGE_MODE;

interface Props {
  mode: EditorView;
  onChange: (mode: EditorView) => void;
  /** Adds the natural language mode, when the Grafana Assistant app provides it. */
  naturalLanguage?: boolean;
}

// Grafana draws icons as inline SVG, so the flask's paths can take an SVG gradient defined beside it.
// The option draws its own flask and text: RadioButtonGroup can't style one option's icon, and a
// string label would add a native title on top of the option's tooltip.
function NaturalLanguageOption() {
  const styles = useStyles2(getStyles);
  const gradientId = `natural-language-ai-gradient-${useId().replace(/:/g, '')}`;
  return (
    <>
      <span className={styles.icon} aria-hidden>
        <svg width={0} height={0} className={styles.gradientDefs}>
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor={AI_GRADIENT_FROM} />
              <stop offset="1" stopColor={AI_GRADIENT_TO} />
            </linearGradient>
          </defs>
        </svg>
        <Icon name="flask" className={css({ '& path': { fill: `url(#${gradientId})` } })} />
      </span>
      {t(
        'grafana-prometheus.querybuilder.query-editor-mode-toggle.editor-modes.label-natural-language',
        'Natural language'
      )}
    </>
  );
}

export function QueryEditorModeToggle({ mode, onChange, naturalLanguage }: Props) {
  const editorModes: Array<{
    label?: string;
    value: EditorView;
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
      value: NATURAL_LANGUAGE_MODE,
      // A labs icon in the Assistant's AI colours marks it experimental and AI-built; the tooltip
      // shows on hover and keyboard focus.
      description: naturalLanguageExperimentalTooltip(),
      component: NaturalLanguageOption,
    });
  }
  return (
    <div data-testid={'QueryEditorModeToggle'}>
      <RadioButtonGroup options={editorModes} size="sm" value={mode} onChange={onChange} />
    </div>
  );
}

// The Assistant's AI gradient, as on "Query with Assistant". SVG stops can't take Grafana's CSS
// `gradients.ai` token, so its two colours are spelled out.
const AI_GRADIENT_FROM = 'rgb(168, 85, 247)';
const AI_GRADIENT_TO = 'rgb(249, 115, 22)';

const getStyles = () => ({
  // Before the label text, spaced as RadioButtonGroup spaces its own icons.
  icon: css({
    order: -1,
    display: 'inline-flex',
    marginRight: '6px',
  }),
  gradientDefs: css({
    position: 'absolute',
  }),
});
