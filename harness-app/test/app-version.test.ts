import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatVersion } from '../scripts/lib/app-version.mjs';

describe('formatVersion', () => {
  const cases: [name: string, base: string, commit: Parameters<typeof formatVersion>[1], want: string][] = [
    ['патч заменяет дата коммита ДДММ, за ней через дефис хеш', '0.1.0', { date: new Date(2026, 10, 8, 23, 59), hash: '5c98807' }, '0.1.0811-5c98807'],
    ['день и месяц из одной цифры дополняются нулём', '2.3.7', { date: new Date(2027, 0, 5), hash: 'abc1234' }, '2.3.0501-abc1234'],
    ['без коммита версия из package.json как есть', '0.1.0', null, '0.1.0'],
  ];
  for (const [name, base, commit, want] of cases) it(name, () => assert.equal(formatVersion(base, commit), want));
});
