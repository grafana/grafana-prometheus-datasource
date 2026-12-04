// Core Grafana history https://github.com/grafana/grafana/blob/v11.0.0-preview/public/app/plugins/datasource/prometheus/querybuilder/components/PromQueryEditorSelector.tsx
import { css } from '@emotion/css';
import { isEqual } from 'lodash';
import { memo, type SyntheticEvent, useCallback, useEffect, useRef, useState } from 'react';

import { QueryWithAssistantButton } from '@grafana/assistant';
import { CoreApp, FeatureState, type GrafanaTheme2, LoadingState } from '@grafana/data';
import { selectors } from '@grafana/e2e-selectors';
import { t, Trans } from '@grafana/i18n';
import { EditorHeader, EditorRows, FlexItem } from '@grafana/plugin-ui';
import { config, reportInteraction, usePluginComponent } from '@grafana/runtime';
import { Button, ConfirmModal, FeatureBadge, Space, Stack, useStyles2 } from '@grafana/ui';

import { type PromQueryEditorProps } from '../../components/types';
import { type PromQuery } from '../../types';
import { QueryPatternsModal } from '../QueryPatternsModal';
import { promQueryEditorExplainKey, useFlag } from '../hooks/useFlag';
import { buildVisualQueryFromString } from '../parsing';
import {
  NATURAL_LANGUAGE_MODE,
  NATURAL_LANGUAGE_QUERY_COMPONENT_ID,
  naturalLanguageExperimentalTooltip,
  type NaturalLanguageQueryProps,
  type NaturalLanguageQueryUpdate,
} from '../shared/naturalLanguage';
import { type EditorView, QueryEditorModeToggle } from '../shared/QueryEditorModeToggle';
import { QueryHeaderSwitch } from '../shared/QueryHeaderSwitch';
import { QueryEditorMode } from '../shared/types';
import { changeEditorMode, getQueryWithDefaults } from '../state';

import { PromQueryBuilderContainer } from './PromQueryBuilderContainer';
import { PromQueryBuilderOptions } from './PromQueryBuilderOptions';
import { PromQueryCodeEditor } from './PromQueryCodeEditor';

type Props = PromQueryEditorProps;

export const PromQueryEditorSelector = memo<Props>((props) => {
  const {
    onChange,
    onRunQuery,
    data,
    app,
    onAddQuery,
    datasource,
    datasource: { defaultEditor },
    queries,
  } = props;

  const [parseModalOpen, setParseModalOpen] = useState(false);
  const [queryPatternsModalOpen, setQueryPatternsModalOpen] = useState(false);
  const [dataIsStale, setDataIsStale] = useState(false);
  const { flag: explain, setFlag: setExplain } = useFlag(promQueryEditorExplainKey);
  const styles = useStyles2(getStyles);
  const { component: NaturalLanguageQuery } = usePluginComponent<NaturalLanguageQueryProps>(
    NATURAL_LANGUAGE_QUERY_COMPONENT_ID
  );
  const [naturalLanguageAvailable, setNaturalLanguageAvailable] = useState(false);
  const [naturalLanguageSelected, setNaturalLanguageSelected] = useState(false);
  // If the Assistant app stops offering the mode, drop back to Builder or Code, and don't reopen the
  // mode by itself if the app offers it again later.
  const onNaturalLanguageAvailabilityChange = useCallback((available: boolean) => {
    setNaturalLanguageAvailable(available);
    if (!available) {
      setNaturalLanguageSelected(false);
    }
  }, []);

  const query = getQueryWithDefaults(props.query, app, defaultEditor);
  // This should be filled in from the defaults by now.
  const editorMode = query.editorMode!;

  const showAssistant =
    config.featureToggles.queryWithAssistant &&
    (app === CoreApp.Explore || app === CoreApp.Dashboard || app === CoreApp.PanelEditor);

  // Only in Explore, and only for the core Prometheus datasource. Other plugins that reuse this editor,
  // such as Amazon Managed Prometheus, would need the Assistant component in their own plugin.json.
  const naturalLanguageOffered =
    Boolean(NaturalLanguageQuery) && app === CoreApp.Explore && datasource.type === 'prometheus';
  const naturalLanguage = naturalLanguageOffered && naturalLanguageAvailable && naturalLanguageSelected;
  // The Assistant component stays mounted, hidden, after the user switches to Builder or Code, and can
  // still call back, for example when a slow answer arrives. The ref lets those callbacks see that the
  // mode is off, so they don't overwrite the query the user is now editing.
  const naturalLanguageActive = useRef(naturalLanguage);
  naturalLanguageActive.current = naturalLanguage;

  const onEditorModeChange = useCallback(
    (newMetricEditorMode: EditorView) => {
      reportInteraction('user_grafana_prometheus_editor_mode_clicked', {
        newEditor: newMetricEditorMode,
        previousEditor: naturalLanguage ? NATURAL_LANGUAGE_MODE : (query.editorMode ?? ''),
        newQuery: !query.expr,
        app: app ?? '',
      });

      if (newMetricEditorMode === NATURAL_LANGUAGE_MODE) {
        setNaturalLanguageSelected(true);
        return;
      }

      if (newMetricEditorMode === QueryEditorMode.Builder) {
        const result = buildVisualQueryFromString(query.expr || '');
        // If there are errors, give user a chance to decide if they want to go to builder as that can lose some data.
        if (result.errors.length) {
          setParseModalOpen(true);
          return;
        }
      }
      setNaturalLanguageSelected(false);
      changeEditorMode(query, newMetricEditorMode, onChange);
    },
    [onChange, query, app, naturalLanguage]
  );

  useEffect(() => {
    setDataIsStale(false);
  }, [data]);

  const onChangeInternal = (query: PromQuery) => {
    if (!isEqual(query, props.query)) {
      setDataIsStale(true);
    }
    onChange(query);
  };

  // `naturalLanguage` is the prompt that produced `expr`. Once the user edits `expr` in Builder, Code or
  // Kick start, the prompt no longer matches it, so drop it.
  const onEditorChange = (next: PromQuery) =>
    onChangeInternal(
      next.naturalLanguage !== undefined && next.expr !== query.expr ? { ...next, naturalLanguage: undefined } : next
    );

  // The query stays a code-mode query, so it runs and opens in a Grafana without the mode.
  const onNaturalLanguageChange = (update: NaturalLanguageQueryUpdate) => {
    if (!naturalLanguageActive.current) {
      return;
    }
    onChangeInternal({
      ...query,
      editorMode: QueryEditorMode.Code,
      naturalLanguage: update.naturalLanguage,
      ...(update.expr !== undefined && { expr: update.expr }),
      ...(update.legendFormat !== undefined && { legendFormat: update.legendFormat }),
    });
  };
  const onNaturalLanguageRunQuery = () => {
    if (naturalLanguageActive.current) {
      onRunQuery();
    }
  };

  const onNaturalLanguageToggle = () => {
    reportInteraction('user_grafana_prometheus_editor_mode_clicked', {
      newEditor: naturalLanguage ? (query.editorMode ?? '') : NATURAL_LANGUAGE_MODE,
      previousEditor: naturalLanguage ? NATURAL_LANGUAGE_MODE : (query.editorMode ?? ''),
      newQuery: !query.expr,
      app: app ?? '',
    });
    setNaturalLanguageSelected(!naturalLanguage);
  };

  const onShowExplainChange = (e: SyntheticEvent<HTMLInputElement>) => {
    setExplain(e.currentTarget.checked);
  };

  const handleOpenQueryPatternsModal = useCallback(() => {
    reportInteraction('grafana_prometheus_open_kickstart_clicked', {
      app: app ?? '',
    });
    setQueryPatternsModalOpen(true);
  }, [app]);

  return (
    <>
      <ConfirmModal
        isOpen={parseModalOpen}
        title={t(
          'grafana-prometheus.querybuilder.prom-query-editor-selector.title-parsing-error-switch-builder',
          'Parsing error: Switch to the builder mode?'
        )}
        body={t(
          'grafana-prometheus.querybuilder.prom-query-editor-selector.body-syntax-error',
          'There is a syntax error, or the query structure cannot be visualized when switching to the builder mode. Parts of the query may be lost.'
        )}
        confirmText={t('grafana-prometheus.querybuilder.prom-query-editor-selector.confirmText-continue', 'Continue')}
        onConfirm={() => {
          setNaturalLanguageSelected(false);
          changeEditorMode(query, QueryEditorMode.Builder, onChange);
          setParseModalOpen(false);
        }}
        onDismiss={() => setParseModalOpen(false)}
      />
      <QueryPatternsModal
        isOpen={queryPatternsModalOpen}
        onClose={() => setQueryPatternsModalOpen(false)}
        query={query}
        queries={queries}
        app={app}
        onChange={onEditorChange}
        onAddQuery={onAddQuery}
      />
      <EditorHeader>
        {showAssistant && (
          <QueryWithAssistantButton
            currentQuery={query}
            queries={queries ?? [query]}
            dataSourceInstanceSettings={datasource.instanceSettings}
            datasourceApi={null}
            app={app}
          />
        )}
        {naturalLanguageOffered && naturalLanguageAvailable && (
          // The header stays the same while the mode is on, so one badge marks it before and during use.
          <Stack gap={0.5} alignItems="center">
            <Button
              variant="secondary"
              size="sm"
              icon="ai-sparkle"
              fill={naturalLanguage ? 'solid' : 'outline'}
              aria-pressed={naturalLanguage}
              onClick={onNaturalLanguageToggle}
            >
              <Trans i18nKey="grafana-prometheus.querybuilder.prom-query-editor-selector.use-natural-language">
                Use natural language
              </Trans>
            </Button>
            <FeatureBadge featureState={FeatureState.experimental} tooltip={naturalLanguageExperimentalTooltip()} />
          </Stack>
        )}
        {!naturalLanguage && !query.expr && (
          <Button
            data-testid={selectors.components.QueryBuilder.queryPatterns}
            variant="secondary"
            size="sm"
            onClick={handleOpenQueryPatternsModal}
          >
            <Trans i18nKey="grafana-prometheus.querybuilder.prom-query-editor-selector.kick-start-your-query">
              Kick start your query
            </Trans>
          </Button>
        )}
        {/* Explain annotates the builder and code editors; the natural language mode has neither. */}
        {!naturalLanguage && (
          <div data-testid={selectors.components.DataSource.Prometheus.queryEditor.explain}>
            <QueryHeaderSwitch
              label={t('grafana-prometheus.querybuilder.prom-query-editor-selector.label-explain', 'Explain')}
              value={explain}
              onChange={onShowExplainChange}
            />
          </div>
        )}
        <FlexItem grow={1} />
        {app !== CoreApp.Explore && app !== CoreApp.Correlations && (
          <Button
            variant={dataIsStale ? 'primary' : 'secondary'}
            size="sm"
            onClick={onRunQuery}
            icon={data?.state === LoadingState.Loading ? 'spinner' : undefined}
            disabled={data?.state === LoadingState.Loading}
          >
            <Trans i18nKey="grafana-prometheus.querybuilder.prom-query-editor-selector.run-queries">Run queries</Trans>
          </Button>
        )}
        <div data-testid={selectors.components.DataSource.Prometheus.queryEditor.editorToggle}>
          <QueryEditorModeToggle
            mode={naturalLanguage ? NATURAL_LANGUAGE_MODE : editorMode}
            onChange={onEditorModeChange}
            naturalLanguage={naturalLanguageOffered && naturalLanguageAvailable}
          />
        </div>
      </EditorHeader>
      <Space v={0.5} />
      <EditorRows>
        {NaturalLanguageQuery && naturalLanguageOffered && (
          // While off it renders nothing and only reports whether the mode is available; hiding the
          // row rather than unmounting it keeps the component and its state.
          <div className={naturalLanguage ? styles.naturalLanguageRow : styles.hidden}>
            <NaturalLanguageQuery
              active={naturalLanguage}
              onAvailabilityChange={onNaturalLanguageAvailabilityChange}
              datasource={{ uid: datasource.uid, type: datasource.type, name: datasource.name }}
              refId={query.refId}
              naturalLanguage={query.naturalLanguage}
              onChange={onNaturalLanguageChange}
              onRunQuery={onNaturalLanguageRunQuery}
            />
          </div>
        )}
        {!naturalLanguage && editorMode === QueryEditorMode.Code && (
          <PromQueryCodeEditor {...props} query={query} showExplain={explain} onChange={onEditorChange} />
        )}
        {!naturalLanguage && editorMode === QueryEditorMode.Builder && (
          <PromQueryBuilderContainer
            query={query}
            datasource={props.datasource}
            onChange={onEditorChange}
            onRunQuery={props.onRunQuery}
            data={data}
            showExplain={explain}
          />
        )}
        <PromQueryBuilderOptions query={query} app={props.app} onChange={onChange} onRunQuery={onRunQuery} />
      </EditorRows>
    </>
  );
});

PromQueryEditorSelector.displayName = 'PromQueryEditorSelector';

// The same treatment as the builder's rows, so the mode reads as a peer of Options below it.
const getStyles = (theme: GrafanaTheme2) => ({
  naturalLanguageRow: css({
    padding: theme.spacing(1),
    backgroundColor: theme.colors.background.secondary,
    borderRadius: theme.shape.radius.default,
  }),
  hidden: css({
    display: 'none',
  }),
});
