import { useEffect, useState } from 'react';

import { type DataSourceSettings } from '@grafana/data';
import { t } from '@grafana/i18n';
import { InlineField, Input, SecretInput } from '@grafana/ui';

import { PROM_CONFIG_LABEL_WIDTH } from '../constants';
import { type PromOptions } from '../types';

type OAuth2SecureJsonData = {
  oauth2ClientSecret?: string;
};

type Props = {
  options: DataSourceSettings<PromOptions, OAuth2SecureJsonData>;
  onOptionsChange: (options: DataSourceSettings<PromOptions, OAuth2SecureJsonData>) => void;
};

export const OAuth2ClientCredentialsAuth = ({ options, onOptionsChange }: Props) => {
  const jsonData = options.jsonData;

  // Keep the raw Scopes text in local state while the user types. Splitting/trimming on
  // every keystroke would drop the separators as they are typed (e.g. "read, write" would
  // collapse to "readwrite"), so the text is only parsed into an array on blur.
  const [scopesText, setScopesText] = useState(() => (jsonData.oauth2Scopes ?? []).join(', '));

  // Resync local text when the stored scopes change elsewhere (e.g. the field is reset or
  // the datasource is reloaded).
  useEffect(() => {
    setScopesText((jsonData.oauth2Scopes ?? []).join(', '));
  }, [jsonData.oauth2Scopes]);

  const commitScopes = () => {
    const scopes = scopesText
      .split(',')
      .map((scope) => scope.trim())
      .filter((scope) => scope.length > 0);
    onOptionsChange({ ...options, jsonData: { ...jsonData, oauth2Scopes: scopes } });
  };

  return (
    <div className="gf-form-group">
      <InlineField
        label={t('grafana-prometheus.configuration.o-auth2-client-credentials-auth.label-client-id', 'Client ID')}
        labelWidth={PROM_CONFIG_LABEL_WIDTH}
        interactive={true}
      >
        <Input
          width={40}
          value={jsonData.oauth2ClientId ?? ''}
          onChange={(event) =>
            onOptionsChange({ ...options, jsonData: { ...jsonData, oauth2ClientId: event.currentTarget.value } })
          }
        />
      </InlineField>
      <InlineField
        label={t(
          'grafana-prometheus.configuration.o-auth2-client-credentials-auth.label-client-secret',
          'Client secret'
        )}
        labelWidth={PROM_CONFIG_LABEL_WIDTH}
        interactive={true}
      >
        <SecretInput
          width={40}
          isConfigured={Boolean(options.secureJsonFields?.oauth2ClientSecret)}
          value={options.secureJsonData?.oauth2ClientSecret ?? ''}
          onReset={() =>
            onOptionsChange({
              ...options,
              secureJsonFields: { ...options.secureJsonFields, oauth2ClientSecret: false },
              secureJsonData: { ...options.secureJsonData, oauth2ClientSecret: '' },
            })
          }
          onChange={(event) =>
            onOptionsChange({
              ...options,
              secureJsonData: { ...options.secureJsonData, oauth2ClientSecret: event.currentTarget.value },
            })
          }
        />
      </InlineField>
      <InlineField
        label={t('grafana-prometheus.configuration.o-auth2-client-credentials-auth.label-token-url', 'Token URL')}
        labelWidth={PROM_CONFIG_LABEL_WIDTH}
        interactive={true}
      >
        <Input
          width={40}
          placeholder={t(
            'grafana-prometheus.configuration.o-auth2-client-credentials-auth.placeholder-token-url',
            'https://example.com/oauth2/token'
          )}
          value={jsonData.oauth2TokenUrl ?? ''}
          onChange={(event) =>
            onOptionsChange({ ...options, jsonData: { ...jsonData, oauth2TokenUrl: event.currentTarget.value } })
          }
        />
      </InlineField>
      <InlineField
        label={t('grafana-prometheus.configuration.o-auth2-client-credentials-auth.label-scopes', 'Scopes')}
        labelWidth={PROM_CONFIG_LABEL_WIDTH}
        tooltip={t(
          'grafana-prometheus.configuration.o-auth2-client-credentials-auth.tooltip-scopes',
          'Comma-separated list of scopes to request from the token endpoint.'
        )}
        interactive={true}
      >
        <Input
          width={40}
          placeholder={t(
            'grafana-prometheus.configuration.o-auth2-client-credentials-auth.placeholder-scopes',
            'read, write'
          )}
          value={scopesText}
          onChange={(event) => setScopesText(event.currentTarget.value)}
          onBlur={commitScopes}
        />
      </InlineField>
    </div>
  );
};
