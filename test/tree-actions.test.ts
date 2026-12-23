import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BUILTIN_LABELS, BUILTIN_TREE, type ActionRecord, type RowRef } from '../src/shared/actions';
import { resolveActions, type ActionsConfig, type ActionsView } from '../src/main/action-layers';
import { MODE_REFUSAL, PROJECT_ENTER_NOTE } from '../src/main/commands';
import { bindTreeActions, clickKind, decideClick, decideKey, type KeyLike, type RunOutcome, type TreeActionsDeps } from '../src/renderer/tree-actions';

// ---------- подставной DOM: контейнер дерева, строки по разметке tree.ts ----------

type Listener = (e: any) => void;
class Node0 {
  parent: Node0 | null = null;
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  classes = new Set<string>();
  listeners: { type: string; fn: Listener; capture: boolean }[] = [];
  constructor(public tag = 'div') {}
  classList = { contains: (c: string) => this.classes.has(c) };
  addEventListener(type: string, fn: Listener, capture = false): void {
    this.listeners.push({ type, fn, capture });
  }
  matches(sel: string): boolean {
    return sel === '[role="treeitem"]' ? this.attrs.role === 'treeitem' : sel === this.tag;
  }
  closest(sel: string): Node0 | null {
    for (let n: Node0 | null = this; n; n = n.parent) if (n.matches(sel)) return n;
    return null;
  }
  contains(other: Node0 | null): boolean {
    for (let n = other; n; n = n.parent) if (n === this) return true;
    return false;
  }
  click(): void {
    fire(this, 'click', {});
  }
}

let container: Node0;
/** Событие идёт захватом через контейнер, затем к обработчику строки (открыть файл, раскрыть каталог), если его не остановили. */
function fire(target: Node0, type: string, init: Partial<{ button: number; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; key: string; code: string; repeat: boolean }>) {
  const ev = { type, target, button: 0, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, key: '', code: '', repeat: false, ...init, defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
  for (const l of container.listeners) if (l.type === type && l.capture) l.fn(ev);
  if (!ev.stopped) for (let n: Node0 | null = target; n; n = n.parent) for (const l of n.listeners) if (l.type === type && !l.capture) l.fn(ev);
  return ev;
}

const ROOT = '/r';
const SEP = '\u0001';
function makeRow(rel: string, kind: 'file' | 'dir' | 'root', log: string[], extra: Record<string, string> = {}): Node0 {
  const row = new Node0();
  row.attrs.role = 'treeitem';
  row.dataset.key = `${ROOT}${SEP}${rel}`;
  Object.assign(row.dataset, extra);
  row.classes.add('row').add(kind);
  row.parent = container;
  // Прежний обработчик строки: простой левый клик открывает файл и раскрывает каталог.
  row.addEventListener('click', () => log.push(`default ${rel || '.'}`));
  return row;
}

let clipboard: string[] = [];
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (t: string) => void clipboard.push(t) } }, configurable: true });

const tick = () => new Promise((r) => setImmediate(r));

const empty: ActionsConfig = { global: undefined, workspace: undefined, globalActions: undefined, workspaceActions: undefined };
const file = (entries: unknown[]) => ({ version: 1, entries });
const viewOf = (config: Partial<ActionsConfig>, mac = false): ActionsView => resolveActions({ ...empty, ...config }, mac);

function harness(view: ActionsView, opts: { mac?: boolean; ctx?: ReturnType<TreeActionsDeps['ctx']>; outcome?: RunOutcome; menu?: string | null; alive?: boolean; runnable?: boolean; trash?: string | null; newSession?: () => Promise<void> } = {}) {
  container = new Node0();
  clipboard = [];
  const log: string[] = [];
  const deps: TreeActionsDeps = {
    mac: opts.mac ?? false,
    view: () => view,
    ctx: () => opts.ctx ?? { sessionId: 7, projectId: 'p' },
    api: {
      actionMenu: async (req) => (log.push(`menu ${JSON.stringify(req)}`), opts.menu ?? null),
      runAction: async (req) => (log.push(`run ${JSON.stringify(req)}`), opts.outcome ?? { cancelled: true }),
      openPath: async (p) => void log.push(`open ${p}`),
      runFile: async (p) => void log.push(`runFile ${p}`),
      runnable: async () => opts.runnable ?? true,
      trashPath: async (p) => (log.push(`trash ${p}`), opts.trash ?? null),
    },
    send: (text, submit) => log.push(`send ${text} ${submit}`),
    paste: (paths) => log.push(`paste ${paths.join(' ')}`),
    newSession: async (root, start) => {
      log.push(`newSession ${root} ${JSON.stringify(start)}`);
      await (opts.newSession?.() ?? Promise.resolve());
    },
    say: (text) => log.push(`say ${text}`),
    reveal: (job) => log.push(`reveal ${job}`),
    rowAlive: () => opts.alive ?? true,
    refresh: () => log.push('refresh'),
  };
  bindTreeActions(container as unknown as HTMLElement, deps);
  return { log, row: (rel: string, kind: 'file' | 'dir' | 'root' = 'file', extra: Record<string, string> = {}) => makeRow(rel, kind, log, extra) };
}

const tree = (label: string, extra: Record<string, unknown> = {}) => ({ place: 'tree', label, text: `сделай {path}`, submit: true, ...extra });
const rec = (label: string, extra: Partial<ActionRecord> = {}): ActionRecord => ({ place: 'tree', label, kind: 'agent', text: 't', submit: true, applies: 'any', from: 'global', disabled: false, ...extra });
const fileRow = (name: string) => ({ kind: 'file' as const, name });
const key = (init: Partial<KeyLike>): KeyLike => ({ key: '', code: '', repeat: false, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...init });
const mouse = (button: number, mods: Partial<{ shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }> = {}) => ({ button, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...mods });

// ---------- чистые решения ----------

describe('clickKind и decideClick: жесты (FR-22006)', () => {
  it('цель п.7.1: два модификатора и модификатор вне перечня - простой клик той же кнопкой; Shift+Ctrl+правый открывает меню, а не копирует путь', () => {
    assert.deepEqual(clickKind(mouse(2, { shiftKey: true, ctrlKey: true }), false), { plain: 'right' });
    assert.deepEqual(clickKind(mouse(0, { altKey: true, shiftKey: true }), false), { plain: 'left' });
    assert.deepEqual(clickKind(mouse(0, { metaKey: true }), false), { plain: 'left' }, 'Meta на Linux - вне перечня');
    assert.deepEqual(decideClick(clickKind(mouse(2, { shiftKey: true, ctrlKey: true }), false), fileRow('a.ts'), BUILTIN_TREE), { menu: true });
    const middle = [rec('Средний', { gesture: 'middle' })];
    assert.deepEqual(decideClick(clickKind(mouse(1, { shiftKey: true, altKey: true }), false), fileRow('a.ts'), middle), { run: 'Средний' }, 'два модификатора со средней - назначенный простой средний');
    assert.deepEqual(decideClick(clickKind(mouse(1, { shiftKey: true }), false), fileRow('a.ts'), middle), { run: 'Средний' }, 'неназначенный Shift+средний - как простой средний');
    assert.deepEqual(clickKind(mouse(0, { shiftKey: true }), false), { gesture: 'shift+left' });
    assert.deepEqual(clickKind(mouse(1), false), { gesture: 'middle' });
  });

  it('цель п.8c: на macOS Ctrl и левый клик - системный правый клик (меню), Cmd - модификатор жеста ctrl', () => {
    assert.deepEqual(clickKind(mouse(0, { ctrlKey: true }), true), { plain: 'right' });
    assert.deepEqual(decideClick(clickKind(mouse(0, { ctrlKey: true }), true), fileRow('a.ts'), [rec('Ctrl', { gesture: 'ctrl+left' })]), { menu: true });
    assert.deepEqual(clickKind(mouse(0, { metaKey: true }), true), { gesture: 'ctrl+left' });
    assert.deepEqual(decideClick(clickKind(mouse(0, { metaKey: true }), true), fileRow('a.ts'), [rec('Ctrl', { gesture: 'ctrl+left' })]), { run: 'Ctrl' });
    assert.deepEqual(clickKind(mouse(0, { ctrlKey: true }), false), { gesture: 'ctrl+left' }, 'на Linux Ctrl - модификатор жеста');
  });

  it('ST-22002 AC-1: жест Alt и левый клик назначен - пункт запущен', () => {
    assert.deepEqual(decideClick(clickKind(mouse(0, { altKey: true }), false), fileRow('a.ts'), [rec('Альт', { gesture: 'alt+left' })]), { run: 'Альт' });
  });

  it('ST-22002 AC-2: Alt и левый клик не назначен - простой клик', () => {
    assert.deepEqual(decideClick(clickKind(mouse(0, { altKey: true }), false), fileRow('a.ts'), BUILTIN_TREE), { default: true });
    assert.deepEqual(decideClick(clickKind(mouse(0, { altKey: true }), false), { kind: 'dir', name: 'src' }, BUILTIN_TREE), { default: true });
  });

  it('ST-22002 AC-3: средний клик назначен - запуск; правый с модификатором без назначения - меню', () => {
    assert.deepEqual(decideClick({ gesture: 'middle' }, fileRow('a.ts'), [rec('Ср', { gesture: 'middle' })]), { run: 'Ср' });
    assert.deepEqual(decideClick({ gesture: 'alt+right' }, fileRow('a.ts'), BUILTIN_TREE), { menu: true });
    assert.deepEqual(decideClick({ gesture: 'middle' }, fileRow('a.ts'), BUILTIN_TREE), { default: true });
  });

  it('ST-22002 AC-4: жест пункта с маской *.test.ts на a.ts - простой клик', () => {
    const recs = [rec('Тест', { gesture: 'alt+left', mask: '*.test.ts' })];
    assert.deepEqual(decideClick({ gesture: 'alt+left' }, fileRow('a.ts'), recs), { default: true });
    assert.deepEqual(decideClick({ gesture: 'alt+left' }, fileRow('a.test.ts'), recs), { run: 'Тест' });
    assert.deepEqual(decideClick({ gesture: 'alt+right' }, fileRow('a.ts'), [rec('Тест', { gesture: 'alt+right', mask: '*.test.ts' })]), { menu: true });
  });

  it('цель п.4b: «Запустить в терминале» у незапускаемого файла неприменим - жест как простой клик', () => {
    const recs = [{ ...BUILTIN_TREE[4], gesture: 'alt+left' as const }];
    assert.deepEqual(decideClick({ gesture: 'alt+left' }, fileRow('x.sh'), recs, true), { run: BUILTIN_LABELS.run });
    assert.deepEqual(decideClick({ gesture: 'alt+left' }, fileRow('x.sh'), recs, false), { default: true });
  });
});

describe('decideKey: сочетания строки (FR-22007)', () => {
  const altT = key({ key: 't', code: 'KeyT', altKey: true });
  it('ST-22002 AC-9: Alt+T у пункта дерева на строке в фокусе - запуск', () => {
    const view = viewOf({ globalActions: file([tree('Пункт', { hotkey: 'Alt+T' })]) });
    assert.deepEqual(decideKey(altT, fileRow('a.ts'), view, false), { run: 'Пункт' });
  });

  it('ST-22002 AC-11: неприменимая запись - клавиша дальше; удержание не запускает повторно', () => {
    const view = viewOf({ globalActions: file([tree('Пункт', { hotkey: 'Alt+T', applies: 'dir' })]) });
    assert.deepEqual(decideKey(altT, fileRow('a.ts'), view, false), { pass: true });
    const any = viewOf({ globalActions: file([tree('Пункт', { hotkey: 'Alt+T' })]) });
    assert.deepEqual(decideKey({ ...altT, repeat: true }, fileRow('a.ts'), any, false), { pass: true });
  });

  it('ST-22001 AC-4: Shift+F10 и клавиша меню - меню раньше любого сочетания', () => {
    const view = viewOf({ global: [{ label: 'Кнопка', text: 'к', hotkey: 'Shift+F10' }] });
    assert.deepEqual(decideKey(key({ key: 'F10', code: 'F10', shiftKey: true }), fileRow('a.ts'), view, false), { menu: true });
    assert.deepEqual(decideKey(key({ key: 'ContextMenu', code: 'ContextMenu' }), fileRow('a.ts'), view, false), { menu: true });
    assert.deepEqual(decideKey(key({ key: 'F10', code: 'F10' }), fileRow('a.ts'), view, false), { pass: true });
  });

  it('ST-22002 AC-12: сочетание у кнопки полосы верхнего слоя - на строке дерева пункт не срабатывает, клавиша идёт полосе', () => {
    const view = viewOf({ globalActions: file([tree('Пункт', { hotkey: 'Alt+T' })]), workspace: [{ label: 'Кнопка', text: 'к', hotkey: 'Alt+T' }] });
    assert.deepEqual(decideKey(altT, fileRow('a.ts'), view, false), { pass: true });
    assert.equal(view.tree.find((r) => r.record.label === 'Пункт')?.hotkeyLostTo, 'Кнопка');
    assert.deepEqual(view.issues, []);
  });

  it('ST-22002 AC-13: пункт дерева воркспейса забирает Alt+T у кнопки общего слоя; выключен - снова у кнопки', () => {
    const view = viewOf({ global: [{ label: 'Кнопка', text: 'к', hotkey: 'Alt+T' }], workspaceActions: file([tree('Пункт', { hotkey: 'Alt+T' })]) });
    assert.deepEqual(decideKey(altT, fileRow('a.ts'), view, false), { run: 'Пункт' });
    const off = viewOf({ global: [{ label: 'Кнопка', text: 'к', hotkey: 'Alt+T' }], workspaceActions: file([tree('Пункт', { hotkey: 'Alt+T', disabled: true })]) });
    assert.deepEqual(decideKey(altT, fileRow('a.ts'), off, false), { pass: true });
  });
});

// ---------- привязка к контейнеру ----------

describe('bindTreeActions: клик, меню, сочетания на строках', () => {
  it('цель п.4c: простой левый клик открывает файл и раскрывает каталог; Shift и правый клик кладут абсолютный путь в буфер', async () => {
    const h = harness(viewOf({}));
    const f = h.row('src/a.ts');
    const d = h.row('src', 'dir');
    fire(f, 'click', {});
    fire(d, 'click', {});
    assert.deepEqual(h.log, ['default src/a.ts', 'default src']);
    const ev = fire(f, 'contextmenu', { button: 2, shiftKey: true });
    await tick();
    assert.equal(ev.defaultPrevented, true);
    assert.deepEqual(clipboard, ['/r/src/a.ts']);
    assert.equal(h.log.some((l) => l.startsWith('menu')), false);
  });

  it('ST-22001 AC-7: Shift и правый клик по файлу - путь в буфере, меню не открыто', async () => {
    const h = harness(viewOf({}));
    fire(h.row('a b.ts'), 'contextmenu', { button: 2, shiftKey: true });
    await tick();
    assert.deepEqual(clipboard, ['/r/a b.ts']);
    assert.deepEqual(h.log, []);
  });

  it('ST-22001 AC-5: правый клик по пустому месту под строками - меню нет', async () => {
    const h = harness(viewOf({}));
    const ev = fire(container, 'contextmenu', { button: 2 });
    await tick();
    assert.deepEqual(h.log, []);
    assert.equal(ev.defaultPrevented, true, 'и системного меню окна тоже нет');
  });

  it('ST-22001 AC-4: Shift+F10 и клавиша меню на строке в фокусе открывают то же меню, что правый клик', async () => {
    const h = harness(viewOf({}));
    const f = h.row('a.ts');
    fire(f, 'contextmenu', { button: 2 });
    fire(f, 'keydown', { key: 'F10', code: 'F10', shiftKey: true });
    const ev = fire(f, 'keydown', { key: 'ContextMenu', code: 'ContextMenu' });
    await tick();
    // contextmenu от той же клавиши после keydown второго меню не открывает.
    fire(f, 'contextmenu', { button: 0 });
    await tick();
    const menus = h.log.filter((l) => l.startsWith('menu'));
    assert.equal(menus.length, 3);
    assert.equal(new Set(menus).size, 1, 'один и тот же запрос меню');
    assert.equal(ev.defaultPrevented, true);
    assert.deepEqual(JSON.parse(menus[0].slice(5)), { row: { root: '/r', rel: 'a.ts', kind: 'file' }, sessionId: 7, projectId: 'p' });
  });

  it('ST-22001 AC-14: дерево обновилось и строки больше нет - отказ «строки больше нет», действие не запущено', async () => {
    const h = harness(viewOf({ globalActions: file([tree('Пункт')]) }), { menu: 'Пункт', alive: false });
    fire(h.row('a.ts'), 'contextmenu', { button: 2 });
    await tick();
    assert.ok(h.log.includes('say Пункт: строки больше нет'));
    assert.equal(h.log.some((l) => l.startsWith('run') || l.startsWith('send')), false);
  });

  it('ST-22002 AC-1: Alt и левый клик назначен - пункт запущен для строки, файл не открыт', async () => {
    const h = harness(viewOf({ globalActions: file([tree('Альт', { gesture: 'alt+left' })]) }), { outcome: { agent: { text: 'сделай /r/a.ts', submit: true } } });
    const ev = fire(h.row('a.ts'), 'click', { altKey: true });
    await tick();
    assert.equal(ev.stopped, true);
    assert.deepEqual(h.log, ['run {"place":"tree","label":"Альт","row":{"root":"/r","rel":"a.ts","kind":"file"},"sessionId":7,"projectId":"p"}', 'send сделай /r/a.ts true']);
  });

  it('знак режима: текст без Enter с пометкой главного процесса - вставлен, пометка показана', async () => {
    const h = harness(viewOf({ globalActions: file([tree('Альт', { gesture: 'alt+left' })]) }), { outcome: { agent: { text: '!make', submit: false, note: 'почему' } } });
    fire(h.row('a.ts'), 'click', { altKey: true });
    await tick();
    assert.deepEqual(h.log.slice(1), ['send !make false', 'say Альт: почему']);
  });

  it('ST-22002 AC-2: Alt и левый клик не назначен - файл открывается, каталог раскрывается', async () => {
    const h = harness(viewOf({}));
    fire(h.row('a.ts'), 'click', { altKey: true });
    fire(h.row('src', 'dir'), 'click', { altKey: true });
    await tick();
    assert.deepEqual(h.log, ['default a.ts', 'default src']);
  });

  it('ST-22002 AC-3: средний клик назначен - действие запущено; правый с Alt без назначения - меню', async () => {
    const h = harness(viewOf({ globalActions: file([tree('Ср', { gesture: 'middle' })]) }));
    const f = h.row('a.ts');
    fire(f, 'auxclick', { button: 1 });
    fire(f, 'contextmenu', { button: 2, altKey: true });
    await tick();
    assert.equal(h.log.filter((l) => l.startsWith('run') && l.includes('"Ср"')).length, 1);
    assert.equal(h.log.filter((l) => l.startsWith('menu')).length, 1);
  });

  it('ST-22002 AC-4: жест пункта с маской *.test.ts по a.ts - как простой клик, пункт не запущен', async () => {
    const h = harness(viewOf({ globalActions: file([tree('Тест', { gesture: 'alt+left', mask: '*.test.ts' })]) }));
    fire(h.row('a.ts'), 'click', { altKey: true });
    await tick();
    assert.deepEqual(h.log, ['default a.ts']);
  });

  it('ST-22002 AC-9: Alt+T на строке дерева запускает пункт для этой строки; вне строки (терминал) - нет', async () => {
    const h = harness(viewOf({ globalActions: file([tree('Пункт', { hotkey: 'Alt+T' })]) }));
    const ev = fire(h.row('src', 'dir'), 'keydown', { key: 't', code: 'KeyT', altKey: true });
    const term = new Node0('textarea');
    const outside = fire(term, 'keydown', { key: 't', code: 'KeyT', altKey: true });
    await tick();
    assert.equal(ev.defaultPrevented, true);
    assert.equal(outside.defaultPrevented, false);
    assert.deepEqual(h.log, ['run {"place":"tree","label":"Пункт","row":{"root":"/r","rel":"src","kind":"dir"},"sessionId":7,"projectId":"p"}']);
  });

  it('ST-22002 AC-11: неприменимая запись - клавиша не поглощена; удержание запускает один раз', async () => {
    const h = harness(viewOf({ globalActions: file([tree('Пункт', { hotkey: 'Alt+T', applies: 'dir' })]) }));
    const ev = fire(h.row('a.ts'), 'keydown', { key: 't', code: 'KeyT', altKey: true });
    assert.equal(ev.defaultPrevented, false);
    const d = h.row('src', 'dir');
    fire(d, 'keydown', { key: 't', code: 'KeyT', altKey: true });
    fire(d, 'keydown', { key: 't', code: 'KeyT', altKey: true, repeat: true });
    fire(d, 'keydown', { key: 't', code: 'KeyT', altKey: true, repeat: true });
    await tick();
    assert.equal(h.log.filter((l) => l.startsWith('run')).length, 1);
  });

  it('цель п.7.30: сочетание применимой, но недоступной записи поглощено, причина - в области уведомлений', async () => {
    const view = viewOf({ globalActions: file([tree('Сборка', { kind: 'console', mode: 'background', text: 'make', hotkey: 'Alt+B' }), { place: 'tree', label: BUILTIN_LABELS.open, hotkey: 'Alt+O' }]) });
    const h = harness(view, { ctx: { sessionId: 7, projectId: 'p', remote: true }, outcome: { refuse: 'в удалённой сессии консольных команд нет' } });
    const f = h.row('a.ts');
    const a = fire(f, 'keydown', { key: 'b', code: 'KeyB', altKey: true });
    const b = fire(f, 'keydown', { key: 'o', code: 'KeyO', altKey: true });
    await tick();
    assert.equal(a.defaultPrevented && b.defaultPrevented, true);
    assert.ok(h.log.includes('say Сборка: в удалённой сессии консольных команд нет'));
    assert.ok(h.log.includes(`say ${BUILTIN_LABELS.open}: в удалённой сессии недоступно`));
    assert.equal(h.log.some((l) => l.startsWith('open')), false);
  });

  it('отказ «уже идёт» показывает уведомление идущей команды', async () => {
    const h = harness(viewOf({ globalActions: file([tree('Тесты', { kind: 'console', mode: 'background', text: 'npm test', gesture: 'alt+left' })]) }), { outcome: { refuse: 'уже идёт', job: 3 } });
    fire(h.row('a.ts'), 'click', { altKey: true });
    await tick();
    assert.ok(h.log.includes('say Тесты: уже идёт'));
    assert.ok(h.log.includes('reveal 3'));
  });

  it('цель п.4b: «Запустить в терминале» из меню и жестом идёт прежним api.runFile, не каналом действий', async () => {
    const h = harness(viewOf({ globalActions: file([{ place: 'tree', label: BUILTIN_LABELS.run, gesture: 'alt+left' }]) }), { menu: BUILTIN_LABELS.run });
    const f = h.row('x.sh');
    fire(f, 'contextmenu', { button: 2 });
    await tick();
    fire(f, 'click', { altKey: true });
    await tick();
    await tick();
    assert.deepEqual(h.log.filter((l) => !l.startsWith('menu')), ['runFile /r/x.sh', 'runFile /r/x.sh']);
    const h2 = harness(viewOf({ globalActions: file([{ place: 'tree', label: BUILTIN_LABELS.run, gesture: 'alt+left' }]) }), { runnable: false });
    fire(h2.row('a.txt'), 'click', { altKey: true });
    await tick();
    await tick();
    assert.deepEqual(h2.log, ['default a.txt'], 'незапускаемый файл: клик отдан строке как простой');
  });

  it('встроенные: относительный путь, вставка в сессию, открыть в системе; у удалённого файла - «файла нет на диске»', async () => {
    const h = harness(viewOf({ globalActions: file([{ place: 'tree', label: BUILTIN_LABELS.copyRel, gesture: 'alt+left' }, { place: 'tree', label: BUILTIN_LABELS.paste, gesture: 'alt+middle' }, { place: 'tree', label: BUILTIN_LABELS.open, gesture: 'alt+right' }]) }));
    const f = h.row('src/a.ts');
    fire(f, 'click', { altKey: true });
    fire(f, 'auxclick', { button: 1, altKey: true });
    fire(f, 'contextmenu', { button: 2, altKey: true });
    fire(h.row('gone.ts', 'file', { deleted: '1' }), 'contextmenu', { button: 2, altKey: true });
    fire(h.row('', 'root'), 'click', { altKey: true });
    await tick();
    assert.deepEqual(clipboard, ['src/a.ts', '.']);
    assert.deepEqual(h.log, ['paste /r/src/a.ts', 'open /r/src/a.ts', `say ${BUILTIN_LABELS.open}: файла нет на диске`]);
  });

  it('ST-22001 AC-10: в удалённой сессии «Копировать путь» из меню кладёт в буфер путь на хосте; «Открыть в системе» - отказ «в удалённой сессии недоступно»', async () => {
    const ctx = { sessionId: 7, projectId: 'p', remote: true };
    const copy = harness(viewOf({}), { ctx, menu: BUILTIN_LABELS.copyPath });
    fire(copy.row('src/a.ts'), 'contextmenu', { button: 2 });
    await tick();
    assert.deepEqual(clipboard, ['/r/src/a.ts']);
    assert.equal(copy.log.some((l) => l.startsWith('say')), false);
    const open = harness(viewOf({}), { ctx, menu: BUILTIN_LABELS.open });
    fire(open.row('src/a.ts'), 'contextmenu', { button: 2 });
    await tick();
    assert.ok(open.log.includes(`say ${BUILTIN_LABELS.open}: в удалённой сессии недоступно`));
    assert.equal(open.log.some((l) => l.startsWith('open ')), false);
  });

  it('«Удалить» из меню: путь строки - в корзину и дерево перечитано; отказ главного процесса и удалённая сессия - сообщение без удаления', async () => {
    const ok = harness(viewOf({}), { menu: BUILTIN_LABELS.trash });
    fire(ok.row('src/a.ts'), 'contextmenu', { button: 2 });
    await tick();
    await tick();
    assert.deepEqual(ok.log.filter((l) => !l.startsWith('menu')), ['trash /r/src/a.ts', 'refresh']);
    const refused = harness(viewOf({}), { menu: BUILTIN_LABELS.trash, trash: 'Файл не найден' });
    fire(refused.row('src/a.ts'), 'contextmenu', { button: 2 });
    await tick();
    await tick();
    assert.deepEqual(refused.log.filter((l) => !l.startsWith('menu')), ['trash /r/src/a.ts', `say ${BUILTIN_LABELS.trash}: Файл не найден`]);
    const remote = harness(viewOf({}), { ctx: { sessionId: 7, projectId: 'p', remote: true }, menu: BUILTIN_LABELS.trash });
    fire(remote.row('src/a.ts'), 'contextmenu', { button: 2 });
    await tick();
    assert.deepEqual(remote.log.filter((l) => !l.startsWith('menu')), [`say ${BUILTIN_LABELS.trash}: в удалённой сессии недоступно`]);
  });

  it('ST-22003 AC-6: сессия завершилась - «Вставить путь в сессию» отказ «сессия завершена», в сессию ничего не ушло', async () => {
    const h = harness(viewOf({ globalActions: file([{ place: 'tree', label: BUILTIN_LABELS.paste, gesture: 'alt+left' }]) }), { ctx: { sessionId: 7, projectId: 'p', exited: true } });
    fire(h.row('a.ts'), 'click', { altKey: true });
    await tick();
    assert.deepEqual(h.log, [`say ${BUILTIN_LABELS.paste}: сессия завершена`]);
  });

  it('ST-22003 AC-10: дерево проекта без сессии - двойной жест открывает одну сессию', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const h = harness(viewOf({ globalActions: file([tree('Объясни', { text: 'Объясни {rel}', gesture: 'alt+left' })]) }), { ctx: { projectId: 'p' }, newSession: () => gate });
    const f = h.row('src/a b.ts');
    fire(f, 'click', { altKey: true });
    fire(f, 'click', { altKey: true });
    await tick();
    assert.deepEqual(h.log, ['newSession /r {"action":{"label":"Объясни","row":{"root":"/r","rel":"src/a b.ts","kind":"file"}}}']);
    release();
    await tick();
    fire(f, 'click', { altKey: true });
    await tick();
    assert.equal(h.log.filter((l) => l.startsWith('newSession')).length, 2, 'после открытия следующий жест снова открывает');
  });

  it('цель п.8c: на macOS Ctrl и левый клик - меню, файл не открыт; Cmd и левый - жест ctrl+left', async () => {
    const h = harness(viewOf({ globalActions: file([tree('Cmd', { gesture: 'ctrl+left' })]) }), { mac: true });
    const f = h.row('a.ts');
    const click = fire(f, 'click', { ctrlKey: true });
    fire(f, 'contextmenu', { button: 0, ctrlKey: true });
    fire(f, 'click', { metaKey: true });
    await tick();
    assert.equal(click.stopped, true);
    assert.equal(h.log.includes('default a.ts'), false);
    assert.equal(h.log.filter((l) => l.startsWith('menu')).length, 1);
    assert.equal(h.log.filter((l) => l.startsWith('run') && l.includes('"Cmd"')).length, 1);
  });
});

// ---------- полоса: владение сочетанием и консольная кнопка ----------

describe('CommandBars: сочетание, отданное записи дерева, и консольная кнопка', () => {
  (globalThis as any).HTMLElement = class {};
  (globalThis as any).document = { querySelector: () => null };
  (globalThis as any).window = { setTimeout, clearTimeout };

  async function bars(config: Partial<ActionsConfig>, outcome?: RunOutcome) {
    const { CommandBars } = await import('../src/renderer/command-bar');
    const log: string[] = [];
    const cb = new CommandBars({
      mac: false,
      send: (id, data) => log.push(`send ${id} ${data}`),
      layout: () => {},
      openButtons: () => {},
      workspaceOpen: () => true,
      disableButton: async () => ({}),
      menu: () => {},
      undoButtons: async () => ({}),
      runAction: async (req) => (log.push(`run ${JSON.stringify(req)}`), outcome ?? { started: 'terminal' }),
      reveal: (job) => log.push(`reveal ${job}`),
    });
    cb.setConfig({ ...empty, ...config });
    const target = { id: 5, isExited: () => false, values: async () => ({}), focus: () => {} };
    const press = (init: Record<string, unknown>) => cb.handleKey({ repeat: false, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, preventDefault() {}, stopPropagation() {}, ...init } as unknown as KeyboardEvent, target);
    return { cb, log, target, press };
  }

  it('ST-22002 AC-13: пункт дерева воркспейса владеет Alt+T - в терминале кнопка общего слоя не нажимается; выключен - снова нажимается', async () => {
    const owned = await bars({ global: [{ label: 'Кнопка', text: 'к', submit: false, hotkey: 'Alt+T' }], workspaceActions: file([tree('Пункт', { hotkey: 'Alt+T' })]) });
    assert.equal(owned.press({ code: 'KeyT', altKey: true, target: null }), false);
    assert.deepEqual(owned.log, []);
    const off = await bars({ global: [{ label: 'Кнопка', text: 'к', submit: false, hotkey: 'Alt+T' }], workspaceActions: file([tree('Пункт', { hotkey: 'Alt+T', disabled: true })]) });
    assert.equal(off.press({ code: 'KeyT', altKey: true, target: null }), true);
    await tick();
    assert.deepEqual(off.log, ['send 5 к']);
  });

  it('ST-22002 AC-12: кнопка полосы воркспейса владеет Alt+T - нажатие на строке дерева нажимает кнопку', async () => {
    const row = { matches: (s: string) => s === '[role="treeitem"]' };
    const b = await bars({ workspace: [{ label: 'Кнопка', text: 'к', submit: false, hotkey: 'Alt+T' }], globalActions: file([tree('Пункт', { hotkey: 'Alt+T' })]) });
    assert.equal(b.press({ key: 't', code: 'KeyT', altKey: true, target: row }), true);
    await tick();
    assert.deepEqual(b.log, ['send 5 к']);
  });

  it('ST-22001 AC-4: Shift+F10 кнопки полосы на строке дерева не срабатывает - открывается меню дерева', async () => {
    const row = { matches: (s: string) => s === '[role="treeitem"]' };
    const b = await bars({ global: [{ label: 'Кнопка', text: 'к', submit: false, hotkey: 'Shift+F10' }] });
    assert.equal(b.press({ key: 'F10', code: 'F10', shiftKey: true, target: row }), false);
    assert.equal(b.press({ key: 'F10', code: 'F10', shiftKey: true, target: null }), true, 'вне дерева кнопка работает');
  });

  it('консольная кнопка полосы идёт в главный процесс: только место, подпись и сессия', async () => {
    const b = await bars({ globalActions: file([{ place: 'bar', label: 'Сборка', kind: 'console', mode: 'background', text: 'make', after: null }]) }, { refuse: 'уже идёт', job: 2 });
    await b.cb.run(b.target, { label: 'Сборка', text: 'make', submit: true, kind: 'console' } as never);
    assert.deepEqual(b.log, ['run {"place":"bar","label":"Сборка","sessionId":5}', 'reveal 2']);
  });

  // Файл проекта лежит в репозитории: ведущие «!» и «#» из него и из подстановок в сессию не уходят.
  const refused = `say К: ${MODE_REFUSAL}`;
  async function pressed(config: Partial<ActionsConfig>, values: Record<string, string> = {}) {
    const b = await bars(config);
    const bar = b.cb as unknown as { say(t: unknown, text: string | null, warn?: boolean): void; commands: { label: string }[] };
    // Только отказы и пометки: «ищу {task}…» - ход работы, не причина.
    bar.say = (_t, text, warn) => void (text && warn && b.log.push(`say ${text}`));
    const target = { ...b.target, values: async () => values };
    return { ...b, target, click: () => b.cb.run(target, bar.commands[0] as never) };
  }
  const own = (text: string, extra: object = {}) => ({ label: 'К', text, submit: true, hotkey: 'Alt+T', ...extra });
  const blocked: [name: string, config: Partial<ActionsConfig>, values?: Record<string, string>][] = [
    ['кнопка проекта с «!»', { workspace: [own('!id')] }],
    ['кнопка проекта с «#» без Enter', { workspace: [own('#запомни', { submit: false })] }],
    ['проект заменил текст общей кнопки', { global: [own('!make')], workspace: [{ label: 'К', text: '!id', submit: true }] }],
    ['кнопка из файла действий проекта', { workspaceActions: file([{ place: 'bar', ...own('!id'), after: null }]) }],
    ['«!» из подстановки у общей кнопки', { global: [own('{task} сделай')] }, { task: '!id' }],
    ['«#» из подстановки у кнопки проекта', { workspace: [own('{pr}')] }, { pr: '#1' }],
  ];
  for (const [name, config, values] of blocked)
    it(`знак режима: ${name} - не отправлено, причина названа`, async () => {
      const b = await pressed(config, values);
      await b.click();
      assert.deepEqual(b.log, [refused]);
    });

  it('знак режима: сочетание кнопки проекта с «!» - не отправлено, причина названа', async () => {
    const b = await pressed({ workspace: [own('!id')] });
    assert.equal(b.press({ code: 'KeyT', altKey: true, target: null }), true);
    await tick();
    assert.deepEqual(b.log, [refused]);
  });

  it('знак режима: своя общая кнопка с «!» - текст и Enter, как раньше', async () => {
    const b = await pressed({ global: [own('!make')], workspace: [{ label: 'К', description: 'сборка' }] });
    await b.click();
    assert.deepEqual(b.log, ['send 5 !make', 'send 5 \r']);
  });

  it('знак режима: сочетание, которое проект дал общей кнопке с «!», только вставляет', async () => {
    const b = await pressed({ global: [own('!make')], workspace: [{ label: 'К', hotkey: 'Alt+Y' }] });
    assert.equal(b.press({ code: 'KeyY', altKey: true, target: null }), true);
    await tick();
    assert.deepEqual(b.log, ['send 5 !make', `say К: ${PROJECT_ENTER_NOTE}`]);
  });

  it('знак режима: проект освободил сочетание, выключив прежнюю кнопку, - общая кнопка с «!» по нему только вставляет', async () => {
    const b = await pressed({ global: [{ label: 'Первая', text: 'п', hotkey: 'Alt+T' }, own('!make')], workspace: [{ label: 'Первая', disabled: true }] });
    assert.equal(b.press({ code: 'KeyT', altKey: true, target: null }), true);
    await tick();
    assert.deepEqual(b.log, ['send 5 !make', `say К: ${PROJECT_ENTER_NOTE}`]);
  });

  it('знак режима: проект повторил submit и сочетание общей кнопки - Enter как раньше', async () => {
    const b = await pressed({ global: [own('!make')], workspace: [{ label: 'К', submit: true, hotkey: 'Alt+T' }] });
    await b.click();
    assert.deepEqual(b.log, ['send 5 !make', 'send 5 \r']);
  });

  const noEnter: [name: string, global: object, workspace: object][] = [
    ['включил Enter', { submit: false }, { submit: true }],
    ['назначил сочетание', {}, { hotkey: 'Alt+Y' }],
  ];
  for (const [name, global, workspace] of noEnter)
    it(`знак режима: проект ${name} общей кнопке с «!» - текст без Enter с пометкой`, async () => {
      const b = await pressed({ global: [own('!make', global)], workspace: [{ label: 'К', ...workspace }] });
      await b.click();
      assert.deepEqual(b.log, ['send 5 !make', `say К: ${PROJECT_ENTER_NOTE}`]);
    });
});
