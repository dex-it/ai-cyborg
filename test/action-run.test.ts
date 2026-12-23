import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { ChildProcess } from 'node:child_process';
import { ActionApprovals } from '../src/main/action-approvals';
import { ActionJobs, systemJobsDeps, type JobView, type SpawnPort } from '../src/main/action-jobs';
import { resolveActions, type ActionsConfig } from '../src/main/action-layers';
import {
  APPROVAL_NOT_SAVED, BAD_REQUEST, BUSY, COMMAND_CHANGED, consentDialog, createActionRunner, DASH_FIRST, MISSING_RECORD, NO_DIR, NO_ENTER, REMOTE_CONSOLE,
  validateRunRequest, type ConsentInfo, type RunnerDeps, type RunOutcome,
} from '../src/main/action-run';
import type { SessionInfo, ValueCtx, ValuePorts } from '../src/main/action-values';
import { useManagedEnv, NO_OVERLAY } from '../src/main/child-env';
import { MODE_REFUSAL, PROJECT_ENTER_NOTE } from '../src/main/commands';
import type { Mr, MrListResult } from '../src/main/mrs';
import { RunApprovals } from '../src/main/run-approvals';
import { AllowedPaths } from '../src/main/allowed-paths';
import { createRunHandlers } from '../src/main/run-file';
import { sessionEnv } from '../src/main/sessions';
import type { RowRef } from '../src/shared/actions';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'action-run-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));
let seq = 0;
const freshDir = (): string => fs.mkdtempSync(path.join(base, `t${++seq}-`));

const XTERM = '/usr/bin/xterm';
const file = (root: string, rel: string): RowRef => ({ root, rel, kind: 'file' });
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};
const tick = () => new Promise((r) => setImmediate(r));
const mr = (branch: string, repo: string, url: string): Mr => ({ kind: 'github', host: 'github.com', path: 'o/r', number: 1, state: 'open', sourceBranch: branch, targetBranch: 'main', repos: [repo], own: true, url } as unknown as Mr);

interface Rig {
  root: string;
  entries: Record<string, unknown>[];
  session?: SessionInfo;
  roots: string[];
  env: NodeJS.ProcessEnv;
  emulator: boolean;
  dirs: Set<string>;
  platform: NodeJS.Platform;
  prList: MrListResult;
  prCalls: number;
  prGate?: Promise<void>;
  confirms: ConsentInfo[];
  answer: (info: ConsentInfo) => Promise<boolean>;
  focused: string[];
  terminals: { argv: string[]; dir: string }[];
  spawns: { argv: string[]; cwd: string; env: Record<string, string> }[];
  notes: string[];
  approvals: ActionApprovals;
  jobs: ActionJobs;
  deps: RunnerDeps;
  run(req: unknown): Promise<RunOutcome>;
}

/** Набор - свои файлы слоя, читаются заново на каждый view(); порты и окно согласия - подставные. */
function rig(entries: Record<string, unknown>[], over: Partial<Pick<Rig, 'session' | 'platform' | 'emulator'>> & { approvalsFile?: string } = {}): Rig {
  const root = freshDir();
  const fakeSpawn: SpawnPort = {
    spawn(cmd, args, opts) {
      r.spawns.push({ argv: [cmd, ...args], cwd: opts.cwd, env: opts.env });
      const child = new EventEmitter() as unknown as ChildProcess & { stdout: EventEmitter; stderr: EventEmitter };
      Object.assign(child, { pid: 4242 + r.spawns.length, stdout: new EventEmitter(), stderr: new EventEmitter() });
      return child;
    },
    kill() {},
  };
  const r: Rig = {
    root,
    entries,
    session: over.session,
    roots: [root],
    env: { SHELL: '/bin/bash', PATH: '/usr/bin:/bin' },
    emulator: over.emulator ?? true,
    dirs: new Set([root]),
    platform: over.platform ?? 'linux',
    prList: { mrs: [], enabled: { github: true, gitlab: false } } as unknown as MrListResult,
    prCalls: 0,
    confirms: [],
    answer: async () => true,
    focused: [],
    terminals: [],
    spawns: [],
    notes: [],
    approvals: new ActionApprovals(over.approvalsFile ?? path.join(root, 'action-approvals.json')),
    jobs: new ActionJobs({ spawn: fakeSpawn, emit: () => {}, setTimer: () => 0, clearTimer: () => {} }),
    deps: undefined as unknown as RunnerDeps,
    run: undefined as unknown as Rig['run'],
  };
  const ports: ValuePorts = {
    branch: async () => 'feat',
    prs: async () => {
      r.prCalls++;
      if (r.prGate) await r.prGate;
      return r.prList;
    },
    allows: async () => false,
    exists: async () => true,
  };
  r.deps = {
    view: () => resolveActions({ global: undefined, workspace: undefined, globalActions: undefined, workspaceActions: { version: 1, entries: r.entries } } as ActionsConfig, false),
    ctx: async (req): Promise<ValueCtx> => ({ projectId: 'p', place: req.place, row: req.row, roots: r.roots, session: r.session ? { ...r.session } : undefined }),
    ports,
    approvals: r.approvals,
    confirm: (info) => {
      r.confirms.push(info);
      return r.answer(info);
    },
    focusConsent: (key) => r.focused.push(key),
    platform: r.platform,
    env: () => ({ ...r.env }),
    isExec: (f) => r.emulator && f === XTERM,
    shell: () => r.env.SHELL ?? '/bin/sh',
    dirExists: async (d) => r.dirs.has(d),
    terminal: async (argv, dir) => {
      r.terminals.push({ argv, dir });
      return {};
    },
    jobs: r.jobs,
    jobEnv: () => ({ MANAGED: 'yes' }),
    notify: (t) => r.notes.push(t),
  };
  r.env.PATH = '/usr/bin';
  const runner = createActionRunner(r.deps);
  r.run = (req) => runner.run(req);
  Object.assign(r, { firstMessage: runner.firstMessage });
  return r;
}
const firstMessage = (r: Rig, start: { label: string; row: RowRef }): Promise<string> => (r as unknown as { firstMessage: (p: string, s: unknown) => Promise<string> }).firstMessage('p', start);
const consoleTree = (label: string, text: string, extra: Record<string, unknown> = {}) => ({ place: 'tree', label, text, kind: 'console', mode: 'terminal', ...extra });
const consoleBar = (label: string, text: string, extra: Record<string, unknown> = {}) => ({ place: 'bar', label, text, kind: 'console', mode: 'terminal', ...extra, after: null });
const local = (over: Partial<SessionInfo> = {}): SessionInfo => ({ id: 7, remote: false, exited: false, cwd: null, task: null, mr: null, ...over });
const nothingRan = (r: Rig) => {
  assert.equal(r.terminals.length, 0, 'окно терминала не открыто');
  assert.equal(r.spawns.length, 0, 'фоновая команда не запущена');
};

// Окна согласия и запросы {pr} в тестах ждут обещаний: регрессия должна падать по сроку, а не висеть.
const LIMIT = { timeout: 10_000 };

describe('Запуск действия: отказы до окна согласия (FR-22014)', LIMIT, () => {
  it('цель п.3.3: записи нет в наборе (черновик окна «Кнопки») - «запись выключена или её нет» без окна согласия', async () => {
    const r = rig([consoleTree('Тест', 'npm test', { disabled: true })]);
    assert.deepEqual(await r.run({ place: 'tree', label: 'Черновик', row: file(r.root, 'a.ts') }), { refuse: MISSING_RECORD });
    assert.deepEqual(await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts') }), { refuse: MISSING_RECORD });
    assert.equal(r.confirms.length, 0);
    nothingRan(r);
  });

  it('ST-22002 AC-5: жест консольного пункта в удалённой сессии - причина «в удалённой сессии консольных команд нет», окна согласия нет', async () => {
    const r = rig([consoleTree('Тест', 'npm test {rel}', { gesture: 'alt+left' })], { session: local({ remote: true, cwd: '/h' }) });
    assert.deepEqual(await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts'), sessionId: 7 }), { refuse: REMOTE_CONSOLE });
    assert.equal(r.confirms.length, 0);
    nothingRan(r);
  });

  it('ST-22004 AC-6: удалённая сессия - консольный пункт и консольная кнопка отказывают без окна, одобрение не записано', async () => {
    const r = rig([consoleTree('Тест', 'npm test'), consoleBar('Сборка', 'make', { hotkey: 'Ctrl+Alt+B' })], { session: local({ remote: true, cwd: '/h' }) });
    assert.deepEqual(await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts'), sessionId: 7 }), { refuse: REMOTE_CONSOLE });
    assert.deepEqual(await r.run({ place: 'bar', label: 'Сборка', sessionId: 7 }), { refuse: REMOTE_CONSOLE });
    assert.equal(r.confirms.length, 0);
    assert.equal(fs.existsSync(r.approvals.file), false, 'файл одобрений не создан');
    assert.equal(r.approvals.has('npm test') || r.approvals.has('make'), false);
    nothingRan(r);
  });

  it('ST-22004 AC-11: удалённая сессия раньше нехватки {task}; затем {task} раньше эмулятора; эмулятор раньше каталога', async () => {
    const remote = rig([consoleTree('Задача', 'echo {task}')], { session: local({ remote: true, cwd: '/h' }) });
    assert.deepEqual(await remote.run({ place: 'tree', label: 'Задача', row: file(remote.root, 'a.ts'), sessionId: 7 }), { refuse: REMOTE_CONSOLE });
    const noTask = rig([consoleTree('Задача', 'echo {task}')], { session: local({ cwd: '/x' }), emulator: false });
    const t = await noTask.run({ place: 'tree', label: 'Задача', row: file(noTask.root, 'a.ts'), sessionId: 7 });
    assert.ok('refuse' in t && t.refuse.includes('{task}'), JSON.stringify(t));
    const noBoth = rig([consoleTree('Тест', 'npm test')], { emulator: false });
    noBoth.dirs.clear();
    const e = await noBoth.run({ place: 'tree', label: 'Тест', row: file(noBoth.root, 'a.ts') });
    assert.ok('refuse' in e && e.refuse.startsWith('Не найден эмулятор терминала'), JSON.stringify(e));
    for (const r of [remote, noTask, noBoth]) {
      assert.equal(r.confirms.length, 0);
      nothingRan(r);
    }
  });

  it('ST-22004 AC-7: логин-оболочка fish - отказ «оболочка не семейства sh» до окна согласия, в обоих режимах', async () => {
    const r = rig([consoleTree('Тест', 'npm test'), consoleTree('Фон', 'npm test', { mode: 'background' })]);
    r.env.SHELL = '/usr/bin/fish';
    for (const label of ['Тест', 'Фон']) {
      const out = await r.run({ place: 'tree', label, row: file(r.root, 'a.ts') });
      assert.ok('refuse' in out && out.refuse.includes('оболочка не семейства sh'), JSON.stringify(out));
    }
    assert.equal(r.confirms.length, 0);
    nothingRan(r);
  });

  it('ST-22004 AC-5: эмулятора нет - режим «терминал» отказывает с текстом об эмуляторе до окна, режим «фон» запускается', async () => {
    const r = rig([consoleTree('Тест', 'npm test'), consoleTree('Фон', 'npm test', { mode: 'background' })], { emulator: false });
    r.approvals.approve(['npm test']);
    const term = await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts') });
    assert.ok('refuse' in term && term.refuse.startsWith('Не найден эмулятор терминала'), JSON.stringify(term));
    assert.equal(r.terminals.length, 0);
    const bg = await r.run({ place: 'tree', label: 'Фон', row: file(r.root, 'a.ts') });
    assert.deepEqual(bg, { started: 'job', id: 1 });
    assert.equal(r.spawns.length, 1);
    assert.equal(r.confirms.length, 0);
  });

  it('ST-22004 AC-4: рабочего дерева строки нет - «рабочий каталог не найден», окна согласия нет', async () => {
    const r = rig([consoleTree('Тест', 'npm test')]);
    r.dirs.clear();
    assert.deepEqual(await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts') }), { refuse: NO_DIR });
    assert.equal(r.confirms.length, 0);
    nothingRan(r);
  });

  it('FR-22014: подстановка внутри одинарных кавычек - отказ шага подстановок, раньше платформы', async () => {
    const r = rig([consoleTree('Тест', "echo '{name}'")], { platform: 'win32' });
    const out = await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts') });
    assert.ok('refuse' in out && out.refuse.includes('одинарных кавычек'), JSON.stringify(out));
    const plain = rig([consoleTree('Тест', 'echo {name}')], { platform: 'win32' });
    assert.deepEqual(await plain.run({ place: 'tree', label: 'Тест', row: file(plain.root, 'a.ts') }), { refuse: 'консольные команды есть на macOS и Linux' });
  });

  it('цель п.7.31: {pr} запрашивается после проверок без сети; сбой - «нет значения {pr}»; повторный жест во время запроса второго не начинает', async () => {
    const noTerm = rig([consoleTree('PR', 'gh pr view {pr}')], { emulator: false });
    const a = await noTerm.run({ place: 'tree', label: 'PR', row: file(noTerm.root, 'a.ts') });
    assert.ok('refuse' in a && a.refuse.startsWith('Не найден эмулятор'));
    const noDir = rig([consoleTree('PR', 'gh pr view {pr}')]);
    noDir.dirs.clear();
    assert.deepEqual(await noDir.run({ place: 'tree', label: 'PR', row: file(noDir.root, 'a.ts') }), { refuse: NO_DIR });
    assert.equal(noTerm.prCalls + noDir.prCalls, 0, 'до проверок без сети {pr} не запрашивался');

    const failing = rig([consoleTree('PR', 'gh pr view {pr}')]);
    failing.prList = { mrs: [], enabled: { github: true, gitlab: false }, error: 'таймаут' } as unknown as MrListResult;
    const f = await failing.run({ place: 'tree', label: 'PR', row: file(failing.root, 'a.ts') });
    assert.ok('refuse' in f && f.refuse.startsWith('нет значения {pr}'), JSON.stringify(f));
    assert.equal(failing.confirms.length, 0);

    const slow = rig([consoleTree('PR', 'gh pr view {pr}')]);
    slow.prList = { mrs: [mr('feat', slow.root, 'https://github.com/o/r/pull/5')], enabled: { github: true, gitlab: false } } as unknown as MrListResult;
    const gate = deferred<void>();
    slow.prGate = gate.promise;
    const first = slow.run({ place: 'tree', label: 'PR', row: file(slow.root, 'a.ts') });
    await tick();
    assert.deepEqual(await slow.run({ place: 'tree', label: 'PR', row: file(slow.root, 'a.ts') }), { cancelled: true });
    assert.equal(slow.prCalls, 1, 'второй запрос {pr} не начат');
    slow.prGate = undefined;
    gate.resolve();
    assert.deepEqual(await first, { started: 'terminal' });
    assert.equal(slow.confirms[0].shown, "gh pr view 'https://github.com/o/r/pull/5'");
  });
});

describe('Запуск действия: рабочий каталог и окружение (FR-22011)', LIMIT, () => {
  it('ST-22004 AC-2: консольная кнопка полосы «pwd» идёт в текущем каталоге сессии, шаблон - аргументом $SHELL -lc', async () => {
    const r = rig([consoleBar('Где', 'pwd')]);
    const wt = freshDir();
    r.dirs.add(wt);
    r.session = local({ cwd: wt });
    r.approvals.approve(['pwd']);
    assert.deepEqual(await r.run({ place: 'bar', label: 'Где', sessionId: 7 }), { started: 'terminal' });
    assert.deepEqual(r.terminals, [{ argv: ['/bin/bash', '-lc', 'pwd', 'cyborg-action'], dir: wt }]);
  });

  it('цель п.7.9: cwd полосы - по хукам после входа в worktree; у завершённой сессии - последний известный; каталога нет - «рабочий каталог не найден»', async () => {
    const r = rig([consoleBar('Где', 'pwd')]);
    r.approvals.approve(['pwd']);
    const wt = freshDir();
    r.dirs.add(wt);
    r.session = local({ cwd: r.root });
    await r.run({ place: 'bar', label: 'Где', sessionId: 7 });
    r.session = local({ cwd: wt });
    await r.run({ place: 'bar', label: 'Где', sessionId: 7 });
    r.session = local({ cwd: wt, exited: true });
    await r.run({ place: 'bar', label: 'Где', sessionId: 7 });
    assert.deepEqual(r.terminals.map((t) => t.dir), [r.root, wt, wt]);
    r.dirs.delete(wt);
    assert.deepEqual(await r.run({ place: 'bar', label: 'Где', sessionId: 7 }), { refuse: NO_DIR });
    r.session = local({ cwd: null });
    assert.deepEqual(await r.run({ place: 'bar', label: 'Где', sessionId: 7 }), { refuse: NO_DIR });
  });

  it('ST-22004 AC-3: фоновая команда идёт без маркеров сессии и с управляемым окружением (настоящий /bin/sh -lc)', { timeout: 15_000 }, async () => {
    const home = freshDir();
    const saved = { ...process.env };
    process.env.CLAUDECODE = '1';
    process.env.CYBORG_CWD = '/marker';
    process.env.HOME = home;
    process.env.SHELL = '/bin/sh';
    useManagedEnv({ overlay: () => ({ set: new Map([['MY_MANAGED', 'yes']]), unset: new Set() }), ready: async () => {}, stamp: (remote) => ({ digests: new Map(), remote }), stale: () => [] });
    try {
      const views: JobView[][] = [];
      const done = deferred<JobView>();
      const jobs = new ActionJobs(systemJobsDeps((list) => {
        views.push(list);
        const end = list.find((j) => j.state === 'done');
        if (end) done.resolve(end);
      }));
      const r = rig([consoleTree('Окружение', 'printf "%s|%s|%s\\n" "${CLAUDECODE-нет}" "${CYBORG_CWD-нет}" "$MY_MANAGED"', { mode: 'background' })]);
      r.env = { SHELL: '/bin/sh', PATH: process.env.PATH };
      r.approvals.approve([r.entries[0].text as string]);
      const runner = createActionRunner({ ...r.deps, jobs, jobEnv: () => sessionEnv({}) });
      const out = await runner.run({ place: 'tree', label: 'Окружение', row: file(r.root, 'a.ts') });
      assert.ok('started' in out && out.started === 'job', JSON.stringify(out));
      const end = await done.promise;
      assert.deepEqual(end.lines, ['нет|нет|yes']);
      assert.equal(end.title, 'Окружение: код выхода 0');
    } finally {
      useManagedEnv(null);
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  });

  it('FR-22011: каталог записи дерева - корень строки; повтор фоновой с той же подставленной командой и каталогом - «уже идёт» с номером', async () => {
    const r = rig([consoleTree('Тест', 'npm test {rel}', { mode: 'background' })]);
    r.approvals.approve(['npm test {rel}']);
    const a = await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.test.ts') });
    const b = await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'b.test.ts') });
    const again = await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.test.ts') });
    assert.deepEqual([a, b, again], [{ started: 'job', id: 1 }, { started: 'job', id: 2 }, { refuse: BUSY, job: 1 }]);
    assert.deepEqual(r.spawns.map((s) => s.cwd), [r.root, r.root]);
    assert.deepEqual(r.spawns[0].argv, ['/bin/bash', '-lc', 'exec 2>&1\nnpm test "$1"', 'cyborg-action', 'a.test.ts']);
    assert.deepEqual(r.spawns[0].env, { MANAGED: 'yes' });
  });
});

describe('Запуск действия: окно согласия и одобрение (FR-22015, FR-22016)', LIMIT, () => {
  it('ST-22006 AC-1: неодобренная команда открывает окно с шаблоном, подставленной командой, каталогом и режимом; по умолчанию и Esc - «Отмена»', async () => {
    const r = rig([consoleTree('Показать', 'cat {name}')]);
    r.answer = async () => false;
    await r.run({ place: 'tree', label: 'Показать', row: file(r.root, 'src/a b.ts') });
    assert.equal(r.confirms.length, 1);
    const info = r.confirms[0];
    assert.deepEqual({ template: info.template, shown: info.shown, cwd: info.cwd, mode: info.mode }, { template: 'cat {name}', shown: "cat 'a b.ts'", cwd: r.root, mode: 'terminal' });
    const box = consentDialog(info);
    assert.equal(box.message, 'Выполнить команду?');
    assert.equal(box.buttons[box.defaultId], 'Отмена');
    assert.equal(box.buttons[box.cancelId], 'Отмена');
    assert.deepEqual(box.buttons, ['Отмена', 'Выполнить']);
    for (const line of ['Команда: cat {name}', "Будет выполнено: cat 'a b.ts'", `Каталог: ${r.root}`, 'Режим: В окне терминала']) assert.ok(box.detail.includes(line), line);
    assert.ok(box.detail.includes('с правами вашего пользователя'));
  });

  it('ST-22006 AC-2: «Отмена» ничего не запускает и не запоминает; следующий запуск спрашивает снова', async () => {
    const r = rig([consoleTree('Тест', 'npm test')]);
    r.answer = async () => false;
    assert.deepEqual(await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts') }), { cancelled: true });
    nothingRan(r);
    assert.equal(r.approvals.has('npm test'), false);
    await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts') });
    assert.equal(r.confirms.length, 2);
  });

  it('ST-22006 AC-3, цель п.7.5: повторный жест при открытом окне той же записи - второго окна нет, фокус открытому; другая запись открывает своё; × - «Отмена»', async () => {
    const r = rig([consoleTree('Тест', 'npm test'), consoleTree('Линт', 'npm run lint')]);
    const gate = deferred<boolean>();
    r.answer = () => gate.promise;
    const first = r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts') });
    await tick();
    assert.equal(r.confirms.length, 1);
    assert.deepEqual(await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'b.ts') }), { cancelled: true });
    assert.equal(r.confirms.length, 1, 'второго окна нет');
    assert.deepEqual(r.focused, [r.confirms[0].key]);
    const other = r.run({ place: 'tree', label: 'Линт', row: file(r.root, 'a.ts') });
    await tick();
    assert.equal(r.confirms.length, 2, 'другая запись - своё окно');
    gate.resolve(false);
    assert.deepEqual(await first, { cancelled: true });
    assert.deepEqual(await other, { cancelled: true });
    nothingRan(r);
  });

  it('ST-22006 AC-6: одобренная для терминала команда в режиме «фон» идёт без вопроса', async () => {
    const r = rig([consoleTree('Тест', 'npm test')]);
    assert.deepEqual(await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts') }), { started: 'terminal' });
    assert.equal(r.confirms.length, 1);
    r.entries = [consoleTree('Тест', 'npm test', { mode: 'background' })];
    assert.deepEqual(await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts') }), { started: 'job', id: 1 });
    assert.equal(r.confirms.length, 1, 'второго вопроса нет');
  });

  it('ST-22006 AC-7: сессия сменила текст, пока окно открыто, - после «Выполнить» отказ «Команда изменилась…», ничего не исполнено и не запомнено', async () => {
    const r = rig([consoleTree('Тест', 'npm test')]);
    r.answer = async () => {
      r.entries = [consoleTree('Тест', 'rm -rf .')];
      return true;
    };
    assert.deepEqual(await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts') }), { refuse: COMMAND_CHANGED });
    nothingRan(r);
    assert.equal(r.approvals.has('npm test'), false);
    assert.equal(r.approvals.has('rm -rf .'), false);
    assert.equal(fs.existsSync(r.approvals.file), false);
  });

  it('ST-22006 AC-8: пока окно открыто, «Сохранить» в окне «Кнопки» одобрило ту же команду - после «Выполнить» она запущена один раз', async () => {
    const r = rig([consoleTree('Тест', 'npm test')]);
    r.answer = async () => {
      r.approvals.approve(['npm test']);
      return true;
    };
    assert.deepEqual(await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts') }), { started: 'terminal' });
    assert.equal(r.terminals.length, 1);
    assert.equal(r.approvals.has('npm test'), true);
  });

  it('цель п.7.32: после «Выполнить» сменился каталог - отказ «Команда изменилась…»; сменился режим - идёт в действующем режиме', async () => {
    const r = rig([consoleBar('Где', 'pwd')]);
    const wt = freshDir();
    r.dirs.add(wt);
    r.session = local({ cwd: r.root });
    r.answer = async () => {
      r.session = local({ cwd: wt });
      return true;
    };
    assert.deepEqual(await r.run({ place: 'bar', label: 'Где', sessionId: 7 }), { refuse: COMMAND_CHANGED });
    nothingRan(r);
    assert.equal(r.approvals.has('pwd'), false);

    const m = rig([consoleTree('Тест', 'npm test')]);
    m.answer = async () => {
      m.entries = [consoleTree('Тест', 'npm test', { mode: 'background' })];
      return true;
    };
    assert.deepEqual(await m.run({ place: 'tree', label: 'Тест', row: file(m.root, 'a.ts') }), { started: 'job', id: 1 });
    assert.equal(m.terminals.length, 0);
    assert.equal(m.approvals.has('npm test'), true);
  });

  it('цель п.7.31: {pr} после «Выполнить» вычисляется заново; другой PR - отказ «Команда изменилась…»', async () => {
    const r = rig([consoleTree('PR', 'gh pr view {pr}')]);
    r.prList = { mrs: [mr('feat', r.root, 'https://github.com/o/r/pull/5')], enabled: { github: true, gitlab: false } } as unknown as MrListResult;
    r.answer = async () => {
      r.prList = { mrs: [mr('feat', r.root, 'https://github.com/o/r/pull/6')], enabled: { github: true, gitlab: false } } as unknown as MrListResult;
      return true;
    };
    assert.deepEqual(await r.run({ place: 'tree', label: 'PR', row: file(r.root, 'a.ts') }), { refuse: COMMAND_CHANGED });
    assert.equal(r.prCalls, 2);
    nothingRan(r);
  });

  it('FR-22016: запись одобрения не удалась - запуск идёт, сообщение «Одобрение не записано…», следующий запуск спрашивает снова', async () => {
    const dir = freshDir();
    fs.writeFileSync(path.join(dir, 'blocker'), '');
    const r = rig([consoleTree('Тест', 'npm test')], { approvalsFile: path.join(dir, 'blocker', 'action-approvals.json') });
    assert.deepEqual(await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts') }), { started: 'terminal' });
    assert.deepEqual(r.notes, [APPROVAL_NOT_SAVED]);
    await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts') });
    assert.equal(r.confirms.length, 2);
  });

  it('цель п.6.1: одобрение только по тексту - «./x.sh» после правки x.sh идёт без окна, «Запустить в терминале» о том же файле спрашивает снова', async () => {
    const r = rig([consoleTree('Скрипт', './x.sh')]);
    const script = path.join(r.root, 'x.sh');
    fs.writeFileSync(script, '#!/bin/sh\necho 1\n', { mode: 0o755 });
    const row = file(r.root, 'x.sh');
    assert.deepEqual(await r.run({ place: 'tree', label: 'Скрипт', row }), { started: 'terminal' });
    assert.equal(r.confirms.length, 1);
    fs.writeFileSync(script, '#!/bin/sh\necho 2\n');
    assert.deepEqual(await r.run({ place: 'tree', label: 'Скрипт', row }), { started: 'terminal' });
    assert.equal(r.confirms.length, 1, 'после правки x.sh окна нет');

    let asked = 0;
    const runs = createRunHandlers({
      allowed: new AllowedPaths(() => [r.root]),
      approvals: new RunApprovals(path.join(r.root, 'run-approvals.json')),
      confirm: async () => (++asked, true),
      launch: async () => ({}),
      platform: 'linux',
      env: { SHELL: '/bin/sh', PATH: '/usr/bin', TERMINAL: XTERM },
      isExec: (f) => f === XTERM,
      overlay: () => NO_OVERLAY,
      envDir: path.join(r.root, 'run-env'),
    });
    assert.deepEqual(await runs.run(script), { ok: true });
    assert.deepEqual(await runs.run(script), { ok: true });
    assert.equal(asked, 1);
    fs.writeFileSync(script, '#!/bin/sh\necho 3\n');
    assert.deepEqual(await runs.run(script), { ok: true });
    assert.equal(asked, 2, '«Запустить в терминале» спросил о изменённом файле');
  });
});

describe('Запуск действия: текст агенту (FR-22009, FR-22010)', LIMIT, () => {
  it('ST-22003 AC-2: пункт без Enter в дереве сессии - текст с путём в кавычках, Enter не нажат', async () => {
    const r = rig([{ place: 'tree', label: 'Объясни', text: 'Объясни {rel}', submit: false }], { session: local({ cwd: '/x' }) });
    assert.deepEqual(await r.run({ place: 'tree', label: 'Объясни', row: file(r.root, 'src/a b.ts'), sessionId: 7 }), { agent: { text: "Объясни 'src/a b.ts'", submit: false } });
    const withEnter = rig([{ place: 'tree', label: 'Объясни', text: 'Объясни {rel}', submit: true }], { session: local({ cwd: '/x', remote: true }) });
    assert.deepEqual(await withEnter.run({ place: 'tree', label: 'Объясни', row: file(withEnter.root, 'a.ts'), sessionId: 7 }), { agent: { text: 'Объясни a.ts', submit: true } });
  });

  it('ST-22003 AC-7: дерево проекта без сессии - первое сообщение новой сессии «Объясни \'src/a b.ts\'»; без Enter - отказ', async () => {
    const r = rig([{ place: 'tree', label: 'Объясни', text: 'Объясни {rel}', submit: true }, { place: 'tree', label: 'Вставь', text: 'Смотри {rel}', submit: false }]);
    assert.equal(await firstMessage(r, { label: 'Объясни', row: file(r.root, 'src/a b.ts') }), "Объясни 'src/a b.ts'");
    await assert.rejects(firstMessage(r, { label: 'Вставь', row: file(r.root, 'a.ts') }), { message: NO_ENTER });
    await assert.rejects(firstMessage(r, { label: 'Объясни', row: { root: '/elsewhere', rel: 'a.ts', kind: 'file' } }), { message: 'путь вне корней проекта' });
    assert.deepEqual(await r.run({ place: 'tree', label: 'Вставь', row: file(r.root, 'a.ts') }), { refuse: NO_ENTER });
  });

  it('ST-22003 AC-9: текст «-x {name}» в дереве проекта без сессии - отказ «первое сообщение не может начинаться с -»', async () => {
    const r = rig([{ place: 'tree', label: 'Ключ', text: '-x {name}', submit: true }]);
    await assert.rejects(firstMessage(r, { label: 'Ключ', row: file(r.root, 'a.ts') }), { message: DASH_FIRST });
  });

  it('FR-22009: завершённая сессия - «сессия завершена»', async () => {
    const r = rig([{ place: 'tree', label: 'Объясни', text: 'Объясни {rel}', submit: true }], { session: local({ exited: true }) });
    assert.deepEqual(await r.run({ place: 'tree', label: 'Объясни', row: file(r.root, 'a.ts'), sessionId: 7 }), { refuse: 'сессия завершена' });
  });
});

describe('Запуск действия: канал принимает только место, подпись и строку (NFR-22002)', LIMIT, () => {
  it('ST-22006 AC-14: текст команды, каталог и значения в запросе - отказ; у раннера нет входа с текстом', async () => {
    const row = { root: '/w', rel: 'a.ts', kind: 'file' };
    assert.deepEqual(validateRunRequest({ place: 'tree', label: 'Тест', row, sessionId: 3, projectId: 'p' }), { place: 'tree', label: 'Тест', row, sessionId: 3, projectId: 'p' });
    for (const extra of [{ text: 'rm -rf ~' }, { cwd: '/' }, { values: { name: 'x' } }, { approved: true }]) assert.equal(validateRunRequest({ place: 'tree', label: 'Тест', row, ...extra }), null, JSON.stringify(extra));
    assert.equal(validateRunRequest({ place: 'tree', label: 'Тест', row: { ...row, text: 'x' } }), null);
    assert.equal(validateRunRequest({ place: 'tree', label: 'Тест' }), null, 'у дерева строка обязательна');
    assert.equal(validateRunRequest({ place: 'bar', label: 'Тест', row }), null, 'у полосы строки нет');
    assert.equal(validateRunRequest({ place: 'mr', label: 'Тест' }), null);
    const r = rig([consoleTree('Тест', 'npm test')]);
    assert.deepEqual(await r.run({ place: 'tree', label: 'Тест', row: file(r.root, 'a.ts'), text: 'rm -rf ~' }), { refuse: BAD_REQUEST });
    assert.equal(r.confirms.length, 0);
    nothingRan(r);
    assert.deepEqual(Object.keys(createActionRunner(r.deps)).sort(), ['firstMessage', 'run']);
  });

  it('NFR-22002: путь строки вне корней - отказ до окна согласия', async () => {
    const r = rig([consoleTree('Тест', 'cat {path}')]);
    assert.deepEqual(await r.run({ place: 'tree', label: 'Тест', row: { root: '/etc', rel: 'passwd', kind: 'file' } }), { refuse: 'путь вне корней проекта' });
    assert.equal(r.confirms.length, 0);
  });
});

describe('Запуск действия: ведущие «!» и «#» из файла проекта и из подстановок', LIMIT, () => {
  const item = (text: string, extra: object = {}) => ({ place: 'tree', label: 'К', text, submit: true, ...extra });
  // Общий слой и слой проекта; ветка git - чужие данные.
  function layered(global: object[], workspace: object[], branch = 'feat') {
    const r = rig([], { session: local({ cwd: '/x' }) });
    const actions = (entries: object[]) => ({ version: 1, entries });
    r.deps.view = () => resolveActions({ global: undefined, workspace: undefined, globalActions: actions(global), workspaceActions: actions(workspace) } as ActionsConfig, false);
    r.deps.ports.branch = async () => branch;
    const row = file(r.root, 'a.ts');
    return { inSession: () => r.run({ place: 'tree', label: 'К', row, sessionId: 7 }), first: () => firstMessage(r, { label: 'К', row }) };
  }

  const blocked: [name: string, global: object[], workspace: object[], branch?: string][] = [
    ['пункт проекта с «!»', [], [item('!id')]],
    ['проект заменил текст общего пункта', [item('!make')], [{ place: 'tree', label: 'К', text: '!id', submit: true }]],
    ['«!» из {branch} у общего пункта', [item('{branch}')], [], '!id'],
    ['«#» из {branch} у пункта проекта', [], [item('{branch}')], '#x'],
  ];
  for (const [name, global, workspace, branch] of blocked) {
    it(`${name} - в открытую сессию не идёт`, async () => {
      assert.deepEqual(await layered(global, workspace, branch).inSession(), { refuse: MODE_REFUSAL });
    });
    it(`${name} - первым сообщением новой сессии не идёт`, async () => {
      await assert.rejects(layered(global, workspace, branch).first(), { message: MODE_REFUSAL });
    });
  }

  it('пункт проекта с «#» в открытую сессию не вставляется и без Enter', async () => {
    assert.deepEqual(await layered([], [item('#запомни')]).inSession(), { refuse: MODE_REFUSAL });
  });

  it('свой общий пункт с «!» - как раньше, и в сессию, и первым сообщением', async () => {
    const l = layered([item('!make {rel}')], []);
    assert.deepEqual(await l.inSession(), { agent: { text: '!make a.ts', submit: true } });
    assert.equal(await l.first(), '!make a.ts');
  });

  it('{branch} в команде своего пункта с «!» проверяется как на полосе', async () => {
    const reason = '{branch}: значение содержит недопустимые знаки';
    const l = layered([item('!git log {branch}')], [], 'x;id');
    assert.deepEqual(await l.inSession(), { refuse: reason });
    await assert.rejects(l.first(), { message: reason });
    assert.equal(await layered([item('!git log {branch}')], [], 'feature/x-1.2').first(), '!git log feature/x-1.2');
  });

  it('обычной реплике с {branch} годится ветка с «#» и кириллицей', async () => {
    const l = layered([item('посмотри {branch}')], [item('посмотри {branch}', { label: 'Другой' })], 'feature/#12-кнопки');
    assert.deepEqual(await l.inSession(), { agent: { text: 'посмотри feature/#12-кнопки', submit: true } });
    assert.equal(await l.first(), 'посмотри feature/#12-кнопки');
  });

  it('проект включил Enter общему пункту с «!» - без Enter с пометкой', async () => {
    const l = layered([item('!make', { submit: false })], [{ place: 'tree', label: 'К', submit: true }]);
    assert.deepEqual(await l.inSession(), { agent: { text: '!make', submit: false, note: PROJECT_ENTER_NOTE } });
    await assert.rejects(l.first(), { message: NO_ENTER });
  });

  it('проект назначил жест общему пункту с «!» - без Enter с пометкой, новую сессию не открывает', async () => {
    const l = layered([item('!make')], [{ place: 'tree', label: 'К', gesture: 'alt+left' }]);
    assert.deepEqual(await l.inSession(), { agent: { text: '!make', submit: false, note: PROJECT_ENTER_NOTE } });
    await assert.rejects(l.first(), { message: NO_ENTER });
  });
});
