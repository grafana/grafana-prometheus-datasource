// Core Grafana history https://github.com/grafana/grafana/blob/v11.0.0-preview/public/app/plugins/datasource/prometheus/components/monaco-query-field/MonacoQueryField.tsx
import { css } from '@emotion/css';
import { parser } from '@prometheus-io/lezer-promql';
import { promLanguageDefinition } from 'monaco-promql';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLatest } from 'react-use';
import { v4 as uuidv4 } from 'uuid';

import { type GrafanaTheme2 } from '@grafana/data';
import { selectors } from '@grafana/e2e-selectors';
import { type Monaco, type monacoTypes, ReactMonacoEditor, useTheme2 } from '@grafana/ui';

import { type Props } from './MonacoQueryFieldProps';
import { getOverrideServices } from './getOverrideServices';
import { DataProvider } from './monaco-completion-provider/data_provider';
import { getCompletionProvider, getSuggestOptions } from './monaco-completion-provider/monaco-completion-provider';
import { installSuggestSelectionPreserver, refreshOpenSuggestions } from './monaco-completion-provider/suggest_refresh';
import { placeHolderScopedVars, validateQuery } from './monaco-completion-provider/validation';
import { language, languageConfiguration } from './promql';
import { usePrometheusQueryCoauthoring } from './usePrometheusQueryCoauthoring';
import { useQueryEditorInsertion } from './useQueryEditorInsertion';

// How long (ms) the manual-trigger flag stays set after a Ctrl/Cmd+Space, so the
// completion provider can distinguish an explicit request from typing-driven triggers.
const MANUAL_TRIGGER_RESET_MS = 300;

const options: monacoTypes.editor.IStandaloneEditorConstructionOptions = {
  codeLens: false,
  contextmenu: false,
  // we need `fixedOverflowWidgets` because otherwise in grafana-dashboards
  // the popup is clipped by the panel-visualizations.
  fixedOverflowWidgets: true,
  folding: false,
  fontSize: 14,
  lineDecorationsWidth: 8, // used as "padding-left"
  lineNumbers: 'off',
  minimap: { enabled: false },
  overviewRulerBorder: false,
  overviewRulerLanes: 0,
  padding: {
    // these numbers were picked so that visually this matches the previous version
    // of the query-editor the best
    top: 2,
    bottom: 3,
  },
  renderLineHighlight: 'none',
  scrollbar: {
    vertical: 'hidden',
    verticalScrollbarSize: 8, // used as "padding-right"
    horizontal: 'hidden',
    horizontalScrollbarSize: 0,
    alwaysConsumeMouseWheel: false,
  },
  scrollBeyondLastLine: false,
  suggest: getSuggestOptions(),
  suggestFontSize: 12,
  wordWrap: 'on',
  quickSuggestionsDelay: 250,
};

// this number was chosen by testing various values. it might be necessary
// because of the width of the border, not sure.
//it needs to do 2 things:
// 1. when the editor is single-line, it should make the editor height be visually correct
// 2. when the editor is multi-line, the editor should not be "scrollable" (meaning,
//    you do a scroll-movement in the editor, and it will scroll the content by a couple pixels
//    up & down. this we want to avoid)
const EDITOR_HEIGHT_OFFSET = 2;

const PROMQL_LANG_ID = promLanguageDefinition.id;

// we must only run the promql-setup code once
let PROMQL_SETUP_STARTED = false;

function ensurePromQL(monaco: Monaco) {
  if (PROMQL_SETUP_STARTED === false) {
    PROMQL_SETUP_STARTED = true;
    const { aliases, extensions, mimetypes } = promLanguageDefinition;
    monaco.languages.register({ id: PROMQL_LANG_ID, aliases, extensions, mimetypes });

    // @ts-ignore
    monaco.languages.setMonarchTokensProvider(PROMQL_LANG_ID, language);
    // @ts-ignore
    monaco.languages.setLanguageConfiguration(PROMQL_LANG_ID, languageConfiguration);
  }
}

const getStyles = (theme: GrafanaTheme2, placeholder: string) => {
  return {
    container: css({
      borderRadius: theme.shape.radius.default,
      border: `1px solid ${theme.components.input.borderColor}`,
      display: 'flex',
      flexDirection: 'row',
      justifyContent: 'start',
      alignItems: 'center',
      height: '100%',
      minHeight: theme.spacing(theme.components.height.md),
      overflow: 'hidden',
      // centre the editor when minHeight is taller than its content
      '& > section': {
        alignItems: 'center',
      },
    }),
    placeholder: css({
      '::after': {
        content: `'${placeholder}'`,
        fontFamily: theme.typography.fontFamilyMonospace,
        opacity: 0.6,
      },
    }),
    coauthoringPortal: css({
      zIndex: theme.zIndex.portal,
    }),
  };
};

const MonacoQueryField = (props: Props) => {
  const [id] = useState(() => uuidv4());

  // we need only one instance of `overrideServices` during the lifetime of the react component
  const overrideServicesRef = useRef(getOverrideServices());
  const containerRef = useRef<HTMLDivElement>(null);
  const {
    languageProvider,
    history,
    onBlur,
    onRunQuery,
    initialValue,
    placeholder,
    datasource,
    timeRange,
    createQueryForCoauthoring,
    unstable_queryEditorCoauthoringV1,
    unstable_queryEditorInsertionV1,
  } = props;

  const lpRef = useLatest(languageProvider);
  const historyRef = useLatest(history);
  const onRunQueryRef = useLatest(onRunQuery);
  const onBlurRef = useLatest(onBlur);
  const autocompleteDisposeFun = useRef<(() => void) | null>(null);

  const theme = useTheme2();
  const styles = useMemo(() => getStyles(theme, placeholder), [placeholder, theme]);
  const attachCoauthoring = usePrometheusQueryCoauthoring({
    createQuery: createQueryForCoauthoring,
    datasource,
    externalQuery: initialValue,
    languageProvider,
    onManualQueryChange: onBlur,
    portalClassName: styles.coauthoringPortal,
    registrar: unstable_queryEditorCoauthoringV1,
    timeRange,
    widgetId: `prometheus-query-coauthoring-${id}`,
  });
  const attachInsertion = useQueryEditorInsertion({
    registrar: unstable_queryEditorInsertionV1,
    onCommit: onBlur,
  });

  useEffect(() => {
    // when we unmount, we unregister the autocomplete-function, if it was registered
    return () => {
      autocompleteDisposeFun.current?.();
    };
  }, []);

  return (
    <div
      data-testid={selectors.components.QueryField.container}
      className={styles.container}
      // NOTE: we will be setting inline-style-width/height on this element
      ref={containerRef}
    >
      <ReactMonacoEditor
        // see https://github.com/suren-atoyan/monaco-react/issues/365
        saveViewState
        overrideServices={overrideServicesRef.current}
        options={options}
        language="promql"
        value={initialValue}
        beforeMount={(monaco) => {
          ensurePromQL(monaco);
        }}
        onMount={(editor, monaco) => {
          attachCoauthoring(editor, monaco);
          attachInsertion(editor);

          const isEditorFocused = editor.createContextKey<boolean>('isEditorFocused' + id, false);
          // Monaco reports the blur of the editor widget from a timer. A tap fires mousedown, mouseup and click
          // in one go, so the tapped control would handle its click first and read the query from before the
          // edit. The blur of the editor text arrives straight away, so the query is committed then, and the
          // widget blur commits only a value that the text blur didn't.
          let committedValue: string | undefined;
          const commit = () => {
            const value = editor.getValue();
            if (value !== committedValue) {
              committedValue = value;
              onBlurRef.current(value);
            }
          };
          editor.onDidBlurEditorText(commit);
          editor.onDidBlurEditorWidget(() => {
            isEditorFocused.set(false);
            commit();
            committedValue = undefined;
          });
          editor.onDidFocusEditorText(() => {
            isEditorFocused.set(true);
          });
          const dataProvider = new DataProvider({
            historyProvider: historyRef.current,
            languageProvider: lpRef.current,
          });

          // Create completion provider with state for Ctrl+Space detection.
          // Later search batches retrigger this open session; the preserver puts
          // the highlight back on the row that was already focused.
          const suggestSelection = installSuggestSelectionPreserver(editor);
          const { provider: completionProvider, state: completionState } = getCompletionProvider(
            monaco,
            dataProvider,
            timeRange,
            () => {
              refreshOpenSuggestions(editor);
            }
          );

          // completion-providers in monaco are not registered directly to editor-instances,
          // they are registered to languages. this makes it hard for us to have
          // separate completion-providers for every query-field-instance
          // (but we need that, because they might connect to different datasources).
          // the trick we do is, we wrap the callback in a "proxy",
          // and in the proxy, the first thing is, we check if we are called from
          // "our editor instance", and if not, we just return nothing. if yes,
          // we call the completion-provider.
          const filteringCompletionProvider: monacoTypes.languages.CompletionItemProvider = {
            ...completionProvider,
            provideCompletionItems: (model, position, context, token) => {
              // if the model-id does not match, then this call is from a different editor-instance,
              // not "our instance", so return nothing
              if (editor.getModel()?.id !== model.id) {
                return { suggestions: [] };
              }
              return completionProvider.provideCompletionItems(model, position, context, token);
            },
          };

          const { dispose } = monaco.languages.registerCompletionItemProvider(
            PROMQL_LANG_ID,
            filteringCompletionProvider
          );

          const handleKeyDown = (event: KeyboardEvent) => {
            if ((event.ctrlKey || event.metaKey) && event.code === 'Space') {
              // Only handle if this editor is focused
              if (editor.hasTextFocus()) {
                event.preventDefault();
                event.stopPropagation();

                completionState.isManualTriggerRequested = true;
                editor.trigger('keyboard', 'editor.action.triggerSuggest', {});
                setTimeout(() => {
                  completionState.isManualTriggerRequested = false;
                }, MANUAL_TRIGGER_RESET_MS);
              }
            }
          };

          // Add global listener
          document.addEventListener('keydown', handleKeyDown, true);

          // Combine cleanup functions
          autocompleteDisposeFun.current = () => {
            document.removeEventListener('keydown', handleKeyDown, true);
            suggestSelection.dispose();
            dataProvider.dispose();
            dispose();
          };

          // this code makes the editor resize itself so that the content fits
          // (it will grow taller when necessary)
          // FIXME: maybe move this functionality into CodeEditor, like:
          // <CodeEditor resizingMode="single-line"/>
          const updateElementHeight = () => {
            const containerDiv = containerRef.current;
            if (containerDiv !== null) {
              const pixelHeight = editor.getContentHeight();
              containerDiv.style.height = `${pixelHeight + EDITOR_HEIGHT_OFFSET}px`;
              containerDiv.style.width = '100%';
              const pixelWidth = containerDiv.clientWidth;
              editor.layout({ width: pixelWidth, height: pixelHeight });
            }
          };

          editor.onDidContentSizeChange(updateElementHeight);
          updateElementHeight();

          // handle: shift + enter
          // FIXME: maybe move this functionality into CodeEditor?
          editor.addCommand(
            monaco.KeyMod.Shift | monaco.KeyCode.Enter,
            () => {
              onRunQueryRef.current(editor.getValue());
            },
            'isEditorFocused' + id
          );

          // Fixes Monaco capturing the search key binding and displaying a useless search box within the Editor.
          // See https://github.com/grafana/grafana/issues/85850
          monaco.editor.addKeybindingRule({
            keybinding: monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyF,
            command: null,
          });

          // Something in this configuration of monaco doesn't bubble up [mod]+K,
          // which the command palette uses. Pass the event out of monaco manually
          editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, function () {
            global.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }));
          });

          if (placeholder) {
            const placeholderDecorators = [
              {
                range: new monaco.Range(1, 1, 1, 1),
                options: {
                  className: styles.placeholder,
                  isWholeLine: true,
                },
              },
            ];

            let decorators: string[] = [];

            const checkDecorators: () => void = () => {
              const model = editor.getModel();

              if (!model) {
                return;
              }

              const newDecorators = model.getValueLength() === 0 ? placeholderDecorators : [];
              decorators = model.deltaDecorations(decorators, newDecorators);
            };

            checkDecorators();
            editor.onDidChangeModelContent(checkDecorators);

            editor.onDidChangeModelContent((e) => {
              const model = editor.getModel();
              if (!model) {
                return;
              }
              const query = model.getValue();
              const { errors, warnings } = validateQuery(
                query,
                datasource.interpolateString(query, placeHolderScopedVars),
                model.getLinesContent(),
                parser
              );

              const errorMarkers = errors.map(({ issue, ...boundary }) => {
                return {
                  message: `${issue ? `Error parsing "${issue}"` : 'Parse error'}. The query appears to be incorrect and could fail to be executed.`,
                  severity: monaco.MarkerSeverity.Error,
                  ...boundary,
                };
              });

              const warningMarkers = warnings.map(({ issue, ...boundary }) => {
                return {
                  message: `Warning: ${issue}`,
                  severity: monaco.MarkerSeverity.Warning,
                  ...boundary,
                };
              });

              monaco.editor.setModelMarkers(model, 'owner', [...errorMarkers, ...warningMarkers]);
            });
          }
        }}
      />
    </div>
  );
};

// we will lazy-load this module using React.lazy,
// and that only supports default-exports,
// so we have to default-export this, even if
// it is against the style-guidelines.

export default MonacoQueryField;
