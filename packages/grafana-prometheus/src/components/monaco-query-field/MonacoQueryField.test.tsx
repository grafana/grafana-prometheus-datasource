import { act, render } from '@testing-library/react';

import { type GrafanaTheme2, type TimeRange } from '@grafana/data';
import { type Monaco, type MonacoEditor } from '@grafana/ui';

import { type PrometheusDatasource } from '../../datasource';
import { type PrometheusLanguageProviderInterface } from '../../language_provider';
import { type QueryEditorCoauthoringRegistrationV1 } from '../../query_coauthoring/internalCoauthoringContract';
import { type PromQuery } from '../../types';
import MonacoQueryField from './MonacoQueryField';
import { DataProvider } from './monaco-completion-provider/data_provider';
import { usePrometheusQueryCoauthoring } from './usePrometheusQueryCoauthoring';

let mockMonacoOnMount: ((editor: MonacoEditor, monaco: Monaco) => void) | undefined;
let mockTheme: GrafanaTheme2;

jest.mock('@grafana/ui', () => ({
  ...jest.requireActual('@grafana/ui'),
  ReactMonacoEditor: (props: { onMount: (editor: MonacoEditor, monaco: Monaco) => void }) => {
    mockMonacoOnMount = props.onMount;
    return null;
  },
  useTheme2: () => mockTheme,
}));

jest.mock('./usePrometheusQueryCoauthoring', () => ({
  usePrometheusQueryCoauthoring: jest.fn(),
}));

const lightTheme = {
  colors: {
    action: { hover: '#eee', selected: '#ddd' },
    background: { secondary: '#fff' },
    border: { weak: '#ccc' },
    primary: { border: '#00f', text: '#00f' },
    text: { primary: '#111', secondary: '#555' },
  },
  components: {
    input: { borderColor: '#aaa' },
    height: { md: 4 },
  },
  shape: { radius: { default: '2px' } },
  shadows: { z3: '0 1px 3px #000' },
  spacing: (...values: number[]) => values.map((value) => `${value * 8}px`).join(' '),
  typography: {
    bodySmall: { fontSize: '12px', lineHeight: 1.4 },
    fontFamilyMonospace: 'monospace',
  },
  zIndex: { portal: 1000 },
} as unknown as GrafanaTheme2;

function createEditorHarness() {
  const completionDispose = jest.fn();
  const editor = {
    addCommand: jest.fn(),
    createContextKey: jest.fn(() => ({ set: jest.fn() })),
    getContentHeight: jest.fn(() => 20),
    getModel: jest.fn(() => null),
    getValue: jest.fn(() => 'up'),
    hasTextFocus: jest.fn(() => false),
    layout: jest.fn(),
    onDidBlurEditorText: jest.fn(),
    onDidBlurEditorWidget: jest.fn(),
    onDidContentSizeChange: jest.fn(),
    onDidFocusEditorText: jest.fn(),
    trigger: jest.fn(),
  } as unknown as MonacoEditor;
  const monaco = {
    editor: { addKeybindingRule: jest.fn() },
    KeyCode: { Enter: 3, KeyF: 4, KeyK: 5 },
    KeyMod: { CtrlCmd: 1, Shift: 2 },
    languages: { registerCompletionItemProvider: jest.fn(() => ({ dispose: completionDispose })) },
  } as unknown as Monaco;

  return { completionDispose, editor, monaco };
}

function createProps(
  unstable_queryEditorCoauthoringV1: QueryEditorCoauthoringRegistrationV1<PromQuery> | undefined,
  createQueryForCoauthoring: ((value: string) => PromQuery) | undefined
) {
  const languageProvider = {
    queryLabelKeys: jest.fn(async () => []),
    queryLabelValues: jest.fn(async () => []),
    queryMetricsMetadata: jest.fn(async () => ({})),
    retrieveMetricsMetadata: jest.fn(() => ({ existing_metric: { type: 'gauge' } })),
  } as unknown as PrometheusLanguageProviderInterface;

  return {
    createQueryForCoauthoring,
    datasource: { interpolateString: (value: string) => value } as unknown as PrometheusDatasource,
    history: [],
    initialValue: 'up',
    languageProvider,
    onBlur: jest.fn(),
    onRunQuery: jest.fn(),
    placeholder: '',
    unstable_queryEditorCoauthoringV1,
    timeRange: {} as TimeRange,
  };
}

describe('MonacoQueryField query coauthoring wiring', () => {
  beforeEach(() => {
    mockMonacoOnMount = undefined;
    mockTheme = lightTheme;
    jest.mocked(usePrometheusQueryCoauthoring).mockReset();
  });

  it('attaches coauthoring when Monaco mounts and preserves editor cleanup', () => {
    const attachCoauthoring = jest.fn();
    const dataProviderDispose = jest.spyOn(DataProvider.prototype, 'dispose');
    jest.mocked(usePrometheusQueryCoauthoring).mockReturnValue(attachCoauthoring);
    const createQueryForCoauthoring = (value: string): PromQuery => ({ expr: value, refId: 'A' });
    const registrar = { register: jest.fn(() => jest.fn()) };
    const props = createProps(registrar, createQueryForCoauthoring);
    const { unmount } = render(<MonacoQueryField {...props} />);
    const { completionDispose, editor, monaco } = createEditorHarness();

    if (!mockMonacoOnMount) {
      throw new Error('Expected ReactMonacoEditor to provide onMount');
    }
    act(() => mockMonacoOnMount?.(editor, monaco));
    expect(attachCoauthoring).toHaveBeenCalledWith(editor, monaco);
    expect(usePrometheusQueryCoauthoring).toHaveBeenCalledWith(
      expect.objectContaining({
        createQuery: createQueryForCoauthoring,
        externalQuery: 'up',
        registrar,
      })
    );

    unmount();
    expect(completionDispose).toHaveBeenCalledTimes(1);
    expect(dataProviderDispose).toHaveBeenCalledTimes(1);
    dataProviderDispose.mockRestore();
  });

  it('registers an insertion target with the host once Monaco mounts', () => {
    jest.mocked(usePrometheusQueryCoauthoring).mockReturnValue(jest.fn());
    const unregister = jest.fn();
    const insertionRegistrar = { register: jest.fn(() => unregister) };
    const props = { ...createProps(undefined, undefined), unstable_queryEditorInsertionV1: insertionRegistrar };
    const { unmount } = render(<MonacoQueryField {...props} />);
    const { editor, monaco } = createEditorHarness();

    expect(insertionRegistrar.register).not.toHaveBeenCalled();
    act(() => mockMonacoOnMount?.(editor, monaco));
    expect(insertionRegistrar.register).toHaveBeenCalledWith({
      getSelection: expect.any(Function),
      replaceRange: expect.any(Function),
    });

    unmount();
    expect(unregister).toHaveBeenCalledTimes(1);
  });
});

describe('MonacoQueryField query commit', () => {
  beforeEach(() => {
    mockMonacoOnMount = undefined;
    mockTheme = lightTheme;
    jest.mocked(usePrometheusQueryCoauthoring).mockReturnValue(jest.fn());
  });

  function mountEditor() {
    const props = createProps(undefined, undefined);
    render(<MonacoQueryField {...props} />);
    const { editor, monaco } = createEditorHarness();
    act(() => mockMonacoOnMount?.(editor, monaco));
    const [onTextBlur] = jest.mocked(editor.onDidBlurEditorText).mock.calls[0];
    const [onWidgetBlur] = jest.mocked(editor.onDidBlurEditorWidget).mock.calls[0];
    return { onBlur: props.onBlur, onTextBlur, onWidgetBlur };
  }

  // Monaco fires the widget blur from a timer, so a control that a tap reaches first would read the query
  // from before the edit. The text blur arrives straight away.
  it('commits the query when the editor text loses focus, and not again on the widget blur', () => {
    const { onBlur, onTextBlur, onWidgetBlur } = mountEditor();

    onTextBlur();
    expect(onBlur).toHaveBeenCalledTimes(1);
    expect(onBlur).toHaveBeenCalledWith('up');

    onWidgetBlur();
    expect(onBlur).toHaveBeenCalledTimes(1);
  });

  it('commits the query on the widget blur when the text blur did not fire', () => {
    const { onBlur, onWidgetBlur } = mountEditor();

    onWidgetBlur();
    expect(onBlur).toHaveBeenCalledTimes(1);
    expect(onBlur).toHaveBeenCalledWith('up');
  });
});
