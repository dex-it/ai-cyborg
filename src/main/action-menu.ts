import { applicable, BUILTIN_LABELS, gestureLabel, type ActionRecord, type RowRef } from '../shared/actions';
import type { ActionsView } from './action-layers';
import { checkRowPath, staticReason, treeValues, type ValueCtx, type ValuePorts } from './action-values';

/** Запрос меню от окна: строка дерева и контекст сессии либо проекта (окно передаёт только их, NFR-22002). */
export interface MenuRequest {
  row: RowRef;
  sessionId?: number;
  projectId: string;
}

/** Пункт системного меню; label null - пункт «Нет действий» либо разделитель групп; hint - сочетание и жест, подсказка пункта на macOS. */
export interface MenuItem {
  label: string | null;
  text: string;
  enabled: boolean;
  hint?: string;
  separator?: true;
}

export interface MenuDeps {
  view(): ActionsView;
  ctx(req: MenuRequest): Promise<ValueCtx>;
  ports: ValuePorts;
  runnable(path: string): Promise<boolean>;
  popup(items: MenuItem[]): Promise<string | null>;
  mac: boolean;
}

/** «<подпись> - <причина>»: сочетание и жест в текст не входят, системное меню Linux не умеет их приглушить. */
export function menuText(rec: ActionRecord, reason: string | null): string {
  return reason ? `${rec.label} - ${reason}` : rec.label;
}

/** «<сочетание> · <жест>»; сочетание - как записано, жест - подписью платформы; ни того ни другого - undefined. */
export function menuHint(rec: ActionRecord, mac: boolean): string | undefined {
  const keys = [rec.hotkey, rec.gesture ? gestureLabel(rec.gesture, mac) : undefined].filter((k): k is string => !!k);
  return keys.length ? keys.join(' · ') : undefined;
}

const FILE_BUILTINS: readonly string[] = [BUILTIN_LABELS.open, BUILTIN_LABELS.run, BUILTIN_LABELS.trash];
const PATH_BUILTINS: readonly string[] = [BUILTIN_LABELS.copyPath, BUILTIN_LABELS.copyRel, BUILTIN_LABELS.paste];
const SEPARATOR: MenuItem = { label: null, text: '', enabled: false, separator: true };

/** Группа пункта: 0 - действия с файлом, 1 - путь строки, 2 - остальное. */
function menuGroup(rec: ActionRecord): number {
  if (rec.kind !== 'builtin') return rec.applies === 'file' ? 0 : 2;
  return FILE_BUILTINS.includes(rec.label) ? 0 : PATH_BUILTINS.includes(rec.label) ? 1 : 2;
}

/** Пункты меню строки: группы через разделитель, внутри группы - порядок набора; runnable - показать ли «Запустить в терминале». */
export function menuItems(records: ActionRecord[], row: RowRef, reasons: ReadonlyMap<string, string | null>, runnable: boolean, mac: boolean): MenuItem[] {
  const name = treeValues(row).name;
  const groups: MenuItem[][] = [[], [], []];
  for (const rec of records) {
    if (rec.place !== 'tree' || !applicable(rec, { kind: row.kind, name })) continue;
    if (rec.kind === 'builtin' && rec.label === BUILTIN_LABELS.run && !runnable) continue;
    const reason = reasons.get(rec.label) ?? null;
    const hint = menuHint(rec, mac);
    groups[menuGroup(rec)].push({ label: rec.label, text: menuText(rec, reason), enabled: reason === null, ...(hint ? { hint } : {}) });
  }
  // «Удалить» замыкает группу файла: пользовательские пункты не должны вставать после него.
  groups[0].sort((a, b) => Number(a.label === BUILTIN_LABELS.trash) - Number(b.label === BUILTIN_LABELS.trash));
  const items = groups.filter((g) => g.length).flatMap((g, i) => (i ? [SEPARATOR, ...g] : g));
  return items.length ? items : [{ label: null, text: 'Нет действий', enabled: false }];
}

const isRow = (v: unknown): v is RowRef => {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return typeof r.root === 'string' && r.root !== '' && typeof r.rel === 'string' && (r.kind === 'file' || r.kind === 'dir' || r.kind === 'root');
};

function parseMenuRequest(req: unknown): MenuRequest {
  if (typeof req !== 'object' || req === null) throw new Error('запрос меню не задан');
  const r = req as Record<string, unknown>;
  if (!isRow(r.row) || typeof r.projectId !== 'string') throw new Error('запрос меню неверен');
  if (r.sessionId !== undefined && !Number.isInteger(r.sessionId)) throw new Error('запрос меню неверен');
  return { row: r.row, projectId: r.projectId, sessionId: r.sessionId as number | undefined };
}

/** Открывает меню строки и возвращает подпись выбранного пункта (null - отмена или выключенный пункт). */
export async function openMenu(req: unknown, deps: MenuDeps): Promise<string | null> {
  const menu = parseMenuRequest(req);
  const row = menu.row;
  const base = await deps.ctx(menu);
  // Строка пришла из окна: в контекст (подстановки пути, git и диск) она попадает после той же сверки корня, что и при запуске.
  const outside = await checkRowPath(row, base.roots, base.session?.remote === true, deps.ports, base.session?.cwd);
  const ctx: ValueCtx = outside ? base : { ...base, row };
  const name = treeValues(row).name;
  const records = deps.view().records.filter((r) => r.place === 'tree' && applicable(r, { kind: row.kind, name }));
  const reasons = new Map<string, string | null>();
  await Promise.all(records.map(async (r) => reasons.set(r.label, outside && r.kind !== 'builtin' ? outside : await staticReason(r, ctx, deps.ports))));
  // Единственная проверка на диск в меню - запускаемость; отсутствующий или удалённый файл пункт не скрывает (D-58).
  const hasRun = records.some((r) => r.kind === 'builtin' && r.label === BUILTIN_LABELS.run);
  let runnable = false;
  if (hasRun) {
    const path = treeValues(row).path;
    const remote = ctx.session?.remote === true;
    runnable = remote || !(await deps.ports.exists(path)) || (await deps.runnable(path));
  }
  return deps.popup(menuItems(records, row, reasons, runnable, deps.mac));
}
