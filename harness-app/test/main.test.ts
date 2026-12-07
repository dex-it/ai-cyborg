import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { extraPlugins, readJson } from '../scripts/lib/delivery.mjs';
import { planEnabled } from '../src/main/enabled.ts';
import { mergePath, parseShellPath, readShellPath } from '../src/main/shell-path.ts';

const app = join(import.meta.dirname, '..');

test('первый запуск включает плагины поставки', () => {
  assert.deepEqual(planEnabled(undefined, [], ['a', 'b']), { config: { plugins: { enabled: ['a', 'b'] } }, offered: ['a', 'b'] });
});

test('новый плагин поставки включается, убранный человеком не возвращается', () => {
  const config = { plugins: { enabled: ['a'], hosts: {} }, other: 1 };
  const plan = planEnabled(config, ['a', 'b'], ['a', 'b', 'c']);
  assert.deepEqual(plan.config, { plugins: { enabled: ['a', 'c'], hosts: {} }, other: 1 });
  assert.deepEqual(plan.offered, ['a', 'b', 'c']);
  assert.equal(planEnabled(plan.config, plan.offered, ['a', 'b', 'c']).config, undefined);
});

test('непонятный cyborg.json не переписывается', () => {
  assert.deepEqual(planEnabled([], ['a'], ['a', 'b']), { offered: ['a'] });
});

test('PATH из оболочки: между метками, впереди своего, без повторов', () => {
  assert.equal(parseShellPath('motd\n__CYBORG_PATH__/opt/bin:/usr/bin__CYBORG_PATH__'), '/opt/bin:/usr/bin');
  assert.equal(parseShellPath('ничего'), undefined);
  assert.equal(mergePath('/usr/bin:/bin', '/opt/bin:/usr/bin'), '/opt/bin:/usr/bin:/bin');
});

test('PATH читается у настоящей оболочки; нет оболочки - undefined', async () => {
  assert.match((await readShellPath('/bin/sh')) ?? '', /\/bin/);
  assert.equal(await readShellPath('/nonexistent-shell'), undefined);
});

test('добавки сверх бандла привязаны к его имени: переход на другой бандл - замена одного имени', () => {
  const config = readJson(join(app, 'app.config.json'));
  assert.deepEqual(extraPlugins(config), ['remote-sessions']);
  assert.deepEqual(extraPlugins({ ...config, bundle: 'ai-cyborg' }), []);
});

test('в коде приложения нет alert, confirm и prompt: сообщения и вопросы идут диалогами окна', () => {
  const files = readdirSync(join(app, 'src'), { recursive: true, encoding: 'utf8' }).filter((f) => /\.(ts|html)$/.test(f));
  assert.ok(files.length > 5);
  const found = files.flatMap((f) => (/(?<![\w.])(alert|confirm|prompt)\s*\(|window\.(alert|confirm|prompt)\b/.test(readFileSync(join(app, 'src', f), 'utf8')) ? [f] : []));
  assert.deepEqual(found, []);
});
