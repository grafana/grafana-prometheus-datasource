// Core Grafana history https://github.com/grafana/grafana/blob/v11.0.0-preview/public/app/plugins/datasource/prometheus/querybuilder/components/PromQueryEditorSelector.tsx
import { isEqual } from 'lodash';
import { memo, type SyntheticEvent, useCallback, useEffect, useState } from 'react';

import { QueryWithAssistantButton } from '@grafana/assistant';
import { CoreApp, LoadingState } from '@grafana/data';
import { selectors } from '@grafana/e2e-selectors';
import { t, Trans } from '@grafana/i18n';
import { EditorHeader, EditorRows, FlexItem } from '@grafana/plugin-ui';
import { config, reportInteraction, usePluginComponent } from '@grafana/runtime';
import { Button, ConfirmModal, Space } from '@grafana/ui';

import { type PromQueryEditorProps } from '../../components/types';
import { type PromQuery } from '../../types';
import { QueryPatternsModal } from '../QueryPatternsModal';
import { promQueryEditorExplainKey, useFlag } from '../hooks/useFlag';
import { buildVisualQueryFromString } from '../parsing';
import {
  NATURAL_LANGUAGE_MODE,
  NATURAL_LANGUAGE_QUERY_COMPONENT_ID,
  type NaturalLanguageQueryProps,
  type NaturalLanguageQueryUpdate,
} from '../shared/naturalLanguage';
import { QueryEditorModeToggle } from '../shared/QueryEditorModeToggle';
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
  const { component: NaturalLanguageQuery } = usePluginComponent<NaturalLanguageQueryProps>(
    NATURAL_LANGUAGE_QUERY_COMPONENT_ID
  );
  const [naturalLanguageAvailable, setNaturalLanguageAvailable] = useState(false);
  const [naturalLanguageSelected, setNaturalLanguageSelected] = useState(false);

  const query = getQueryWithDefaults(props.query, app, defaultEditor);
  // This should be filled in from the defaults by now.
  const editorMode = query.editorMode!;

  const showAssistant =
    config.featureToggles.queryWithAssistant &&
    (app === CoreApp.Explore || app === CoreApp.Dashboard || app === CoreApp.PanelEditor);

  // Explore only for now; the component reports whether it is available, so a missing app or a disabled flag hides it.
  const naturalLanguageOffered = Boolean(NaturalLanguageQuery) && app === CoreApp.Explore;
  const naturalLanguage = naturalLanguageOffered && naturalLanguageAvailable && naturalLanguageSelected;

  const onEditorModeChange = useCallback(
    (newMetricEditorMode: QueryEditorMode) => {
      reportInteraction('user_grafana_prometheus_editor_mode_clicked', {
        newEditor: newMetricEditorMode,
        previousEditor: naturalLanguage ? NATURAL_LANGUAGE_MODE : (query.editorMode ?? ''),
        newQuery: !query.expr,
        app: app ?? '',
      });

      setNaturalLanguageSelected(false);

      if (newMetricEditorMode === QueryEditorMode.Builder) {
        const result = buildVisualQueryFromString(query.expr || '');
        // If there are errors, give user a chance to decide if they want to go to builder as that can lose some data.
        if (result.errors.length) {
          setParseModalOpen(true);
          return;
        }
      }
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

  // The query stays a code-mode query, so it runs and opens in a Grafana without the mode.
  const onNaturalLanguageChange = (update: NaturalLanguageQueryUpdate) => {
    onChangeInternal({
      ...query,
      editorMode: QueryEditorMode.Code,
      naturalLanguage: update.naturalLanguage,
      ...(update.expr === undefined ? {} : { expr: update.expr, legendFormat: update.legendFormat }),
    });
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
        onChange={onChange}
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
          <Button
            variant="secondary"
            size="sm"
            icon="ai-sparkle"
            fill={naturalLanguage ? 'solid' : 'outline'}
            aria-pressed={naturalLanguage}
            onClick={onNaturalLanguageToggle}
          >
            <Trans i18nKey="grafana-prometheus.querybuilder.prom-query-editor-selector.use-natural-language">
              Use natural language to explore
            </Trans>
          </Button>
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
        <div data-testid={selectors.components.DataSource.Prometheus.queryEditor.explain}>
          <QueryHeaderSwitch
            label={t('grafana-prometheus.querybuilder.prom-query-editor-selector.label-explain', 'Explain')}
            value={explain}
            onChange={onShowExplainChange}
          />
        </div>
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
          {/* Nothing is selected while the natural language mode is on, so picking Builder or Code leaves it. */}
          <QueryEditorModeToggle mode={naturalLanguage ? undefined : editorMode} onChange={onEditorModeChange} />
        </div>
      </EditorHeader>
      <Space v={0.5} />
      <EditorRows>
        {NaturalLanguageQuery && naturalLanguageOffered && (
          <NaturalLanguageQuery
            active={naturalLanguage}
            onAvailabilityChange={setNaturalLanguageAvailable}
            datasource={{ uid: datasource.uid, type: datasource.type, name: datasource.name }}
            refId={query.refId}
            naturalLanguage={query.naturalLanguage}
            onChange={onNaturalLanguageChange}
            onRunQuery={onRunQuery}
          />
        )}
        {!naturalLanguage && editorMode === QueryEditorMode.Code && (
          <PromQueryCodeEditor {...props} query={query} showExplain={explain} onChange={onChangeInternal} />
        )}
        {!naturalLanguage && editorMode === QueryEditorMode.Builder && (
          <PromQueryBuilderContainer
            query={query}
            datasource={props.datasource}
            onChange={onChangeInternal}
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
