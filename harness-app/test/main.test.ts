import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildDelivery, readJson } from '../scripts/lib/delivery.mjs';
import { planEnabled } from '../src/main/enabled.ts';
import { mergePath, parseShellPath, readShellPath } from '../src/main/shell-path.ts';
import { CREATE_FILTERS, defaultWorkspaceFile, newWorkspaceProblem, OPEN_FILTERS, startupWorkspace, windowTitle } from '../src/main/workspace-files.ts';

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

test('поставка - бандл из app.config.json: готовый берётся как есть, чужой отвергается', () => {
  const config = readJson(join(app, 'app.config.json'));
  assert.equal(config.bundle, 'ai-cyborg');
  const work = mkdtempSync(join(tmpdir(), 'cyborg-app-test-'));
  try {
    const bundleDir = join(work, 'bundle');
    mkdirSync(join(bundleDir, 'delivery', 'search'), { recursive: true });
    writeFileSync(join(bundleDir, 'delivery', 'search', 'index.mjs'), '');
    writeFileSync(join(bundleDir, 'bundle.json'), JSON.stringify({ id: 'ai-cyborg', version: '1.0.0', enabled: ['search'] }));
    assert.deepEqual(buildDelivery({ config, bundleDir, out: join(work, 'out') }), { id: 'ai-cyborg', version: '1.0.0', enabled: ['search'] });
    assert.ok(existsSync(join(work, 'out', 'search', 'index.mjs')));
    assert.throws(() => buildDelivery({ config: { bundle: 'task-trackers' }, bundleDir, out: join(work, 'other') }), /в .* бандл ai-cyborg/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('воркспейс: новый - только .cyws, прежний .json открывается, пункта «все файлы» нет', () => {
  assert.deepEqual(OPEN_FILTERS.map((f) => f.extensions), [['cyws'], ['json']]);
  assert.deepEqual(CREATE_FILTERS.map((f) => f.extensions), [['cyws']]);
  assert.equal(defaultWorkspaceFile('/home/u'), '/home/u/workspace.cyws');
  assert.equal(newWorkspaceProblem('/a/team.cyws'), undefined);
  assert.equal(newWorkspaceProblem('/a/A.CYWS'), undefined);
  for (const file of ['/a/team.json', '/a/team', '/a/team.cyws.json']) assert.match(newWorkspaceProblem(file) ?? '', /расширение \.cyws/, file);
});

test('запуск без аргументов: «Недавние», прежний файл каталога данных, ~/workspace.cyws; файл прежнего Cyborg пропускается', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cyborg-app-start-'));
  try {
    const fallback = join(dir, 'workspace.cyws');
    const previous = join(dir, 'workspace.cyborg.json');
    const foreign = join(dir, 'foreign.cyws');
    const own = join(dir, 'own.cyws');
    const old = JSON.stringify({ projects: [], lastProjectId: null });
    writeFileSync(foreign, old);
    writeFileSync(own, '{}');
    assert.equal(startupWorkspace([], dir, dir), fallback);
    assert.equal(startupWorkspace([own], dir, dir), own);
    assert.equal(startupWorkspace([foreign, own], dir, dir), own);
    writeFileSync(fallback, old);
    assert.equal(startupWorkspace([foreign], dir, dir), undefined);
    writeFileSync(previous, '{}');
    assert.equal(startupWorkspace([], dir, dir), previous);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('заголовок окна: расширение убирается только у имени воркспейса', () => {
  assert.equal(windowTitle('team.cyws - ветка - App', '/a/team.cyws'), 'team - ветка - App');
  assert.equal(windowTitle('team.json - App', '/a/team.json'), 'team - App');
  assert.equal(windowTitle('App', '/a/team.cyws'), 'App');
  assert.equal(windowTitle('App', undefined), 'App');
});

test('в коде приложения нет alert, confirm и prompt: сообщения и вопросы идут диалогами окна', () => {
  const files = readdirSync(join(app, 'src'), { recursive: true, encoding: 'utf8' }).filter((f) => /\.(ts|html)$/.test(f));
  assert.ok(files.length > 5);
  const found = files.flatMap((f) => (/(?<![\w.])(alert|confirm|prompt)\s*\(|window\.(alert|confirm|prompt)\b/.test(readFileSync(join(app, 'src', f), 'utf8')) ? [f] : []));
  assert.deepEqual(found, []);
});
