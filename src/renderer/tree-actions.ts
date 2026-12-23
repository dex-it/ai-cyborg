// Строка дерева и действия фичи 22: клик и клавиша -> жест, меню или сочетание; встроенные действия исполняет интерфейс.

import { applicable, BUILTIN_LABELS, type ActionRecord, type Gesture, type RowRef } from '../shared/actions';
import { hotkeyMatches, parseHotkey, sameLabel } from '../main/commands';
import type { ActionsView } from '../main/action-layers';
import type { MenuRequest } from '../main/action-menu';
import type { RunOutcome, RunRequest } from '../main/action-run';

export type { MenuRequest, RunOutcome, RunRequest };

export type ClickKind = { gesture: Gesture } | { plain: 'left' | 'middle' | 'right' };

export interface ClickLike {
  button: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

const BUTTONS = ['left', 'middle', 'right'] as const;

/** Клик -> жест; два модификатора или модификатор вне перечня - простой клик той же кнопкой; на macOS Ctrl и левый - правый клик (FR-22006). */
export function clickKind(e: ClickLike, mac: boolean): ClickKind {
  const button = BUTTONS[e.button] ?? 'left';
  if (mac && e.ctrlKey && !e.metaKey && e.button === 0) return { plain: 'right' };
  const ctrl = mac ? e.metaKey : e.ctrlKey;
  const foreign = mac ? e.ctrlKey : e.metaKey;
  const mods = [e.shiftKey ? 'shift' : '', ctrl ? 'ctrl' : '', e.altKey ? 'alt' : ''].filter(Boolean);
  if (foreign || mods.length > 1) return { plain: button };
  if (!mods.length) return button === 'middle' ? { gesture: 'middle' } : { plain: button };
  return { gesture: `${mods[0]}+${button}` as Gesture };
}

export type ClickDecision = { run: string } | { menu: true } | { default: true };
export interface RowLike {
  kind: RowRef['kind'];
  name: string;
}

const isRunBuiltin = (rec: ActionRecord): boolean => rec.kind === 'builtin' && rec.label === BUILTIN_LABELS.run;

/** Запись, которой жест назначен и которая применима к строке; runnable false - «Запустить в терминале» неприменим. */
function gestureOwner(g: Gesture, row: RowLike, tree: readonly ActionRecord[], runnable: boolean | undefined): ActionRecord | undefined {
  return tree.find((r) => r.place === 'tree' && !r.disabled && r.gesture === g && applicable(r, row) && !(isRunBuiltin(r) && runnable === false));
}

/** Жест без применимой записи - простой клик той же кнопкой (D-27, D-62); простой средний клик тоже жест. */
export function decideClick(kind: ClickKind, row: RowLike, tree: readonly ActionRecord[], runnable?: boolean): ClickDecision {
  let button: 'left' | 'middle' | 'right';
  if ('gesture' in kind) {
    const rec = gestureOwner(kind.gesture, row, tree, runnable);
    if (rec) return { run: rec.label };
    if (kind.gesture === 'middle') return { default: true };
    button = kind.gesture.slice(kind.gesture.indexOf('+') + 1) as typeof button;
  } else button = kind.plain;
  if (button === 'right') return { menu: true };
  if (button === 'middle') {
    const rec = gestureOwner('middle', row, tree, runnable);
    if (rec) return { run: rec.label };
  }
  return { default: true };
}

export interface KeyLike {
  key: string;
  code: string;
  repeat: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/** Shift+F10 и клавиша меню: на строке дерева открывают меню раньше любого сочетания (FR-22007, D-63). */
export const isMenuKey = (e: Pick<KeyLike, 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>): boolean =>
  e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey);

/** Сочетание, которым владеет кнопка полосы (FR-22002), и неприменимая к строке запись идут дальше. */
export function decideKey(e: KeyLike, row: RowLike, view: Pick<ActionsView, 'records'>, mac: boolean): { menu: true } | { run: string } | { pass: true } {
  if (e.repeat) return { pass: true };
  if (isMenuKey(e)) return { menu: true };
  for (const rec of view.records) {
    if (!rec.hotkey || rec.disabled) continue;
    const hotkey = parseHotkey(rec.hotkey, mac);
    if ('error' in hotkey || !hotkeyMatches(hotkey, e)) continue;
    if (rec.place !== 'tree') return { pass: true };
    return applicable(rec, row) ? { run: rec.label } : { pass: true };
  }
  return { pass: true };
}

/** Каналы окна, которыми пользуется дерево: та же форма, что у window.cyborg. */
export interface TreeActionsApi {
  actionMenu(req: MenuRequest): Promise<string | null>;
  runAction(req: RunRequest): Promise<RunOutcome>;
  openPath(file: string): Promise<void>;
  runFile(file: string): Promise<void>;
  runnable(file: string): Promise<boolean>;
  /** В корзину; строка - причина отказа, null - удалено. */
  trashPath(file: string): Promise<string | null>;
}

export interface TreeActionsDeps {
  mac: boolean;
  view(): ActionsView;
  /** remote и exited нужны встроенным, которые исполняет интерфейс: главный процесс их не видит. */
  ctx(): { sessionId?: number; projectId: string; remote?: boolean; exited?: boolean };
  api: TreeActionsApi;
  send(text: string, submit: boolean): void;
  paste(paths: string[]): void;
  newSession(root: string, start: { action: { label: string; row: RowRef } }): Promise<void>;
  say(text: string): void;
  reveal(job: number): void;
  rowAlive(key: string): boolean;
  /** Перечитать дерево после изменения на диске. */
  refresh(): void;
}

const ITEM = '[role="treeitem"]';
const SEP = '\u0001';

interface RowInfo {
  key: string;
  ref: RowRef;
  name: string;
  path: string;
  deleted: boolean;
}

/** Строка дерева по разметке tree.ts: ключ «корень SEP путь», класс root/dir/file, пометка удалённого файла. */
export function rowInfo(row: HTMLElement): RowInfo | null {
  const key = row.dataset.key;
  if (key === undefined || !key.includes(SEP)) return null;
  const root = key.slice(0, key.indexOf(SEP));
  const rel = key.slice(key.indexOf(SEP) + 1);
  const kind: RowRef['kind'] = row.classList.contains('root') ? 'root' : row.classList.contains('dir') ? 'dir' : 'file';
  const base = (p: string): string => p.slice(p.replace(/\/+$/, '').lastIndexOf('/') + 1).replace(/\/+$/, '') || p;
  return { key, ref: { root, rel: rel || '.', kind }, name: rel ? base(rel) : base(root), path: rel ? `${root}/${rel}` : root, deleted: row.dataset.deleted === '1' };
}

/** Причина, по которой встроенное действие сейчас не выполнить (FR-22003); null - можно. */
export function builtinReason(label: string, row: RowInfo, ctx: ReturnType<TreeActionsDeps['ctx']>): string | null {
  if (label === BUILTIN_LABELS.paste) {
    if (ctx.sessionId === undefined) return 'нет открытой сессии';
    return ctx.exited ? 'сессия завершена' : null;
  }
  if (label === BUILTIN_LABELS.open || label === BUILTIN_LABELS.run || label === BUILTIN_LABELS.trash) {
    if (ctx.remote) return 'в удалённой сессии недоступно';
    if (row.deleted) return 'файла нет на диске';
  }
  return null;
}

/** Фаза захвата: жест перехватывает клик раньше открытия файла и раскрытия каталога (FR-22006). */
export function bindTreeActions(container: HTMLElement, deps: TreeActionsDeps): void {
  const opening = new Set<string>();
  let keyMenuAt = 0;

  const rowOf = (target: EventTarget | null): HTMLElement | null => {
    const node = target as HTMLElement | null;
    const row = node?.closest?.<HTMLElement>(ITEM) ?? null;
    if (!row || !container.contains(row)) return null;
    // Кнопка ветки внутри строки корня управляется сама.
    const button = node?.closest?.('button');
    return button && row.contains(button) ? null : row;
  };
  const treeRecords = (): ActionRecord[] => deps.view().records.filter((r) => r.place === 'tree');
  const stop = (e: Event): void => {
    e.preventDefault();
    e.stopPropagation();
  };

  async function builtin(label: string, info: RowInfo): Promise<void> {
    const ctx = deps.ctx();
    const reason = builtinReason(label, info, ctx);
    if (reason) return deps.say(`${label}: ${reason}`);
    if (label === BUILTIN_LABELS.copyPath) await navigator.clipboard.writeText(info.path);
    else if (label === BUILTIN_LABELS.copyRel) await navigator.clipboard.writeText(info.ref.rel);
    else if (label === BUILTIN_LABELS.paste) deps.paste([info.path]);
    else if (label === BUILTIN_LABELS.open) await deps.api.openPath(info.path);
    else if (label === BUILTIN_LABELS.run) await deps.api.runFile(info.path);
    else if (label === BUILTIN_LABELS.trash) {
      const error = await deps.api.trashPath(info.path);
      if (error) return deps.say(`${label}: ${error}`);
      deps.refresh();
    }
  }

  async function execute(label: string, info: RowInfo): Promise<void> {
    const rec = treeRecords().find((r) => sameLabel(r.label, label));
    try {
      if (rec?.kind === 'builtin') return await builtin(rec.label, info);
      const ctx = deps.ctx();
      if (rec?.kind === 'agent' && ctx.sessionId === undefined) {
        // Пока сессия открывается, повтор той же записи по той же строке второй не открывает (D-54).
        const guard = JSON.stringify([rec.label.toLowerCase(), info.ref.root, info.ref.rel]);
        if (opening.has(guard)) return;
        opening.add(guard);
        try {
          await deps.newSession(info.ref.root, { action: { label: rec.label, row: info.ref } });
        } finally {
          opening.delete(guard);
        }
        return;
      }
      const out = await deps.api.runAction({ place: 'tree', label, row: info.ref, ...(ctx.sessionId !== undefined ? { sessionId: ctx.sessionId } : {}), projectId: ctx.projectId });
      if ('agent' in out) {
        deps.send(out.agent.text, out.agent.submit);
        if (out.agent.note) deps.say(`${label}: ${out.agent.note}`);
      } else if ('refuse' in out) {
        deps.say(`${label}: ${out.refuse}`);
        if (out.job !== undefined) deps.reveal(out.job);
      }
    } catch (error) {
      deps.say(`${label}: ${(error as Error).message}`);
    }
  }

  async function openMenu(info: RowInfo): Promise<void> {
    const ctx = deps.ctx();
    let label: string | null;
    try {
      label = await deps.api.actionMenu({ row: info.ref, ...(ctx.sessionId !== undefined ? { sessionId: ctx.sessionId } : {}), projectId: ctx.projectId });
    } catch (error) {
      return deps.say((error as Error).message);
    }
    if (label === null) return;
    if (!deps.rowAlive(info.key)) return deps.say(`${label}: строки больше нет`);
    await execute(label, info);
  }

  async function apply(decision: ClickDecision, kind: ClickKind, row: HTMLElement, info: RowInfo): Promise<void> {
    if ('menu' in decision) return openMenu(info);
    if ('default' in decision) {
      // Клик уже перехвачен, пока проверялась запускаемость: левый отдаётся строке заново, без модификаторов.
      if (('gesture' in kind ? kind.gesture : kind.plain).endsWith('left')) row.click();
      return;
    }
    const rec = treeRecords().find((r) => sameLabel(r.label, decision.run));
    if (rec && isRunBuiltin(rec) && !(await deps.api.runnable(info.path))) {
      return apply(decideClick(kind, { kind: info.ref.kind, name: info.name }, treeRecords(), false), kind, row, info);
    }
    await execute(decision.run, info);
  }

  const onMouse = (e: MouseEvent): void => {
    if (e.button > 2) return;
    const row = rowOf(e.target);
    if (e.type === 'contextmenu') {
      if (!container.contains(e.target as Node)) return;
      e.preventDefault();
      if (!row) return;
      e.stopPropagation();
    }
    if (!row) return;
    const info = rowInfo(row);
    if (!info) return;
    if (e.type === 'auxclick' && e.button !== 1) return;
    // Меню с клавиатуры уже открыто по keydown; contextmenu от той же клавиши его не дублирует.
    if (e.type === 'contextmenu' && e.button === 0 && !(deps.mac && e.ctrlKey)) {
      if (Date.now() - keyMenuAt < 1000) return;
      void openMenu(info);
      return;
    }
    const kind = clickKind(e, deps.mac);
    if (e.type === 'click' && 'plain' in kind && kind.plain === 'right') return stop(e);
    const rowLike = { kind: info.ref.kind, name: info.name };
    const decision = decideClick(kind, rowLike, treeRecords());
    if ('default' in decision) return;
    if (e.type === 'click' && 'menu' in decision) return stop(e);
    stop(e);
    void apply(decision, kind, row, info);
  };

  const onKey = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement | null;
    if (!target?.matches?.(ITEM) || !container.contains(target)) return;
    const info = rowInfo(target);
    if (!info) return;
    const decision = decideKey(e, { kind: info.ref.kind, name: info.name }, deps.view(), deps.mac);
    if ('pass' in decision) return;
    stop(e);
    if ('menu' in decision) {
      keyMenuAt = Date.now();
      void openMenu(info);
      return;
    }
    const rec = treeRecords().find((r) => sameLabel(r.label, decision.run));
    if (rec && isRunBuiltin(rec)) {
      void deps.api.runnable(info.path).then((ok) => (ok ? execute(decision.run, info) : undefined));
      return;
    }
    void execute(decision.run, info);
  };

  container.addEventListener('click', onMouse, true);
  container.addEventListener('auxclick', onMouse, true);
  container.addEventListener('contextmenu', onMouse, true);
  container.addEventListener('keydown', onKey, true);
}
