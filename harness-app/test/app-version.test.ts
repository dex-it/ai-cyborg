import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { join } from 'node:path';
import { appVersion, formatVersion, releaseVersion } from '../scripts/lib/app-version.mjs';
import { signingPlan } from '../scripts/lib/signing.mjs';

const root = join(import.meta.dirname, '..');

describe('formatVersion', () => {
  const cases: [name: string, base: string, commit: Parameters<typeof formatVersion>[1], want: string][] = [
    ['патч заменяет дата коммита ДДММ, за ней через дефис хеш', '0.1.0', { date: new Date(2026, 10, 8, 23, 59), hash: '5c98807' }, '0.1.0811-5c98807'],
    ['день и месяц из одной цифры дополняются нулём', '2.3.7', { date: new Date(2027, 0, 5), hash: 'abc1234' }, '2.3.0501-abc1234'],
    ['без коммита версия из package.json как есть', '0.1.0', null, '0.1.0'],
  ];
  for (const [name, base, commit, want] of cases) it(name, () => assert.equal(formatVersion(base, commit), want));
});

describe('releaseVersion', () => {
  const sha = '0123456789abcdef0123456789abcdef01234567';
  const tag = (name: string) => ({ GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: name, GITHUB_SHA: sha });

  it('версия - тег без префикса', () => {
    assert.equal(releaseVersion(root, tag('harness-app-v1.2.3')), '1.2.3');
    assert.equal(releaseVersion(root, tag('harness-app-v1.2.3-rc.1')), '1.2.3-rc.1');
  });
  it('тег с префиксом, но не версией - отказ', () => {
    for (const name of ['harness-app-v1.2', 'harness-app-v01.2.3', 'harness-app-v1.2.3 x', 'harness-app-vnext']) assert.throws(() => releaseVersion(root, tag(name)), /не версия/, name);
  });
  it('ветка и чужой тег - репетиция с коммитом', () => {
    const want = /^\d+\.\d+\.\d+-rehearsal\.g0123456$/;
    assert.match(releaseVersion(root, { GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'harness-app-v9.9.9', GITHUB_SHA: sha }), want);
    assert.match(releaseVersion(root, tag('v9.9.9')), want);
  });
});

describe('appVersion', () => {
  it('HARNESS_APP_VERSION заменяет версию по коммиту', () => assert.equal(appVersion(root, { HARNESS_APP_VERSION: '2.0.0' }), '2.0.0'));
  it('негодное значение - отказ, а не архив с таким именем', () => assert.throws(() => appVersion(root, { HARNESS_APP_VERSION: '../2' }), /не версия/));
});

describe('signingPlan', () => {
  const identity = 'Developer ID Application: Example (TEAMID)';
  const notary = { APPLE_API_KEY: '/tmp/key.p8', APPLE_API_KEY_ID: 'KEY', APPLE_API_ISSUER: 'issuer' };

  it('без сертификата - ad hoc', () => assert.equal(signingPlan({}), null));
  it('пустые переменные - то же, что их нет', () => assert.equal(signingPlan({ MACOS_SIGN_IDENTITY: '', APPLE_API_KEY: '', APPLE_API_KEY_ID: '', APPLE_API_ISSUER: '' }), null));
  it('сертификат без ключа нотаризации - только подпись', () => assert.deepEqual(signingPlan({ MACOS_SIGN_IDENTITY: identity }), { identity }));
  it('сертификат и ключ - подпись и нотаризация', () => {
    assert.deepEqual(signingPlan({ MACOS_SIGN_IDENTITY: identity, MACOS_SIGN_KEYCHAIN: '/tmp/k', ...notary }), {
      identity,
      keychain: '/tmp/k',
      notary: { appleApiKey: '/tmp/key.p8', appleApiKeyId: 'KEY', appleApiIssuer: 'issuer' },
    });
  });
  it('неполный набор - отказ, а не тихий выпуск без нотаризации', () => {
    assert.throws(() => signingPlan({ MACOS_SIGN_IDENTITY: identity, APPLE_API_KEY_ID: 'KEY' }), /APPLE_API_KEY, APPLE_API_ISSUER/);
    assert.throws(() => signingPlan(notary), /MACOS_SIGN_IDENTITY/);
  });
});
