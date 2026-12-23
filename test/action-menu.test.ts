import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MrListResult } from '../src/main/mrs';
import { treeValues, type SessionInfo, type ValueCtx, type ValuePorts } from '../src/main/action-values';
import { menuHint, menuItems, menuText, openMenu, type MenuItem, type MenuRequest } from '../src/main/action-menu';
import type { ActionsView } from '../src/main/action-layers';
import { BUILTIN_LABELS, BUILTIN_TREE, gestureLabel, type ActionRecord, type RowRef } from '../src/shared/actions';

const ROOT = '/w/proj';
const file = (rel: string): RowRef => ({ root: ROOT, rel, kind: 'file' });
const dir = (rel: string): RowRef => ({ root: ROOT, rel, kind: 'dir' });
const rootRow: RowRef = { root: ROOT, rel: '.', kind: 'root' };
const session = (over: Partial<SessionInfo> = {}): SessionInfo => ({ id: 7, remote: false, exited: false, cwd: ROOT, task: null, mr: null, ...over });
const agent = (over: Partial<ActionRecord> = {}): ActionRecord => ({
  place: 'tree', label: 'Проверить', kind: 'agent', text: 'проверь {rel}', submit: true, applies: 'any', from: 'workspace', disabled: false, ...over,
});
const consoleRec = (over: Partial<ActionRecord> = {}): ActionRecord => ({
  place: 'tree', label: 'Сборка', kind: 'console', mode: 'terminal', text: 'make', submit: true, applies: 'any', from: 'workspace', disabled: false, ...over,
});
const view = (records: ActionRecord[]): ActionsView => ({ bar: [], tree: [], records, issues: [], problems: [] });

interface Setup { records?: ActionRecord[]; session?: SessionInfo; existing?: string[]; runnable?: boolean; pick?: string | null; roots?: string[]; onBranch?: (root: string) => void }
const open = async (req: MenuRequest, s: Setup = {}) => {
  const existing = new Set(s.existing ?? [treeValues(req.row).path]);
  const shown: MenuItem[][] = [];
  // Контекст без строки, как у actionCtx главного процесса: строку в него кладёт само меню.
  const ctx: ValueCtx = { projectId: 'p', place: 'tree', roots: s.roots ?? [ROOT], session: s.session };
  const ports: ValuePorts = {
    branch: async (root: string) => { s.onBranch?.(root); return 'main'; },
    prs: async () => ({ mrs: [], enabled: { github: true, gitlab: false } }) as unknown as MrListResult,
    allows: async () => true,
    exists: async (p: string) => existing.has(p),
  };
  const label = await openMenu(req, {
    view: () => view(s.records ?? BUILTIN_TREE),
    ctx: async () => ctx,
    ports,
    runnable: async () => s.runnable ?? false,
    popup: async (items) => { shown.push(items); return s.pick ?? null; },
    mac: false,
  });
  return { items: shown[0], label };
};
const byLabel = (items: MenuItem[], label: string) => items.find((i) => i.label === label);
const actions = (items: MenuItem[]) => items.filter((i) => !i.separator);

describe('action-menu', () => {
  it('ST-22001 AC-1: маска *.test.ts - пункт у a.test.ts и нет у a.ts', async () => {
    const rec = agent({ label: 'Тесты файла', applies: 'file', mask: '*.test.ts' });
    const yes = await open({ row: file('a.test.ts'), projectId: 'p' }, { records: [rec] });
    const no = await open({ row: file('a.ts'), projectId: 'p' }, { records: [rec] });
    assert.ok(byLabel(yes.items, 'Тесты файла'));
    assert.deepEqual(no.items, [{ label: null, text: 'Нет действий', enabled: false }]);
  });

  it('ST-22001 AC-6: у скрипта с битом исполнения шесть пунктов, у текстового файла пять', async () => {
    const script = await open({ row: file('run.sh'), projectId: 'p' }, { session: session(), runnable: true });
    const text = await open({ row: file('a.md'), projectId: 'p' }, { session: session(), runnable: false });
    assert.equal(actions(script.items).length, 6);
    assert.equal(actions(text.items).length, 5);
    assert.equal(byLabel(text.items, BUILTIN_LABELS.run), undefined);
  });

  it('ST-22001 AC-8: пункт, которого нет в наборе (выключен в слоях), в меню не показан', async () => {
    const records = BUILTIN_TREE.filter((r) => r.label !== BUILTIN_LABELS.copyRel);
    const { items } = await open({ row: file('a.ts'), projectId: 'p' }, { records, session: session() });
    assert.equal(byLabel(items, BUILTIN_LABELS.copyRel), undefined);
    assert.ok(byLabel(items, BUILTIN_LABELS.copyPath));
  });

  it('ST-22001 AC-10: в удалённой сессии консольный пункт выключен с причиной, «Копировать путь» работает', async () => {
    const records = [consoleRec(), ...BUILTIN_TREE];
    const { items } = await open({ row: file('a.ts'), projectId: 'p' }, { records, session: session({ remote: true }) });
    const c = byLabel(items, 'Сборка')!;
    assert.equal(c.enabled, false);
    assert.match(c.text, / - в удалённой сессии консольных команд нет$/);
    for (const l of [BUILTIN_LABELS.open, BUILTIN_LABELS.run]) {
      const it = byLabel(items, l)!;
      assert.equal(it.enabled, false);
      assert.match(it.text, / - в удалённой сессии недоступно$/);
    }
    const copy = byLabel(items, BUILTIN_LABELS.copyPath)!;
    assert.equal(copy.enabled, true);
    assert.equal(copy.text.includes(' - '), false);
  });

  it('ST-22001 AC-11: файла нет на диске - «Открыть в системе» и «Запустить в терминале» выключены', async () => {
    const { items } = await open({ row: file('gone.sh'), projectId: 'p' }, { session: session(), existing: [], runnable: false });
    for (const l of [BUILTIN_LABELS.open, BUILTIN_LABELS.run]) {
      const it = byLabel(items, l)!;
      assert.equal(it.enabled, false);
      assert.match(it.text, / - файла нет на диске$/);
    }
  });

  it('ST-22001 AC-12: подстановка {task} без значения - пункт виден выключенным с причиной «нет значения {task}»', async () => {
    const rec = agent({ label: 'К задаче', text: 'делай {task}' });
    const { items } = await open({ row: file('a.ts'), projectId: 'p' }, { records: [rec], session: session({ task: null }) });
    const it = byLabel(items, 'К задаче')!;
    assert.equal(it.enabled, false);
    assert.match(it.text, / - нет значения \{task\}/);
  });

  it('подстановки пути берутся из строки меню: пункт с {root} у корня и с {path} у файла включены', async () => {
    const pull = consoleRec({ label: 'Обновить', text: 'git -C {root} pull --ff-only', applies: 'root' });
    const check = agent({ label: 'Проверить', text: 'проверь {path} в {dir}' });
    const atRoot = await open({ row: rootRow, projectId: 'p' }, { records: [pull, check], session: session() });
    const atFile = await open({ row: file('src/a.ts'), projectId: 'p' }, { records: [check], session: session() });
    for (const it of [byLabel(atRoot.items, 'Обновить')!, byLabel(atRoot.items, 'Проверить')!, byLabel(atFile.items, 'Проверить')!]) {
      assert.equal(it.enabled, true, it.text);
      assert.equal(it.text.includes(' - '), false, it.text);
    }
  });

  it('строка вне корней проекта в контекст не попадает: пункт с {root} выключен причиной сверки, git по её корню не зовётся', async () => {
    const pull = consoleRec({ label: 'Обновить', text: 'git -C {root} pull --ff-only {branch}', applies: 'root' });
    const branches: string[] = [];
    const { items } = await open({ row: { root: '/elsewhere', rel: '.', kind: 'root' }, projectId: 'p' }, { records: [pull], session: session(), onBranch: (root) => branches.push(root) });
    const it = byLabel(items, 'Обновить')!;
    assert.equal(it.enabled, false);
    assert.match(it.text, / - путь вне корней проекта$/);
    assert.deepEqual(branches, []);
  });

  it('ST-22001 AC-13: нет применимых записей - одно выключенное «Нет действий»', async () => {
    const { items } = await open({ row: file('a.ts'), projectId: 'p' }, { records: [] });
    assert.deepEqual(items, [{ label: null, text: 'Нет действий', enabled: false }]);
  });

  it('ST-22001 AC-1: открытое меню возвращает подпись выбранного пункта', async () => {
    const { label } = await open({ row: file('a.ts'), projectId: 'p' }, { records: [agent({ label: 'Проверить' })], pick: 'Проверить' });
    assert.equal(label, 'Проверить');
  });

  it('ST-22003 AC-6: сессия завершилась - текст агенту и вставка выключены «сессия завершена»; удалённая сессия - текст агенту работает', async () => {
    const paste = BUILTIN_TREE.find((r) => r.label === BUILTIN_LABELS.paste)!;
    const ended = await open({ row: file('a.ts'), projectId: 'p' }, { records: [agent(), paste], session: session({ exited: true }) });
    for (const it of actions(ended.items)) {
      assert.equal(it.enabled, false);
      assert.match(it.text, / - сессия завершена$/);
    }
    assert.equal(actions(ended.items).length, 2);
    const remote = await open({ row: file('a.ts'), projectId: 'p' }, { records: [agent()], session: session({ remote: true }) });
    assert.equal(remote.items[0].enabled, true);
  });

  it('ST-22003 AC-8: дерево без сессии - пункт без Enter или с «/review {rel}» выключен «вставка без Enter: нужна открытая сессия»', async () => {
    const noEnter = agent({ label: 'Без Enter', submit: false, text: 'заметка {rel}' });
    const slash = agent({ label: 'Ревью', submit: true, text: '/review {rel}' });
    const { items } = await open({ row: file('a.ts'), projectId: 'p' }, { records: [noEnter, slash] });
    for (const it of items) {
      assert.equal(it.enabled, false);
      assert.match(it.text, / - вставка без Enter: нужна открытая сессия$/);
    }
  });

  it('текст пункта - подпись и причина после тире; сочетание и жест - в подсказке, не в тексте', () => {
    const rec = consoleRec({ hotkey: 'Ctrl+B', gesture: 'ctrl+right' });
    assert.equal(menuText(rec, null), 'Сборка');
    assert.equal(menuText(rec, 'файла нет на диске'), 'Сборка - файла нет на диске');
    assert.equal(menuHint(rec, false), `Ctrl+B · ${gestureLabel('ctrl+right', false)}`);
    assert.equal(menuHint(consoleRec({ gesture: 'middle' }), false), gestureLabel('middle', false));
    assert.equal(menuHint(consoleRec(), false), undefined);
    const [item] = menuItems([rec], file('a.ts'), new Map([['Сборка', null]]), false, false);
    assert.deepEqual(item, { label: 'Сборка', text: 'Сборка', enabled: true, hint: `Ctrl+B · ${gestureLabel('ctrl+right', false)}` });
  });

  it('на macOS жест «ctrl+…» в подсказке подписан как Cmd', () => {
    const rec = consoleRec({ gesture: 'ctrl+left' });
    assert.match(menuHint(rec, true) ?? '', /Cmd/);
    assert.match(menuHint(rec, false) ?? '', /Ctrl/);
  });

  it('«Удалить»: у файла и каталога есть, у корня нет; в удалённой сессии и у файла не на диске выключено с причиной', async () => {
    const f = await open({ row: file('a.ts'), projectId: 'p' }, { session: session() });
    const d = await open({ row: dir('src'), projectId: 'p' }, { session: session() });
    const r = await open({ row: rootRow, projectId: 'p' }, { session: session() });
    assert.equal(byLabel(f.items, BUILTIN_LABELS.trash)?.enabled, true);
    assert.ok(byLabel(d.items, BUILTIN_LABELS.trash));
    assert.equal(byLabel(r.items, BUILTIN_LABELS.trash), undefined);
    const remote = await open({ row: file('a.ts'), projectId: 'p' }, { session: session({ remote: true }) });
    assert.equal(byLabel(remote.items, BUILTIN_LABELS.trash)?.text, 'Удалить - в удалённой сессии недоступно');
  });

  it('цель п.7.4: порядок пунктов - порядок набора', () => {
    const recs = [consoleRec({ label: 'Второй' }), consoleRec({ label: 'Первый' })];
    const items = menuItems(recs, file('a.ts'), new Map([['Второй', null], ['Первый', null]]), false, false);
    assert.deepEqual(items.map((i) => i.label), ['Второй', 'Первый']);
  });

  it('группы: действия с файлом, путь, остальное; внутри группы - порядок набора, пустая группа без разделителя', () => {
    const recs = [...BUILTIN_TREE, consoleRec({ label: 'Терминал' }), consoleRec({ label: 'Переименовать', applies: 'file' })];
    const shape = (row: RowRef) => menuItems(recs, row, new Map(), true, false).map((i) => (i.separator ? '---' : i.label));
    const { copyPath, copyRel, paste, open: openIn, run, trash } = BUILTIN_LABELS;
    assert.deepEqual(shape(file('a.sh')), [openIn, run, 'Переименовать', trash, '---', copyPath, copyRel, paste, '---', 'Терминал']);
    assert.deepEqual(shape(rootRow), [openIn, '---', copyPath, copyRel, paste, '---', 'Терминал']);
    assert.deepEqual(menuItems([consoleRec()], file('a.ts'), new Map(), false, false).map((i) => i.separator), [undefined]);
  });

  it('цель п.7.4: некорректный запрос меню отвергается, а не открывает пустое меню', async () => {
    const deps = { view: () => view([]), ctx: async () => ({}) as ValueCtx, ports: {} as ValuePorts, runnable: async () => false, popup: async () => null, mac: false };
    await assert.rejects(openMenu({ row: { root: '', rel: 'a', kind: 'file' }, projectId: 'p' }, deps));
    await assert.rejects(openMenu({ row: file('a.ts') }, deps));
    await assert.rejects(openMenu(undefined, deps));
  });

  it('цель п.7.4: применимость «корень» - у строки корня, не у каталога', async () => {
    const rec = agent({ label: 'Корень', applies: 'root' });
    const r = await open({ row: rootRow, projectId: 'p' }, { records: [rec], roots: [ROOT] });
    const d = await open({ row: dir('src'), projectId: 'p' }, { records: [rec], roots: [ROOT] });
    assert.ok(byLabel(r.items, 'Корень'));
    assert.deepEqual(d.items, [{ label: null, text: 'Нет действий', enabled: false }]);
  });
});
