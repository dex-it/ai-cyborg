import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildDelivery, readJson } from '../scripts/lib/delivery.mjs';
import { liveDetail } from '../src/main/close-question.ts';
import { planEnabled } from '../src/main/enabled.ts';
import { dropParentSession, PARENT_SESSION_VARS } from '../src/main/parent-session.ts';
import { mergePath, parseShellPath, readShellPath } from '../src/main/shell-path.ts';
import { createWorkspaceFile, defaultWorkspaceFile, markNewWorkspace, newWorkspaceProblem, OPEN_FILTERS, readOpenDir, readWorkspaceArg, rememberOpenDir, startupWorkspace, takeNewWorkspace, workspaceName } from '../src/main/workspace-files.ts';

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

test('вопрос о закрытии: сессии отдельно от прочих процессов', () => {
  assert.equal(liveDetail({ sessions: 2, processes: 2 }), 'Работающих сессий: 2. Они будут завершены.');
  assert.equal(liveDetail({ sessions: 0, processes: 1 }), 'Работающих процессов плагинов: 1. Они будут завершены.');
  assert.equal(liveDetail({ sessions: 3, processes: 2 }), 'Работающих сессий: 3. Они будут завершены.');
});

test('метки родительской сессии агента снимаются, настройки Claude Code человека остаются', () => {
  const env: Record<string, string> = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x', CLAUDE_CODE_USE_BEDROCK: '1', PATH: '/bin' };
  dropParentSession(env);
  assert.deepEqual(env, { CLAUDE_CODE_USE_BEDROCK: '1', PATH: '/bin' });
  const root = readFileSync(join(app, '..', 'src', 'main', 'sessions.ts'), 'utf8');
  const listed = /export const PARENT_SESSION_VARS = \[([^\]]+)\]/.exec(root)?.[1];
  assert.deepEqual(PARENT_SESSION_VARS, [...(listed ?? '').matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]), 'список разошёлся с приложением в корне');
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
    assert.equal(startupWorkspace([], dir, dir), undefined, 'первый запуск: открывать нечего (FR-1030)');
    assert.equal(startupWorkspace([join(dir, 'gone.cyws'), own], dir, dir), own, 'пропавший файл из «Недавних» пропускается');
    assert.equal(startupWorkspace([own], dir, dir), own);
    assert.equal(startupWorkspace([foreign, own], dir, dir), own);
    writeFileSync(fallback, '{}');
    assert.equal(startupWorkspace([], dir, dir), fallback);
    writeFileSync(fallback, old);
    assert.equal(startupWorkspace([foreign], dir, dir), undefined);
    writeFileSync(previous, '{}');
    assert.equal(startupWorkspace([], dir, dir), previous);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('новый воркспейс (FR-1030): пустой файл .cyws; существующий не перезаписывается; негодный запрос - причина', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cyborg-app-create-'));
  try {
    const file = join(dir, 'team.cyws');
    assert.deepEqual(createWorkspaceFile({ name: 'team', file }), { file });
    assert.equal(readFileSync(file, 'utf8'), '{}\n');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    writeFileSync(file, '{"keep":1}');
    assert.deepEqual(createWorkspaceFile({ name: 'team', file }), { exists: file });
    assert.equal(readFileSync(file, 'utf8'), '{"keep":1}');
    const refused = (request: unknown, reason: RegExp): void => {
      const reply = createWorkspaceFile(request);
      assert.match('error' in reply ? reply.error : '', reason, JSON.stringify(request));
    };
    refused(undefined, /имя/);
    refused({ name: ' ', file }, /имя/);
    refused({ name: 'a', file: '' }, /Нужен файл/);
    refused({ name: 'a', file: 'a.cyws' }, /полный путь/);
    refused({ name: 'a', file: join(dir, 'a.json') }, /расширение \.cyws/);
    refused({ name: 'a', file: join(dir, 'none', 'a.cyws') }, /Папка не существует/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('выбор воркспейса начинается с прошлой папки, без неё - с папки из «Недавних»; метка нового воркспейса разовая', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cyborg-app-open-dir-'));
  try {
    const work = join(dir, 'work');
    const recentDir = join(dir, 'recent');
    mkdirSync(work);
    mkdirSync(recentDir);
    const recent = [join(dir, 'gone', 'a.cyws'), join(recentDir, 'b.cyws')];
    assert.equal(readOpenDir(dir, []), undefined);
    assert.equal(readOpenDir(dir, recent), recentDir, 'первый существующий каталог списка');
    rememberOpenDir(dir, join(work, 'c.cyws'));
    assert.equal(readOpenDir(dir, recent), work);
    rmSync(work, { recursive: true });
    assert.equal(readOpenDir(dir, recent), recentDir, 'пропавшая папка не предлагается');
    writeFileSync(join(dir, 'workspace-open-dir.json'), 'не json');
    assert.equal(readOpenDir(dir, recent), recentDir);

    const created = join(recentDir, 'new.cyws');
    writeFileSync(created, '{}');
    markNewWorkspace(dir, created);
    assert.equal(takeNewWorkspace(dir, join(recentDir, 'other.cyws')), false);
    assert.equal(takeNewWorkspace(dir, created), true);
    assert.equal(takeNewWorkspace(dir, created), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--workspace пробелом и через «=»: полный путь в одной форме, остальные аргументы на месте', () => {
  for (const argv of [['app', '--workspace', 'a.cyws', '--safe-mode'], ['app', '--workspace=a.cyws', '--safe-mode']]) {
    assert.deepEqual(readWorkspaceArg(argv, '/work'), { argv: ['app', '--workspace=/work/a.cyws', '--safe-mode'], file: '/work/a.cyws' }, argv.join(' '));
  }
  assert.equal(readWorkspaceArg(['app', '--workspace=/x/a.cyws', '--workspace', '/x/b.cyws'], '/work').argv.join(' '), 'app --workspace=/x/a.cyws');
  assert.deepEqual(readWorkspaceArg(['app', '--safe-mode'], '/work'), { argv: ['app', '--safe-mode'] });
});

test('--workspace без значения и с каталогом - причина для окна ошибки', () => {
  for (const argv of [['app', '--workspace'], ['app', '--workspace='], ['app', '--workspace', '--safe-mode']]) assert.match(readWorkspaceArg(argv, '/work').error ?? '', /без пути/, argv.join(' '));
  assert.match(readWorkspaceArg(['app', '--workspace', '.'], tmpdir()).error ?? '', /каталог, а не файл/);
  assert.ok(readWorkspaceArg(['app', '--workspace', '--safe-mode'], '/work').argv.includes('--safe-mode'), 'следующий флаг не съеден');
});

test('имя воркспейса в заголовке окна - без расширения', () => {
  assert.equal(workspaceName('/a/team.cyws'), 'team');
  assert.equal(workspaceName('/a/team.cyborg.json'), 'team');
  assert.equal(workspaceName('/a/team.json'), 'team');
  assert.equal(workspaceName('/a/.cyws'), '.cyws');
});

test('в коде приложения нет alert, confirm и prompt: сообщения и вопросы идут диалогами окна', () => {
  const files = readdirSync(join(app, 'src'), { recursive: true, encoding: 'utf8' }).filter((f) => /\.(ts|html)$/.test(f));
  assert.ok(files.length > 5);
  const found = files.flatMap((f) => (/(?<![\w.])(alert|confirm|prompt)\s*\(|window\.(alert|confirm|prompt)\b/.test(readFileSync(join(app, 'src', f), 'utf8')) ? [f] : []));
  assert.deepEqual(found, []);
});
