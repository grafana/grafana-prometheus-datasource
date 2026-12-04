// Core Grafana history https://github.com/grafana/grafana/blob/v11.0.0-preview/public/app/plugins/datasource/prometheus/querybuilder/components/PromQueryEditorSelector.test.tsx
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cloneDeep, defaultsDeep } from 'lodash';
import { useEffect } from 'react';

import { CoreApp, type PluginMeta, PluginType } from '@grafana/data';
import { config, usePluginComponent } from '@grafana/runtime';

import { type PromQueryEditorProps } from '../../components/types';
import { PrometheusDatasource } from '../../datasource';
import { type PrometheusLanguageProviderInterface } from '../../language_provider';
import { EmptyLanguageProviderMock } from '../../language_provider.mock';
import { type PromQuery } from '../../types';
import { type NaturalLanguageQueryProps } from '../shared/naturalLanguage';
import { QueryEditorMode } from '../shared/types';

import { EXPLAIN_LABEL_FILTER_CONTENT } from './PromQueryBuilderExplained';
import { PromQueryEditorSelector } from './PromQueryEditorSelector';

// We need to mock this because it seems jest has problem importing monaco in tests
let mockCodeFieldOnChange: ((value: string) => void) | undefined;
jest.mock('../../components/monaco-query-field/MonacoQueryFieldWrapper', () => {
  return {
    MonacoQueryFieldWrapper: (props: { onChange: (value: string) => void }) => {
      mockCodeFieldOnChange = props.onChange;
      return 'MonacoQueryFieldWrapper';
    },
  };
});

jest.mock('@grafana/runtime', () => {
  return {
    ...jest.requireActual('@grafana/runtime'),
    reportInteraction: jest.fn(),
    usePluginComponent: jest.fn(() => ({ component: null, isLoading: false })),
  };
});

jest.mock('@grafana/assistant', () => ({
  QueryWithAssistantButton: () => <div data-testid="query-with-assistant-button" />,
}));

const defaultQuery = {
  refId: 'A',
  expr: 'metric{label1="foo", label2="bar"}',
};

const defaultMeta: PluginMeta = {
  id: '',
  name: '',
  type: PluginType.datasource,
  info: {
    author: {
      name: 'tester',
    },
    description: 'testing',
    links: [],
    logos: {
      large: '',
      small: '',
    },
    screenshots: [],
    updated: '',
    version: '',
  },
  module: '',
  baseUrl: '',
};

const getDefaultDatasource = (jsonDataOverrides = {}) =>
  new PrometheusDatasource(
    {
      uid: '',
      type: 'prometheus',
      name: 'prom-test',
      access: 'proxy',
      url: '',
      jsonData: jsonDataOverrides,
      meta: defaultMeta,
      readOnly: false,
    },
    undefined,
    new EmptyLanguageProviderMock() as unknown as PrometheusLanguageProviderInterface
  );

const defaultProps = {
  datasource: getDefaultDatasource(),
  query: defaultQuery,
  onRunQuery: () => {},
  onChange: () => {},
};

describe('PromQueryEditorSelector', () => {
  beforeEach(() => {
    config.featureToggles.queryWithAssistant = true;
  });

  it('shows the assistant button when feature toggle is enabled and app is Explore', async () => {
    renderWithProps({}, { app: CoreApp.Explore });
    expect(await screen.findByTestId('query-with-assistant-button')).toBeInTheDocument();
  });

  it('shows the assistant button when feature toggle is enabled and app is Dashboard', async () => {
    renderWithProps({}, { app: CoreApp.Dashboard });
    expect(await screen.findByTestId('query-with-assistant-button')).toBeInTheDocument();
  });

  it('shows the assistant button when feature toggle is enabled and app is PanelEditor', async () => {
    renderWithProps({}, { app: CoreApp.PanelEditor });
    expect(await screen.findByTestId('query-with-assistant-button')).toBeInTheDocument();
  });

  it('does not show the assistant button for UnifiedAlerting', async () => {
    renderWithProps({}, { app: CoreApp.UnifiedAlerting });
    expect(screen.queryByTestId('query-with-assistant-button')).not.toBeInTheDocument();
  });

  it('does not show the assistant button when feature toggle is disabled', async () => {
    config.featureToggles.queryWithAssistant = false;
    renderWithProps({}, { app: CoreApp.Explore });
    expect(screen.queryByTestId('query-with-assistant-button')).not.toBeInTheDocument();
  });

  it('shows code editor if expr and nothing else', async () => {
    // We opt for showing code editor for queries created before this feature was added
    render(<PromQueryEditorSelector {...defaultProps} />);
    await expectCodeEditor();
  });

  it('shows code editor if no expr and nothing else since defaultEditor is code', async () => {
    renderWithDatasourceDefaultEditorMode(QueryEditorMode.Code);
    await expectCodeEditor();
  });

  it('shows builder if no expr and nothing else since defaultEditor is builder', async () => {
    renderWithDatasourceDefaultEditorMode(QueryEditorMode.Builder);
    await expectBuilder();
  });

  it('shows code editor when code mode is set', async () => {
    renderWithMode(QueryEditorMode.Code);
    await expectCodeEditor();
  });

  it('shows builder when builder mode is set', async () => {
    renderWithMode(QueryEditorMode.Builder);
    await expectBuilder();
  });

  it('shows Run Queries button in Dashboards', async () => {
    renderWithProps({}, { app: CoreApp.Dashboard });
    await expectRunQueriesButton();
  });

  it('hides Run Queries button in Explore', async () => {
    renderWithProps({}, { app: CoreApp.Explore });
    await expectCodeEditor();
    expectNoRunQueriesButton();
  });

  it('hides Run Queries button in Correlations Page', async () => {
    renderWithProps({}, { app: CoreApp.Correlations });
    await expectCodeEditor();
    expectNoRunQueriesButton();
  });

  it('changes to builder mode', async () => {
    const { onChange } = renderWithMode(QueryEditorMode.Code);
    await switchToMode(QueryEditorMode.Builder);
    expect(onChange).toHaveBeenCalledWith({
      refId: 'A',
      expr: defaultQuery.expr,
      range: true,
      editorMode: QueryEditorMode.Builder,
    });
  });

  it('Should show raw query', async () => {
    renderWithProps({
      editorMode: QueryEditorMode.Builder,
      expr: 'my_metric',
    });
    expect(screen.getByLabelText('selector').textContent).toBe('my_metric');
  });

  it('Can enable explain', async () => {
    renderWithMode(QueryEditorMode.Builder);
    expect(screen.queryByText(EXPLAIN_LABEL_FILTER_CONTENT)).not.toBeInTheDocument();
    await userEvent.click(screen.getByLabelText('Explain'));
    expect(await screen.findByText(EXPLAIN_LABEL_FILTER_CONTENT)).toBeInTheDocument();
  });

  it('changes to code mode', async () => {
    const { onChange } = renderWithMode(QueryEditorMode.Builder);
    await switchToMode(QueryEditorMode.Code);
    expect(onChange).toHaveBeenCalledWith({
      refId: 'A',
      expr: defaultQuery.expr,
      range: true,
      editorMode: QueryEditorMode.Code,
    });
  });

  it('parses query when changing to builder mode', async () => {
    const { rerender } = renderWithProps({
      refId: 'A',
      expr: 'rate(test_metric{instance="host.docker.internal:3000"}[$__interval])',
      editorMode: QueryEditorMode.Code,
    });
    await switchToMode(QueryEditorMode.Builder);
    rerender(
      <PromQueryEditorSelector
        {...defaultProps}
        query={{
          refId: 'A',
          expr: 'rate(test_metric{instance="host.docker.internal:3000"}[$__interval])',
          editorMode: QueryEditorMode.Builder,
        }}
      />
    );

    await screen.queryAllByText('test_metric');
    expect(screen.getByText('host.docker.internal:3000')).toBeInTheDocument();
    expect(screen.getByText('Rate')).toBeInTheDocument();
    expect(screen.getByText('$__interval')).toBeInTheDocument();
  });
});

describe('PromQueryEditorSelector natural language mode', () => {
  const NL_BUTTON = 'Use natural language';
  let latestProps: NaturalLanguageQueryProps | undefined;
  let available = true;

  function NaturalLanguageQueryStub(props: NaturalLanguageQueryProps) {
    latestProps = props;
    const { onAvailabilityChange } = props;
    useEffect(() => onAvailabilityChange(available), [onAvailabilityChange]);
    return props.active ? <div>natural language editor</div> : null;
  }

  beforeEach(() => {
    latestProps = undefined;
    available = true;
    jest
      .mocked(usePluginComponent<NaturalLanguageQueryProps>)
      .mockReturnValue({ component: NaturalLanguageQueryStub, isLoading: false });
  });

  afterEach(() => {
    jest.mocked(usePluginComponent).mockReturnValue({ component: null, isLoading: false });
  });

  it('offers the mode in Explore when the component reports itself available', async () => {
    renderWithProps({}, { app: CoreApp.Explore });
    expect(await screen.findByRole('button', { name: NL_BUTTON })).toBeInTheDocument();
    await expectCodeEditor();
  });

  it('does not offer the mode when the component reports itself unavailable', async () => {
    available = false;
    renderWithProps({}, { app: CoreApp.Explore });
    await expectCodeEditor();
    expect(screen.queryByRole('button', { name: NL_BUTTON })).not.toBeInTheDocument();
  });

  it('does not offer the mode outside Explore', async () => {
    renderWithProps({}, { app: CoreApp.Dashboard });
    await expectCodeEditor();
    expect(screen.queryByRole('button', { name: NL_BUTTON })).not.toBeInTheDocument();
  });

  it('does not offer the mode without the component', async () => {
    jest.mocked(usePluginComponent).mockReturnValue({ component: null, isLoading: false });
    renderWithProps({}, { app: CoreApp.Explore });
    await expectCodeEditor();
    expect(screen.queryByRole('button', { name: NL_BUTTON })).not.toBeInTheDocument();
  });

  it('replaces the code editor while selected and stores a code-mode query', async () => {
    const { onChange } = renderWithProps({ editorMode: QueryEditorMode.Builder }, { app: CoreApp.Explore });
    await userEvent.click(await screen.findByRole('button', { name: NL_BUTTON }));
    expect(await screen.findByText('natural language editor')).toBeInTheDocument();
    expect(screen.queryByText('Metric')).not.toBeInTheDocument();
    // The mode finds the query in Explore's URL state by its refId to set the pane's time range.
    expect(latestProps?.refId).toBe('A');

    act(() =>
      latestProps?.onChange({
        naturalLanguage: 'rate of requests by code',
        expr: 'sum by (code) (rate(http_requests_total[$__rate_interval]))',
        legendFormat: '{{code}}',
      })
    );
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        editorMode: QueryEditorMode.Code,
        expr: 'sum by (code) (rate(http_requests_total[$__rate_interval]))',
        legendFormat: '{{code}}',
        naturalLanguage: 'rate of requests by code',
      })
    );
  });

  it('keeps the expression while no metric matches the text', async () => {
    const { onChange } = renderWithProps({}, { app: CoreApp.Explore });
    await userEvent.click(await screen.findByRole('button', { name: NL_BUTTON }));

    act(() => latestProps?.onChange({ naturalLanguage: 'zzz' }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ expr: defaultQuery.expr, naturalLanguage: 'zzz', editorMode: QueryEditorMode.Code })
    );
  });

  it('leaves the mode from the button or the Builder and Code toggle', async () => {
    renderWithProps({}, { app: CoreApp.Explore });
    const button = await screen.findByRole('button', { name: NL_BUTTON });
    await userEvent.click(button);
    expect(await screen.findByText('natural language editor')).toBeInTheDocument();
    await userEvent.click(button);
    await expectCodeEditor();

    await userEvent.click(button);
    expect(await screen.findByText('natural language editor')).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText('Code'));
    await expectCodeEditor();
  });

  it('hides Explain while the mode is on', async () => {
    renderWithProps({}, { app: CoreApp.Explore });
    expect(await screen.findByLabelText('Explain')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: NL_BUTTON }));
    expect(await screen.findByText('natural language editor')).toBeInTheDocument();
    expect(screen.queryByLabelText('Explain')).not.toBeInTheDocument();
  });

  it('keeps the legend when an update has no legend format', async () => {
    const { onChange } = renderWithProps({ legendFormat: '__auto' }, { app: CoreApp.Explore });
    await userEvent.click(await screen.findByRole('button', { name: NL_BUTTON }));
    act(() => latestProps?.onChange({ naturalLanguage: 'cpu', expr: 'rate(cpu_seconds_total[5m])' }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ expr: 'rate(cpu_seconds_total[5m])', legendFormat: '__auto' })
    );
  });

  it('ignores updates once the mode is off', async () => {
    const { onChange } = renderWithProps({}, { app: CoreApp.Explore });
    const button = await screen.findByRole('button', { name: NL_BUTTON });
    await userEvent.click(button);
    await userEvent.click(button);
    await expectCodeEditor();
    onChange.mockClear();
    act(() => latestProps?.onChange({ naturalLanguage: 'late', expr: 'up' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('stays off when the mode becomes available again', async () => {
    renderWithProps({}, { app: CoreApp.Explore });
    await userEvent.click(await screen.findByRole('button', { name: NL_BUTTON }));
    act(() => latestProps?.onAvailabilityChange(false));
    act(() => latestProps?.onAvailabilityChange(true));
    await expectCodeEditor();
    expect(screen.getByRole('button', { name: NL_BUTTON })).toBeInTheDocument();
    expect(screen.queryByText('natural language editor')).not.toBeInTheDocument();
  });

  it('forgets the text when another editor changes the expression', async () => {
    const { onChange } = renderWithProps(
      { editorMode: QueryEditorMode.Code, naturalLanguage: 'requests by code', expr: 'up' },
      { app: CoreApp.Explore }
    );
    await expectCodeEditor();
    act(() => mockCodeFieldOnChange?.('rate(up[5m])'));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ expr: 'rate(up[5m])', naturalLanguage: undefined })
    );
  });

  it('stays in the mode when switching to Builder is cancelled', async () => {
    renderWithProps({ editorMode: QueryEditorMode.Code, expr: 'rate(' }, { app: CoreApp.Explore });
    await userEvent.click(await screen.findByRole('button', { name: NL_BUTTON }));
    await userEvent.click(screen.getByLabelText('Builder'));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('natural language editor')).toBeInTheDocument();
  });

  it('does not offer the mode to other datasource types built on this package', async () => {
    const datasource = getDefaultDatasource();
    datasource.type = 'grafana-amazonprometheus-datasource';
    renderWithProps({}, { app: CoreApp.Explore, datasource });
    await expectCodeEditor();
    expect(screen.queryByRole('button', { name: NL_BUTTON })).not.toBeInTheDocument();
  });

  it('offers the mode in the Builder and Code toggle too', async () => {
    renderWithProps({}, { app: CoreApp.Explore });
    await userEvent.click(await screen.findByLabelText('Natural language'));
    expect(await screen.findByText('natural language editor')).toBeInTheDocument();
    expect(screen.getByLabelText('Natural language')).toBeChecked();
  });

  it('goes back to the code editor when the mode becomes unavailable', async () => {
    renderWithProps({}, { app: CoreApp.Explore });
    await userEvent.click(await screen.findByRole('button', { name: NL_BUTTON }));
    expect(await screen.findByText('natural language editor')).toBeInTheDocument();

    act(() => latestProps?.onAvailabilityChange(false));
    await expectCodeEditor();
    expect(screen.queryByRole('button', { name: NL_BUTTON })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Natural language')).not.toBeInTheDocument();
  });
});

function renderWithMode(mode: QueryEditorMode) {
  return renderWithProps({ editorMode: mode });
}

function renderWithDatasourceDefaultEditorMode(mode: QueryEditorMode) {
  const props = {
    ...defaultProps,
    datasource: getDefaultDatasource({
      defaultEditor: mode,
    }),
    query: {
      refId: 'B',
      expr: '',
    },
    onRunQuery: () => {},
    onChange: () => {},
  };
  render(<PromQueryEditorSelector {...props} />);
}

function renderWithProps(overrides?: Partial<PromQuery>, componentProps: Partial<PromQueryEditorProps> = {}) {
  const query = defaultsDeep(overrides ?? {}, cloneDeep(defaultQuery));
  const onChange = jest.fn();

  const allProps = { ...defaultProps, ...componentProps };
  const stuff = render(<PromQueryEditorSelector {...allProps} query={query} onChange={onChange} />);
  return { onChange, ...stuff };
}

async function expectCodeEditor() {
  expect(await screen.findByText('MonacoQueryFieldWrapper')).toBeInTheDocument();
}

async function expectBuilder() {
  expect(await screen.findByText('Metric')).toBeInTheDocument();
}

async function expectRunQueriesButton() {
  expect(await screen.findByRole('button', { name: /run queries/i })).toBeInTheDocument();
}

function expectNoRunQueriesButton() {
  expect(screen.queryByRole('button', { name: /run queries/i })).not.toBeInTheDocument();
}

async function switchToMode(mode: QueryEditorMode) {
  const label = {
    [QueryEditorMode.Code]: /Code/,
    [QueryEditorMode.Builder]: /Builder/,
  }[mode];

  const switchEl = screen.getByLabelText(label);
  await userEvent.click(switchEl);
}
