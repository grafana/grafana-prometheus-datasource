import { fireEvent, render, screen } from '@testing-library/react';

import { createDefaultConfigOptions } from '../test/mocks/datasource';

import { OAuth2ClientCredentialsAuth } from './OAuth2ClientCredentialsAuth';

describe(OAuth2ClientCredentialsAuth.name, () => {
  it('renders empty fields by default', () => {
    render(<OAuth2ClientCredentialsAuth options={createDefaultConfigOptions()} onOptionsChange={() => {}} />);

    expect(screen.getByLabelText('Client ID')).toHaveValue('');
    expect(screen.getByLabelText('Token URL')).toHaveValue('');
    expect(screen.getByLabelText('Scopes')).toHaveValue('');
  });

  it('updates jsonData.oauth2ClientId when Client ID is edited', () => {
    const onOptionsChange = jest.fn();
    render(<OAuth2ClientCredentialsAuth options={createDefaultConfigOptions()} onOptionsChange={onOptionsChange} />);

    fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'my-client' } });

    expect(onOptionsChange).toHaveBeenCalledWith(
      expect.objectContaining({ jsonData: expect.objectContaining({ oauth2ClientId: 'my-client' }) })
    );
  });

  it('splits comma-separated Scopes into an array on blur', () => {
    const onOptionsChange = jest.fn();
    render(<OAuth2ClientCredentialsAuth options={createDefaultConfigOptions()} onOptionsChange={onOptionsChange} />);

    const scopes = screen.getByLabelText('Scopes');
    fireEvent.change(scopes, { target: { value: 'read, write' } });
    fireEvent.blur(scopes);

    expect(onOptionsChange).toHaveBeenCalledWith(
      expect.objectContaining({ jsonData: expect.objectContaining({ oauth2Scopes: ['read', 'write'] }) })
    );
  });

  it('does not drop separators while typing the Scopes field key by key', () => {
    const onOptionsChange = jest.fn();
    render(<OAuth2ClientCredentialsAuth options={createDefaultConfigOptions()} onOptionsChange={onOptionsChange} />);

    const scopes = screen.getByLabelText('Scopes');
    // Simulate typing character by character: each keystroke replaces the whole value with
    // the text typed so far. A split/trim/join on every change would collapse "read, write"
    // into "readwrite"; the field must preserve exactly what was typed until blur.
    for (const value of ['r', 're', 'rea', 'read', 'read,', 'read, ', 'read, w', 'read, wr', 'read, wri', 'read, writ', 'read, write']) {
      fireEvent.change(scopes, { target: { value } });
    }

    expect(scopes).toHaveValue('read, write');
    // Nothing is committed to the datasource config until blur.
    expect(onOptionsChange).not.toHaveBeenCalled();

    fireEvent.blur(scopes);
    expect(onOptionsChange).toHaveBeenCalledWith(
      expect.objectContaining({ jsonData: expect.objectContaining({ oauth2Scopes: ['read', 'write'] }) })
    );
  });

  it('shows the secret as configured when secureJsonFields.oauth2ClientSecret is true', () => {
    const options = createDefaultConfigOptions();
    options.secureJsonFields = { oauth2ClientSecret: true };
    render(<OAuth2ClientCredentialsAuth options={options} onOptionsChange={() => {}} />);

    expect(screen.getByDisplayValue('configured')).toBeInTheDocument();
  });
});
