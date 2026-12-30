import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../log';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJl';

describe('redactSecrets', () => {
  it.each([
    ['an API key', 'key sk-live-abcdef0123456789 end', 'key [REDACTED] end'],
    ['a bearer token', 'auth Bearer abcdefghij0123456789==', 'auth [REDACTED]'],
    ['a JSON Web Token', `"${JWT}"`, '"[REDACTED]"'],
    [
      'tokens in a query and in a fragment, keeping the rest of the address',
      'https://a.test/?access_token=abc123&page=2#id_token=zzz&tab=1',
      'https://a.test/?access_token=[REDACTED]&page=2#id_token=[REDACTED]&tab=1',
    ],
    ['a JSON value under a sensitive key', '{"refresh_token": "opaque12345"}', '{"refresh_token": "[REDACTED]"}'],
    [
      'JSON inside a JSON string, as localStorage reads',
      JSON.stringify({ auth: JSON.stringify({ password: 'hunter2pass', user: 'ada' }) }),
      String.raw`{"auth":"{\"password\":\"[REDACTED]\",\"user\":\"ada\"}"}`,
    ],
    [
      'cookies, as document.cookie reads',
      'theme=dark; auth_token=abcdef0123; connect.sid=s1; JSESSIONID=9f8e',
      'theme=dark; auth_token=[REDACTED]; connect.sid=[REDACTED]; JSESSIONID=[REDACTED]',
    ],
    ['a form body', 'user=a&password=Sup3r&next=1', 'user=a&password=[REDACTED]&next=1'],
    ['a short password in JSON', '{"password":"hunter2"}', '{"password":"[REDACTED]"}'],
    ['a password with spaces', '{"newPassword": "correct horse"}', '{"newPassword": "[REDACTED]"}'],
    ['a basic authorization header', 'Authorization: Basic dXNlcjpw', 'Authorization: Basic [REDACTED]'],
    ['a GitHub key', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', '[REDACTED]'],
    ['an AWS key', 'id AKIAIOSFODNN7EXAMPLE', 'id [REDACTED]'],
    [
      'the body of a private key',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEabc+/=\n-----END RSA PRIVATE KEY-----',
      '[REDACTED]-----END RSA PRIVATE KEY-----',
    ],
  ])('masks %s', (_label, text, expected) => {
    expect(redactSecrets(text)).toBe(expected);
  });

  it.each([
    '/task-management-dashboard',
    'risk-assessment-overview',
    'Bearer authentication',
    'Token: 5 tokens left',
    '{"token":"expired","tokenEndpoint":"https://a.test/oauth/token"}',
    'https://shop.test/sk-kosice-byty-na-predaj',
    'class="sk-loading-placeholder-row"',
    '{"forgotPassword":"auth.forgot-password.title","sessionToken":"auth.session.token.title"}',
    '{"next_page_token":"CAoQAA12345","nextPageToken":"CAoQAA12345"}',
    '<input type=password name=password placeholder=Password />',
    'https://a.test/#/settings?tab=tokens',
  ])('leaves ordinary text alone: %s', text => {
    expect(redactSecrets(text)).toBe(text);
  });

  it.each(['eyJ-', 'sk-', '"token\\\\', 'bearer ', '-----BEGIN ', '?token=', 'token', '"password', 'a-sid.'])(
    'stays fast on a page built from "%s"',
    piece => {
      const started = performance.now();
      redactSecrets(piece.repeat(200_000 / piece.length));
      expect(performance.now() - started).toBeLessThan(500);
    },
  );
});
