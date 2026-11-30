// Критерии фичи 22 по слоям и окну «Кнопки»: путь «окно (чистые функции) -> сервис кнопок -> файлы слоя -> набор -> меню, клавиши и раннер».

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { ChildProcess } from 'node:child_process';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-ac-layers-'));
process.env.HOME = path.join(sandbox, 'home');
process.env.SHELL = '/bin/sh';
fs.mkdirSync(process.env.HOME, { recursive: true });
after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

import { ActionApprovals } from '../src/main/action-approvals';
import { ActionJobs, type SpawnPort } from '../src/main/action-jobs';
import { resolveActions } from '../src/main/action-layers';
import { openMenu, type MenuItem } from '../src/main/action-menu';
import { createActionRunner, MISSING_RECORD, type ConsentInfo, type RunOutcome } from '../src/main/action-run';
import { ActionStore, actionsFileOf, GLOBAL_ACTIONS_FILE } from '../src/main/action-store';
import type { SessionInfo, ValueCtx, ValuePorts } from '../src/main/action-values';
import { ButtonsService } from '../src/main/buttons-service';
import { CommandStore } from '../src/main/command-store';
import type { FileLayer } from '../src/main/commands';
import { ProjectStore } from '../src/main/projects';
import { actionCtx, addAction, buttonsView, renameAction, setActionDisabled, setActionFields, type ButtonRow, type ButtonsState } from '../src/shared/buttons';
import { BUILTIN_LABELS, BUILTIN_TREE, gestureLabel, type ActionEntry, type RowRef } from '../src/shared/actions';
import { actionMarks, gestureChoices, hotkeyLostText, NOT_APPROVED_MARK, saveRequest, sourceText, unapprovedToSave, writeActionEntries } from '../src/renderer/buttons-dialog';
import { decideKey, type KeyLike } from '../src/renderer/tree-actions';

let seq = 0;
function rig() {
  const userData = fs.mkdtempSync(path.join(sandbox, `u${++seq}-`));
  const root = path.join(userData, 'proj');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'a.ts'), '');
  const ws = path.join(userData, 'team.cyborg.json');
  const projects = new ProjectStore(ws);
  const commands = new CommandStore(path.join(userData, 'commands.json'));
  const store = new ActionStore({ userData, workspaceFile: () => ws, commands, projects });
  const approvals = new ActionApprovals(path.join(userData, 'action-approvals.json'));
  let prompts: unknown;
  const service = new ButtonsService({
    commands,
    prompts: { read: () => ({ raw: prompts }), savePrompts: (p) => void (prompts = p) },
    workspace: () => ({ open: true, name: 'WS', load: () => projects.loadCommands(), save: (c) => projects.saveCommands(c) }),
    mac: false,
    announce: () => undefined,
    actions: store,
    approvals,
  });
  const ownFile = (layer: FileLayer): string => (layer === 'global' ? path.join(userData, GLOBAL_ACTIONS_FILE) : actionsFileOf(ws));
  const writeOwn = (layer: FileLayer, entries: unknown[]): void => fs.writeFileSync(ownFile(layer), JSON.stringify({ version: 1, entries }));
  /** Оба файла каждого слоя побайтно: отказ сохранения их не трогает. */
  const disk = (): string => JSON.stringify([ownFile('global'), ownFile('workspace'), ws, path.join(userData, 'commands.json')].map((f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null)));
  /** Окно открыто: состояние и снимок с диска, признак одобрения - как у окна. */
  const open = (layer: FileLayer = 'workspace') => {
    const cfg = store.load();
    const state: ButtonsState = { commands: { global: cfg.global, workspace: cfg.workspace }, prompts, hasWorkspace: true, mac: false, actions: { global: cfg.globalActions, workspace: cfg.workspaceActions } };
    const view = buttonsView(state, layer);
    const rows = view.groups.flatMap((g) => g.rows);
    const approved = new Map(rows.filter((r) => r.action?.kind === 'console').map((r) => [r.text, approvals.has(r.text)]));
    const base = { commands: layer === 'global' ? cfg.global : cfg.workspace, actions: store.snapshot(layer) };
    return { state, view, rows, approved, base, ctx: actionCtx(state, layer) };
  };
  /** «Сохранить» окна: записи слоя -> два файла (writeActionEntries) -> запрос (saveRequest) -> сервис кнопок. */
  const save = (layer: FileLayer, entries: ActionEntry[]) => {
    const o = open(layer);
    const files = writeActionEntries(o.state, layer, entries);
    if ('error' in files) return { error: files.error };
    const state = { ...o.state, commands: { ...o.state.commands, [layer]: files.commands }, actions: { ...o.state.actions, [layer]: files.actions } } as ButtonsState;
    return service.save(saveRequest(state, layer, o.base));
  };
  const view = () => resolveActions(store.load(), false);
  const row: RowRef = { root, rel: 'a.ts', kind: 'file' };
  const ports: ValuePorts = {
    branch: async () => 'main',
    prs: async () => ({ mrs: [], enabled: { github: true, gitlab: false } }) as never,
    allows: async () => false,
    exists: async (p: string) => fs.existsSync(p),
  };
  let session: SessionInfo | undefined = { id: 7, remote: false, exited: false, cwd: root, task: null, mr: null };
  const ctx = async (): Promise<ValueCtx> => ({ projectId: 'p', place: 'tree', row, roots: [root], session: session ? { ...session } : undefined });
  const menu = async (): Promise<MenuItem[]> => {
    let shown: MenuItem[] = [];
    await openMenu({ row, projectId: 'p', sessionId: 7 }, { view, ctx, ports, runnable: async () => false, popup: async (items) => ((shown = items), null), mac: false });
    return shown;
  };
  const confirms: ConsentInfo[] = [];
  const terminals: string[][] = [];
  let answer = false;
  const spawn: SpawnPort = { spawn: () => Object.assign(new EventEmitter(), { pid: 1, stdout: new EventEmitter(), stderr: new EventEmitter() }) as unknown as ChildProcess, kill() {} };
  const runner = createActionRunner({
    view,
    ctx,
    ports,
    approvals,
    confirm: async (info) => (confirms.push(info), answer),
    platform: 'linux',
    env: () => ({ SHELL: '/bin/sh', PATH: '/usr/bin:/bin' }),
    isExec: (f) => f === '/usr/bin/xterm',
    shell: () => '/bin/sh',
    dirExists: async (d) => fs.existsSync(d),
    terminal: async (argv) => (terminals.push(argv), {}),
    jobs: new ActionJobs({ spawn, emit: () => {}, setTimer: () => 0, clearTimer: () => {} }),
    jobEnv: () => ({}),
  });
  const run = (label: string): Promise<RunOutcome> => runner.run({ place: 'tree', label, row, sessionId: 7, projectId: 'p' });
  return {
    root, store, approvals, service, writeOwn, disk, open, save, view, menu, run, confirms, terminals,
    setSession: (s: Partial<SessionInfo> | undefined) => void (session = s === undefined ? undefined : { id: 7, remote: false, exited: false, cwd: root, task: null, mr: null, ...s }),
    setAnswer: (a: boolean) => void (answer = a),
  };
}

const rowOf = (rows: ButtonRow[], place: string, label: string): ButtonRow => {
  const r = rows.find((x) => x.place === place && x.label === label);
  assert.ok(r, `нет строки ${place}:${label}`);
  return r;
};
const item = (items: MenuItem[], label: string) => items.find((i) => i.label === label);
const tree = (label: string, extra: Record<string, unknown> = {}): ActionEntry => ({ place: 'tree', label, text: `t ${label}`, ...extra }) as ActionEntry;
const altT: KeyLike = { key: 't', code: 'KeyT', repeat: false, shiftKey: false, ctrlKey: false, altKey: true, metaKey: false };
const fileRow = { kind: 'file' as const, name: 'a.ts' };
const LINT = { place: 'tree', label: 'Линт', kind: 'console', mode: 'terminal', text: 'eslint {path}', applies: 'file' } as ActionEntry;

describe('ST-22001: меню строки по слоям окна «Кнопки»', () => {
  it('ST-22001 AC-8: «Копировать относительный путь» выключен в окне и сохранён - в меню строки пункта нет', async () => {
    const r = rig();
    const o = r.open();
    const off = setActionDisabled(o.ctx, 'tree', BUILTIN_LABELS.copyRel, true);
    assert.ok(off.ok);
    assert.deepEqual(r.save('workspace', off.entries), {});
    const items = await r.menu();
    assert.equal(item(items, BUILTIN_LABELS.copyRel), undefined);
    assert.ok(item(items, BUILTIN_LABELS.copyPath)?.enabled);
    assert.ok(item(items, BUILTIN_LABELS.paste)?.enabled);
  });

  it('ST-22001 AC-9: смена подписи встроенного «Копировать путь» - отказ с причиной; запись, файлы слоя и меню не изменены', async () => {
    const r = rig();
    const o = r.open();
    const renamed = renameAction(o.ctx, 'tree', BUILTIN_LABELS.copyPath, 'Путь');
    assert.deepEqual(renamed, { ok: false, error: 'подпись унаследованной записи не меняется', label: BUILTIN_LABELS.copyPath, field: 'label' });
    const before = r.disk();
    // Обход формы: запись слоя с новой подписью вида «встроенное» и с текстом у встроенного - сервис отказывает.
    const asNew = r.save('workspace', [{ place: 'tree', label: 'Путь', kind: 'builtin', text: '' } as unknown as ActionEntry]);
    assert.match(asNew.error ?? '', /вид «встроенное»/);
    const withText = r.save('workspace', [{ place: 'tree', label: BUILTIN_LABELS.copyPath, text: 'echo' } as ActionEntry]);
    assert.match(withText.error ?? '', /у встроенного пункта меняются только выключение, порядок, сочетание и жест/);
    assert.equal(r.disk(), before);
    const rec = r.view().records.find((x) => x.place === 'tree' && x.label === BUILTIN_LABELS.copyPath);
    assert.deepEqual([rec?.kind, rec?.text, rec?.from], ['builtin', '', 'builtin']);
    const items = await r.menu();
    assert.ok(item(items, BUILTIN_LABELS.copyPath)?.enabled);
    assert.equal(item(items, 'Путь'), undefined);
  });

  it('ST-22001 AC-10: в удалённой сессии консольный пункт выключен «в удалённой сессии консольных команд нет», «Открыть в системе» и «Запустить в терминале» - «в удалённой сессии недоступно», «Копировать путь» включён', async () => {
    const r = rig();
    assert.deepEqual(r.save('workspace', [{ ...LINT, label: 'Сборка', text: 'make {name}' }]), {});
    r.setSession({ remote: true });
    const items = await r.menu();
    const c = item(items, 'Сборка');
    assert.equal(c?.enabled, false);
    assert.equal(c?.text, 'Сборка - в удалённой сессии консольных команд нет');
    for (const l of [BUILTIN_LABELS.open, BUILTIN_LABELS.run]) assert.deepEqual(item(items, l), { label: l, text: `${l} - в удалённой сессии недоступно`, enabled: false });
    const copy = item(items, BUILTIN_LABELS.copyPath);
    assert.equal(copy?.enabled, true);
    assert.equal(copy?.text.includes(' - '), false, 'без причины');
    // Запуск консольного пункта раннером тоже отказан той же причиной, окна согласия нет.
    assert.deepEqual(await r.run('Сборка'), { refuse: 'в удалённой сессии консольных команд нет' });
    assert.equal(r.confirms.length, 0);
  });

  it('ST-22001 AC-13: все применимые записи выключены в слоях - одно выключенное «Нет действий»', async () => {
    const r = rig();
    r.writeOwn('global', [tree('Общий')]);
    const off = [...BUILTIN_TREE.map((b) => ({ place: 'tree', label: b.label, disabled: true }) as ActionEntry), { place: 'tree', label: 'Общий', disabled: true } as ActionEntry, tree('Свой', { disabled: true })];
    assert.deepEqual(r.save('workspace', off), {});
    assert.deepEqual(await r.menu(), [{ label: null, text: 'Нет действий', enabled: false }]);
  });
});

describe('ST-22002: жест и сочетание при сохранении слоя и в окне', () => {
  it('ST-22002 AC-6: один жест у двух пунктов слоя - отказ «жест занят: «A»», слой не записан; в двух слоях жест у верхнего, у нижней записи «жест отдан»', () => {
    const r = rig();
    const before = r.disk();
    const same = r.save('workspace', [tree('A', { gesture: 'alt+left' }), tree('B', { gesture: 'alt+left' })]);
    assert.match(same.error ?? '', /жест занят: «A»/);
    assert.equal(r.disk(), before);
    r.writeOwn('global', [tree('A', { gesture: 'alt+left' })]);
    assert.deepEqual(r.save('workspace', [tree('B', { gesture: 'alt+left' })]), {});
    const o = r.open();
    const a = actionMarks(rowOf(o.rows, 'tree', 'A'), null, false);
    assert.ok(a.includes(`${gestureLabel('alt+left', false)} - жест отдан «B»`), a.join(' | '));
    assert.equal(a.some((m) => m.includes('занят')), false);
    assert.ok(actionMarks(rowOf(o.rows, 'tree', 'B'), null, false).includes(gestureLabel('alt+left', false)));
    assert.equal(rowOf(o.rows, 'tree', 'A').issue, undefined);
    // Перечень жестов называет владельца, а не проигравшую запись.
    assert.equal(gestureChoices(o.view.groups.find((g) => g.place === 'tree')?.rows ?? [], null, false).find((c) => c.value === 'alt+left')?.takenBy, 'B');
    const records = r.view().records;
    assert.equal(records.find((x) => x.label === 'A')?.gesture, undefined);
    assert.equal(records.find((x) => x.label === 'B')?.gesture, 'alt+left');
  });

  it('ST-22002 AC-10: пункт дерева и кнопка полосы с одним сочетанием в слое - отказ «сочетание занято: «Кнопка»», слой не записан; Shift+F10 - «занято меню дерева»', () => {
    const r = rig();
    const before = r.disk();
    const both = r.save('workspace', [{ place: 'bar', label: 'Кнопка', text: 'к', hotkey: 'Alt+T' } as ActionEntry, tree('Пункт', { hotkey: 'Alt+T' })]);
    assert.match(both.error ?? '', /сочетание занято: «Кнопка»/);
    assert.equal(r.disk(), before);
    const menuKey = r.save('workspace', [tree('Пункт', { hotkey: 'Shift+F10' })]);
    assert.match(menuKey.error ?? '', /занято меню дерева/);
    assert.equal(r.disk(), before);
    assert.equal(r.view().records.some((x) => x.label === 'Пункт' || x.label === 'Кнопка'), false);
  });

  it('ST-22002 AC-12: пункт дерева общего слоя и кнопка полосы воркспейса с Alt+T - клавиша идёт кнопке, у пункта «сочетание отдано «Кнопка» (полоса)», замечаний и отказов нет', () => {
    const r = rig();
    r.writeOwn('global', [tree('Пункт', { hotkey: 'Alt+T' })]);
    r.writeOwn('workspace', [{ place: 'bar', label: 'Кнопка', text: 'к', hotkey: 'Alt+T' }]);
    const view = r.view();
    assert.deepEqual(view.issues, []);
    assert.deepEqual(decideKey(altT, fileRow, view, false), { pass: true });
    for (const layer of ['workspace', 'global'] as const) {
      const o = r.open(layer);
      const item = rowOf(o.rows, 'tree', 'Пункт');
      if (layer === 'workspace') assert.equal(hotkeyLostText(item, o.rows, false), 'сочетание отдано «Кнопка» (полоса)');
      assert.deepEqual(o.rows.filter((x) => x.issue), [], layer);
    }
    const o = r.open();
    assert.equal(hotkeyLostText(rowOf(o.rows, 'bar', 'Кнопка'), o.rows, false), '');
    // «Сохранить» без правок принимается: отказа нет.
    assert.deepEqual(r.save('workspace', o.ctx.entries), {});
  });

  it('ST-22002 AC-13: пункт дерева воркспейса забирает Alt+T у кнопки общего слоя, окно называет «сочетание отдано»; сочетание у пункта снято либо пункт выключен - Alt+T снова у кнопки', () => {
    const r = rig();
    r.writeOwn('global', [{ place: 'bar', label: 'Кнопка', text: 'к', hotkey: 'Alt+T' }]);
    assert.deepEqual(r.save('workspace', [tree('Пункт', { hotkey: 'Alt+T' })]), {});
    assert.deepEqual(decideKey(altT, fileRow, r.view(), false), { run: 'Пункт' });
    assert.equal(r.view().records.find((x) => x.label === 'Кнопка')?.hotkey, undefined, 'у кнопки полосы сочетания нет');
    const o = r.open();
    assert.equal(hotkeyLostText(rowOf(o.rows, 'bar', 'Кнопка'), o.rows, false), 'сочетание отдано «Пункт» (дерево)');
    // Сочетание снято в окне и сохранено.
    const cleared = setActionFields(o.ctx, 'tree', 'Пункт', { hotkey: undefined });
    assert.ok(cleared.ok);
    assert.deepEqual(r.save('workspace', cleared.entries), {});
    assert.equal(r.view().records.find((x) => x.label === 'Кнопка')?.hotkey, 'Alt+T');
    assert.deepEqual(decideKey(altT, fileRow, r.view(), false), { pass: true });
    assert.equal(hotkeyLostText(rowOf(r.open().rows, 'bar', 'Кнопка'), r.open().rows, false), '');
    // Сочетание вернули, пункт выключили.
    assert.deepEqual(r.save('workspace', [tree('Пункт', { hotkey: 'Alt+T', disabled: true })]), {});
    assert.equal(r.view().records.find((x) => x.label === 'Кнопка')?.hotkey, 'Alt+T');
  });

  it('ST-22002 AC-15: стрелка, Home, Enter, пробел, Alt+стрелка, клавиша меню у пункта дерева - отказ «недопустимая форма», слой не записан; Shift+F10 - «занято меню дерева»', () => {
    const r = rig();
    const before = r.disk();
    for (const hotkey of ['ArrowDown', 'Home', 'Enter', 'Space', 'Alt+ArrowDown', 'ContextMenu']) {
      const reply = r.save('workspace', [tree('Пункт', { hotkey })]);
      assert.match(reply.error ?? '', /недопустимая форма/, hotkey);
      assert.equal(r.disk(), before, hotkey);
    }
    assert.match(r.save('workspace', [tree('Пункт', { hotkey: 'Shift+F10' })]).error ?? '', /занято меню дерева/);
    assert.equal(r.disk(), before);
    assert.deepEqual(r.save('workspace', [tree('Пункт', { hotkey: 'Alt+F5' })]), {});
    assert.equal(r.view().records.find((x) => x.label === 'Пункт')?.hotkey, 'Alt+F5');
  });
});

describe('ST-22003 AC-6: завершённая и удалённая сессия', () => {
  it('ST-22003 AC-6: сессия завершилась - текст агенту и «Вставить путь в сессию» выключены «сессия завершена», раннер отказывает; удалённая сессия - текст агенту включён и уходит в сессию', async () => {
    const r = rig();
    assert.deepEqual(r.save('workspace', [tree('Объясни', { text: 'Объясни {rel}', submit: true })]), {});
    r.setSession({ exited: true });
    const ended = await r.menu();
    for (const l of ['Объясни', BUILTIN_LABELS.paste]) assert.deepEqual(item(ended, l), { label: l, text: `${l} - сессия завершена`, enabled: false });
    assert.equal(item(ended, BUILTIN_LABELS.copyPath)?.enabled, true);
    assert.deepEqual(await r.run('Объясни'), { refuse: 'сессия завершена' });
    r.setSession({ remote: true });
    const remote = await r.menu();
    assert.deepEqual(item(remote, 'Объясни'), { label: 'Объясни', text: 'Объясни', enabled: true });
    assert.deepEqual(await r.run('Объясни'), { agent: { text: 'Объясни a.ts', submit: true } });
  });
});

describe('ST-22006: одобрение сохранением окна', () => {
  it('ST-22006 AC-10: частичная запись воркспейса (только жест) над общей консольной - окно показывает «из: общая», «Сохранить» одобряет действующий текст, запуск без вопроса; команда только общего слоя не одобрена', async () => {
    const r = rig();
    r.writeOwn('global', [LINT, { place: 'tree', label: 'Сборка', kind: 'console', mode: 'terminal', text: 'make {name}' }]);
    const o = r.open();
    const set = setActionFields(o.ctx, 'tree', 'Линт', { gesture: 'alt+left' });
    assert.ok(set.ok);
    assert.equal(sourceText(rowOf(o.rows, 'tree', 'Линт'), 'text'), 'из: общая');
    assert.deepEqual(r.save('workspace', set.entries), {});
    const after = r.open();
    const row = rowOf(after.rows, 'tree', 'Линт');
    assert.equal(sourceText(row, 'text'), 'из: общая');
    assert.equal(row.action?.gesture, 'alt+left');
    assert.equal(actionMarks(row, after.approved, false).includes(NOT_APPROVED_MARK), false);
    assert.equal(r.approvals.has('eslint {path}'), true);
    assert.deepEqual(await r.run('Линт'), { started: 'terminal' });
    assert.equal(r.confirms.length, 0);
    // Команда только общего слоя сохранением воркспейса не одобрена: запуск спрашивает.
    assert.equal(r.approvals.has('make {name}'), false);
    assert.ok(actionMarks(rowOf(after.rows, 'tree', 'Сборка'), after.approved, false).includes(NOT_APPROVED_MARK));
    assert.deepEqual(unapprovedToSave(after.state, 'workspace', after.approved), []);
    assert.deepEqual(await r.run('Сборка'), { cancelled: true });
    assert.deepEqual(r.confirms.map((c) => c.template), ['make {name}']);
  });

  it('ST-22006 AC-15: черновик закрыт без «Сохранить» - запускается одобренный A без вопроса; B от сессии спрашивает; новая запись C черновика - «запись выключена или её нет», после записи сессией - окно согласия', async () => {
    const r = rig();
    assert.deepEqual(r.save('workspace', [LINT]), {});
    assert.equal(r.approvals.has('eslint {path}'), true);
    // Черновик: A правлен на B, заведена C; окно закрыто без сохранения - записи только в памяти окна.
    const draft = r.open();
    const edited = setActionFields(draft.ctx, 'tree', 'Линт', { text: 'eslint --fix {path}' });
    assert.ok(edited.ok);
    const added = addAction({ ...draft.ctx, entries: edited.entries }, { place: 'tree', label: 'Сборка', kind: 'console', mode: 'terminal', text: 'make {name}' } as ActionEntry);
    assert.ok(added.ok);
    assert.ok(!('error' in writeActionEntries(draft.state, 'workspace', added.entries)));
    // Запуск: A без вопроса.
    assert.deepEqual(await r.run('Линт'), { started: 'terminal' });
    assert.equal(r.confirms.length, 0);
    assert.ok(r.terminals[0].some((a) => a.includes('eslint') && !a.includes('--fix')), r.terminals[0].join(' '));
    // Сессия записывает B: окно согласия.
    r.service.update(1, { place: 'tree', label: 'Линт', kind: 'console', mode: 'terminal', text: 'eslint --fix {path}' });
    assert.deepEqual(await r.run('Линт'), { cancelled: true });
    assert.deepEqual(r.confirms.map((c) => c.template), ['eslint --fix {path}']);
    // C из черновика в наборе нет.
    assert.deepEqual(await r.run('Сборка'), { refuse: MISSING_RECORD });
    assert.equal(r.confirms.length, 1);
    r.service.add(1, { place: 'tree', label: 'Сборка', kind: 'console', mode: 'terminal', text: 'make {name}' });
    assert.deepEqual(await r.run('Сборка'), { cancelled: true });
    assert.deepEqual(r.confirms.map((c) => c.template), ['eslint --fix {path}', 'make {name}']);
    assert.equal(r.terminals.length, 1);
  });
});
