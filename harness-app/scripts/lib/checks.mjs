// Что значит «окно открылось и плагины активны»: общие проверки для запуска из исходников и упакованного приложения.

import assert from 'node:assert/strict';
import { BAD_KINDS, journalOf, waitFor } from './app-run.mjs';

const snapshot = (page) => page.evaluate('window.cyborgApp.pluginsSnapshot()');

export async function pluginsActive(page, expected) {
  const current = await waitFor(
    'все плагины поставки активны',
    async () => {
      const s = await snapshot(page);
      if (s.phase === 'failed') throw new Error(`ядро не запустилось: ${s.error}`);
      return s.phase === 'ready' && expected.every((id) => s.plugins.some((p) => p.id === id && p.state === 'active')) ? s : undefined;
    },
    60_000,
  );
  assert.deepEqual(current.plugins.map((p) => p.id).sort(), [...expected].sort(), 'состав плагинов расходится с поставкой');
  return current;
}

export function journalClean(stderr) {
  const journal = journalOf(stderr);
  assert.ok(journal.some((e) => e.kind === 'activated'), 'в stderr нет журнала ядра');
  assert.deepEqual(journal.filter((e) => BAD_KINDS.has(e.kind)), [], 'в журнале есть отказы');
  assert.deepEqual(journal.filter((e) => e.kind === 'denied' && e.reason === 'csp'), [], 'CSP отклонила запрос вида');
  assert.ok(!/\[app\] (uncaughtException|unhandledRejection)/.test(stderr), 'необработанная ошибка главного процесса');
}
