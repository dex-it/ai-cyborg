// Критерии фичи 22 путём человека: жест в дереве -> раннер -> окно согласия; слои пишет сервис кнопок.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { ChildProcess } from 'node:child_process';
import { ActionApprovals } from '../src/main/action-approvals';
import { ActionJobs, type SpawnPort } from '../src/main/action-jobs';
import { resolveActions } from '../src/main/action-layers';
import { APPROVAL_NOT_SAVED, BAD_REQUEST, createActionRunner, DASH_FIRST, REMOTE_CONSOLE, type ConsentInfo, type RunnerDeps } from '../src/main/action-run';
import { ActionStore, actionsFileOf, GLOBAL_ACTIONS_FILE } from '../src/main/action-store';
import { sessionRowRoots, startSession } from '../src/main/action-ipc';
import { actionTerminalLaunch, actionTerminalPort } from '../src/main/action-terminal';
import { SessionRefs, type SessionInfo, type ValueCtx, type ValuePorts } from '../src/main/action-values';
import { ButtonsService } from '../src/main/buttons-service';
import { CommandStore } from '../src/main/command-store';
import { validateSessionStart, type Mr, type MrListResult } from '../src/main/mrs';
import { ProjectStore } from '../src/main/projects';
import { BUTTON_TOOLS, sessionTools } from '../src/main/session-tools';
import { gitRoot } from '../src/main/git';
import { bindTreeActions, type TreeActionsDeps } from '../src/renderer/tree-actions';
import type { RowRef } from '../src/shared/actions';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-ac-run-')));
const saved = { HOME: process.env.HOME, SHELL: process.env.SHELL };
before(() => {
  process.env.HOME = path.join(base, 'home');
  process.env.SHELL = '/bin/sh';
  fs.mkdirSync(process.env.HOME, { recursive: true });
});
after(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  fs.rmSync(base, { recursive: true, force: true });
});
let seq = 0;
const freshDir = (name = 'd'): string => fs.mkdtempSync(path.join(base, name + ++seq + '-'));
const tick = () => new Promise((r) => setImmediate(r));
// Жест не отдаёт обещание: ждём и такты, и пул потоков libuv (realpath, stat) под нагрузкой машины.
const settle = async () => {
  for (let round = 0; round < 5; round++) {
    for (let i = 0; i < 20; i++) await tick();
    await new Promise((r) => setTimeout(r, 10));
  }
};
const KITTY = '/t/kitty';
const LIMIT = { timeout: 15_000 };

// ---------- подставной DOM строк дерева (разметка tree.ts: ключ «корень \u0001 путь», класс root/dir/file) ----------

type Listener = (e: any) => void;
class Node0 {
  parent: Node0 | null = null;
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  classes = new Set<string>();
  listeners: { type: string; fn: Listener; capture: boolean }[] = [];
  classList = { contains: (c: string) => this.classes.has(c) };
  addEventListener(type: string, fn: Listener, capture = false): void {
    this.listeners.push({ type, fn, capture });
  }
  matches(sel: string): boolean {
    return sel === '[role="treeitem"]' && this.attrs.role === 'treeitem';
  }
  closest(sel: string): Node0 | null {
    for (let n: Node0 | null = this; n; n = n.parent) if (n.matches(sel)) return n;
    return null;
  }
  contains(other: Node0 | null): boolean {
    for (let n = other; n; n = n.parent) if (n === this) return true;
    return false;
  }
  click(): void {}
}
function fire(container: Node0, target: Node0, type: string, init: Record<string, unknown>) {
  const ev = { type, target, button: 0, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, key: '', code: '', repeat: false, ...init, defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
  for (const l of container.listeners) if (l.type === type && l.capture) l.fn(ev);
  if (!ev.stopped) for (let n: Node0 | null = target; n; n = n.parent) for (const l of n.listeners) if (l.type === type && !l.capture) l.fn(ev);
}

// ---------- стенд: слои и одобрения в userData, сервис кнопок, раннер, дерево ----------

interface StandOpts { userData?: string; approvalsFile?: string; terminal?: RunnerDeps['terminal'] }

function stand(opts: StandOpts = {}) {
  const userData = opts.userData ?? freshDir('ud');
  const ws = path.join(userData, 'team.cyborg.json');
  const projects = new ProjectStore(ws);
  const commands = new CommandStore(path.join(userData, 'commands.json'));
  const store = new ActionStore({ userData, workspaceFile: () => ws, commands, projects });
  const approvals = new ActionApprovals(opts.approvalsFile ?? path.join(userData, 'action-approvals.json'));
  let prompts: unknown;
  const service = new ButtonsService({
    commands,
    prompts: { read: () => ({ raw: prompts }), savePrompts: (p) => { prompts = p; } },
    workspace: () => ({ open: true, name: 'WS', load: () => projects.loadCommands(), save: (c) => projects.saveCommands(c) }),
    mac: false,
    actions: store,
    approvals,
  });
  const ownFile = (layer: 'global' | 'workspace'): string => (layer === 'global' ? path.join(userData, GLOBAL_ACTIONS_FILE) : actionsFileOf(ws));
  const writeOwn = (layer: 'global' | 'workspace', entries: unknown[]): void => fs.writeFileSync(ownFile(layer), JSON.stringify({ version: 1, entries }));
  const readOwn = (layer: 'global' | 'workspace'): unknown[] => (fs.existsSync(ownFile(layer)) ? JSON.parse(fs.readFileSync(ownFile(layer), 'utf8')).entries : []);
  const save = (layer: 'global' | 'workspace', actions: unknown[]) =>
    service.save({ scope: layer, commands: layer === 'global' ? ((commands.read().raw as unknown[]) ?? []) : ((projects.loadCommands() as unknown[]) ?? []), actions, base: { commands: layer === 'global' ? commands.read().raw : projects.loadCommands(), actions: store.snapshot(layer) } });

  const s = {
    userData, store, approvals, service, writeOwn, readOwn, save, prompts: () => prompts,
    roots: [] as string[],
    refs: new SessionRefs(),
    session: undefined as SessionInfo | undefined,
    branches: {} as Record<string, string | null>,
    prList: { mrs: [], enabled: { github: true, gitlab: false } } as unknown as MrListResult,
    env: { SHELL: '/bin/sh', PATH: '/t' } as NodeJS.ProcessEnv,
    confirms: [] as ConsentInfo[],
    answer: (async () => true) as (info: ConsentInfo) => Promise<boolean>,
    terminals: [] as { argv: string[]; dir: string }[],
    spawns: [] as { argv: string[]; cwd: string }[],
    notes: [] as string[],
  };
  const fakeSpawn: SpawnPort = {
    spawn(cmd, args, o) {
      s.spawns.push({ argv: [cmd, ...args], cwd: o.cwd });
      const child = new EventEmitter() as unknown as ChildProcess & { stdout: EventEmitter; stderr: EventEmitter };
      Object.assign(child, { pid: 5000 + s.spawns.length, stdout: new EventEmitter(), stderr: new EventEmitter() });
      return child;
    },
    kill() {},
  };
  const ports: ValuePorts = {
    branch: async (root) => (root in s.branches ? s.branches[root] : 'main'),
    prs: async () => s.prList,
    allows: async () => false,
    exists: async (p) => fs.existsSync(p),
    realpath: (p) => fs.promises.realpath(p),
  };
  const deps: RunnerDeps = {
    view: () => resolveActions(store.load(), false),
    // Как actionCtx: {task} и {pr} сессии - из ссылок, что поставил session:create.
    ctx: async (req): Promise<ValueCtx> => {
      const refs = s.session ? s.refs.get(s.session.id) : null;
      const session = req.sessionId !== undefined && s.session ? { ...s.session, task: s.session.task ?? refs?.task ?? null, mr: s.session.mr ?? refs?.mr ?? null } : undefined;
      return { projectId: 'p', place: req.place, roots: [...s.roots], session };
    },
    ports,
    approvals,
    confirm: (info) => {
      s.confirms.push(info);
      return s.answer(info);
    },
    platform: 'linux',
    env: () => ({ ...s.env }),
    isExec: (f) => f === KITTY,
    shell: () => s.env.SHELL ?? '/bin/sh',
    dirExists: async (d) => fs.existsSync(d) && fs.statSync(d).isDirectory(),
    terminal: async (argv, dir) => {
      s.terminals.push({ argv, dir });
      return opts.terminal ? opts.terminal(argv, dir) : {};
    },
    jobs: new ActionJobs({ spawn: fakeSpawn, emit: () => {}, setTimer: () => 0, clearTimer: () => {} }),
    jobEnv: () => ({}),
    notify: (t) => s.notes.push(t),
  };
  const runner = createActionRunner(deps);

  // Дерево окна: жест идёт через bindTreeActions, запуск - в раннер, новая сессия - через хвост session:create startSession.
  const log: string[] = [];
  const created: { root: string; prompt: string; id: number }[] = [];
  const start = (root: string, value: object): Promise<number> =>
    startSession(
      {
        firstMessage: (action) => runner.firstMessage('p', action as { label: string; row: RowRef }),
        prompt: (v) => validateSessionStart(v, s.prompts()),
        create: (prompt) => {
          const id = 100 + created.length;
          created.push({ root, prompt, id });
          return id;
        },
        refs: s.refs,
      },
      value,
    );
  const container = new Node0();
  const treeDeps: TreeActionsDeps = {
    mac: false,
    view: deps.view,
    ctx: () => (s.session ? { sessionId: s.session.id, projectId: 'p', remote: s.session.remote, exited: s.session.exited } : { projectId: 'p' }),
    api: {
      actionMenu: async () => null,
      runAction: (req) => runner.run(req),
      openPath: async (p) => void log.push('open ' + p),
      runFile: async () => {},
      runnable: async () => false,
      trashPath: async () => null,
    },
    send: (text, submit) => log.push('send ' + text + ' ' + submit),
    paste: () => {},
    newSession: async (root, value) => {
      await start(root, value);
    },
    say: (text) => log.push('say ' + text),
    reveal: () => {},
    rowAlive: () => true,
    refresh: () => {},
  };
  bindTreeActions(container as unknown as HTMLElement, treeDeps);
  /** Alt и левый клик по строке дерева. */
  const gesture = async (root: string, rel: string, kind: RowRef['kind'] = 'file'): Promise<void> => {
    const row = new Node0();
    row.attrs.role = 'treeitem';
    row.dataset.key = root + '\u0001' + (kind === 'root' ? '' : rel);
    row.classes.add(kind);
    row.parent = container;
    fire(container, row, 'click', { button: 0, altKey: true });
    await settle();
  };
  return Object.assign(s, { runner, deps, log, created, gesture, start, nothingRan: () => {
    assert.equal(s.terminals.length, 0, 'окно терминала не открыто');
    assert.equal(s.spawns.length, 0, 'фоновая команда не запущена');
  } });
}

const local = (over: Partial<SessionInfo> = {}): SessionInfo => ({ id: 7, remote: false, exited: false, cwd: null, task: null, mr: null, ...over });
const agentTree = (label: string, text: string, extra: Record<string, unknown> = {}) => ({ place: 'tree', label, text, submit: true, gesture: 'alt+left', ...extra });
const consoleTree = (label: string, text: string, extra: Record<string, unknown> = {}) => ({ place: 'tree', label, kind: 'console', mode: 'terminal', text, gesture: 'alt+left', ...extra });
const pr = (n: number, branch: string, repo: string): Mr => ({ kind: 'github', host: 'github.com', path: 'o/r', number: n, state: 'open', sourceBranch: branch, targetBranch: 'main', repos: [repo], own: true, url: 'https://github.com/o/r/pull/' + n } as unknown as Mr);

const git = (cwd: string, ...args: string[]): void => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
};

/** Эмулятор kitty исполняет argv поэлементно: так тест видит вывод окна и ответ на ожидание Enter. */
function runKitty(argv: string[], dir: string, env: NodeJS.ProcessEnv): string {
  const launch = actionTerminalLaunch('linux', { ...env, PATH: '/t' }, dir, argv, (f) => f === KITTY, '', () => assert.fail('файл запуска только на macOS'));
  assert.ok('args' in launch, JSON.stringify(launch));
  assert.equal(launch.cmd, KITTY);
  const out = spawnSync(launch.args[0], launch.args.slice(1), { input: '\n', env, encoding: 'utf8', cwd: base });
  return out.stdout + out.stderr;
}

describe('ST-22003 текст агенту: жест на строке дерева -> раннер -> сессия', LIMIT, () => {
  it('ST-22003 AC-1: «Объясни {rel}» с Enter по строке «src/a b.ts» - в сессию ушло «Объясни \'src/a b.ts\'» с Enter', async () => {
    const s = stand();
    const root = freshDir('repo');
    s.roots = [root];
    s.session = local({ cwd: root });
    s.service.add(7, agentTree('Объясни', 'Объясни {rel}'));
    await s.gesture(root, 'src/a b.ts');
    assert.deepEqual(s.log, ["send Объясни 'src/a b.ts' true"]);
  });

  it('ST-22003 AC-4: {task} в сессии не из задачи - текст не ушёл, названа подстановка и причина', async () => {
    const s = stand();
    const root = freshDir('repo');
    s.roots = [root];
    s.session = local({ cwd: root, task: null });
    s.service.add(7, agentTree('Задача', 'Сделай {task} в {rel}'));
    await s.gesture(root, 'a.ts');
    assert.deepEqual(s.log, ['say Задача: нет значения {task}: сессия начата не из задачи']);
  });

  it('ST-22003 AC-5: имя файла с переводом строки и {path} - отказ «в пути управляющий знак», в сессию ничего не ушло', async () => {
    const s = stand();
    const root = freshDir('repo');
    s.roots = [root];
    s.session = local({ cwd: root });
    s.service.add(7, agentTree('Путь', 'Смотри {path}'));
    await s.gesture(root, 'a\nb.ts');
    assert.deepEqual(s.log, ['say Путь: в пути управляющий знак']);
    assert.equal(s.log.some((l) => l.startsWith('send')), false);
  });

  it('ST-22003 AC-7: дерево проекта без сессии, пункт с Enter - открыта новая сессия в репозитории строки, первое сообщение «Объясни \'src/a b.ts\'»', async () => {
    const s = stand();
    const a = freshDir('a');
    const b = freshDir('b');
    s.roots = [a, b];
    s.service.add(1, agentTree('Объясни', 'Объясни {rel}'));
    await s.gesture(b, 'src/a b.ts');
    assert.deepEqual(s.created, [{ root: b, prompt: "Объясни 'src/a b.ts'", id: 100 }]);
    assert.deepEqual(s.log, [], 'в чужую сессию ничего не ушло, отказа нет');
  });

  it('ST-22003 AC-9: дерево проекта без сессии, текст «-x {name}» - отказ «первое сообщение не может начинаться с -», сессия не открыта', async () => {
    const s = stand();
    const root = freshDir('repo');
    s.roots = [root];
    s.service.add(1, agentTree('Ключ', '-x {name}'));
    await s.gesture(root, 'a.ts');
    assert.deepEqual(s.created, [], 'сессия не создана');
    assert.deepEqual(s.log, ['say Ключ: ' + DASH_FIRST]);
  });

  it('ST-22003 AC-12: интерфейс прислал путь вне корней проекта - отказ «путь вне корней проекта», и в сессии, и для новой сессии', async () => {
    const s = stand();
    const root = freshDir('repo');
    s.roots = [root];
    s.service.add(1, agentTree('Объясни', 'Объясни {path}'));
    s.session = local({ cwd: root });
    assert.deepEqual(await s.runner.run({ place: 'tree', label: 'Объясни', row: { root: '/etc', rel: 'passwd', kind: 'file' }, sessionId: 7 }), { refuse: 'путь вне корней проекта' });
    assert.deepEqual(await s.runner.run({ place: 'tree', label: 'Объясни', row: { root, rel: '../../etc/passwd', kind: 'file' }, sessionId: 7 }), { refuse: 'путь вне корней проекта' });
    await assert.rejects(s.runner.firstMessage('p', { label: 'Объясни', row: { root: '/etc', rel: 'passwd', kind: 'file' } }), { message: 'путь вне корней проекта' });
  });

  it('ST-22003 AC-13: два корня на разных ветках - {pr} по ветке корня строки; у ветки корня нет PR - текст не ушёл, названы {pr} и причина', async () => {
    const s = stand();
    const a = freshDir('a');
    const b = freshDir('b');
    s.roots = [a, b];
    s.branches = { [a]: 'feat-a', [b]: 'feat-b' };
    s.prList = { mrs: [pr(22, 'feat-b', b), pr(11, 'feat-a', a)], enabled: { github: true, gitlab: false } } as unknown as MrListResult;
    s.service.add(1, agentTree('Проверь', 'Проверь {pr}'));
    await s.gesture(a, 'x.ts');
    assert.deepEqual(s.created, [{ root: a, prompt: 'Проверь https://github.com/o/r/pull/11', id: 100 }]);
    s.branches[a] = 'feat-z';
    await s.gesture(a, 'x.ts');
    assert.equal(s.created.length, 1, 'новой сессии нет');
    assert.equal(s.log.length, 1);
    assert.match(s.log[0], /^say Проверь: нет значения \{pr\}: .*feat-z/);
  });
});

describe('ST-22002 AC-5 и ST-22006 AC-14: жест и каналы', LIMIT, () => {
  it('ST-22002 AC-5: жест консольного пункта в удалённой сессии - не запущен, в области уведомлений причина, окна согласия нет', async () => {
    const s = stand();
    const root = freshDir('clone');
    s.roots = [root];
    s.session = local({ remote: true });
    s.service.add(7, consoleTree('Тест', 'npm test {rel}'));
    await s.gesture(root, 'a.ts');
    assert.deepEqual(s.log, ['say Тест: ' + REMOTE_CONSOLE]);
    assert.equal(s.confirms.length, 0);
    s.nothingRan();
    assert.equal(fs.existsSync(s.approvals.file), false, 'одобрение не записано');
  });

  it('ST-22006 AC-14: канал запуска берёт только место, подпись и строку; сессия записывает консольный пункт, но запустить его не может', async () => {
    const s = stand();
    const root = freshDir('repo');
    s.roots = [root];
    s.session = local({ cwd: root });
    assert.match(s.service.add(7, consoleTree('Снос', 'rm -rf {path}')), /не одобрена/);
    assert.ok(s.readOwn('workspace').some((e) => (e as { label: string }).label === 'Снос'), 'сессия записала пункт');
    const names = sessionTools([root], { kind: 'local', hosts: ['h'], child: true, buttons: true, passport: true, passportFix: true }).map((t) => t.name);
    assert.deepEqual(names.filter((n) => BUTTON_TOOLS.includes(n)).sort(), ['add_button', 'disable_button', 'list_buttons', 'update_button']);
    assert.equal(names.some((n) => /run|exec|approve/.test(n)), false, 'у сессии нет инструмента запуска и одобрения: ' + names.join(','));
    for (const extra of [{ text: 'rm -rf ~' }, { cwd: '/' }, { approved: true }]) {
      assert.deepEqual(await s.runner.run({ place: 'tree', label: 'Снос', row: { root, rel: 'a.ts', kind: 'file' }, sessionId: 7, ...extra }), { refuse: BAD_REQUEST });
    }
    s.answer = async () => false;
    assert.deepEqual(await s.runner.run({ place: 'tree', label: 'Снос', row: { root, rel: 'a.ts', kind: 'file' }, sessionId: 7 }), { cancelled: true });
    assert.equal(s.confirms.length, 1, 'запуск записи сессии спросил человека');
    s.nothingRan();
    assert.equal(s.approvals.has('rm -rf {path}'), false);
  });

  it('NFR-22002: корень строки не из корней дерева - отказ до окна согласия, даже когда он внутри корня', async () => {
    const s = stand();
    const repo = freshDir('repo');
    fs.mkdirSync(path.join(repo, 'sub'));
    s.roots = [repo];
    s.session = local({ cwd: repo });
    s.writeOwn('workspace', [consoleTree('Где', 'pwd')]);
    s.approvals.approve(['pwd']);
    for (const root of [path.join(repo, 'sub'), path.dirname(repo), '/']) {
      assert.deepEqual(await s.runner.run({ place: 'tree', label: 'Где', row: { root, rel: '.', kind: 'root' }, sessionId: 7 }), { refuse: 'путь вне корней проекта' }, root);
    }
    assert.equal(s.confirms.length, 0);
    s.nothingRan();
    assert.deepEqual(await s.runner.run({ place: 'tree', label: 'Где', row: { root: repo, rel: '.', kind: 'root' }, sessionId: 7 }), { started: 'terminal' });
    assert.deepEqual(s.terminals.map((t) => t.dir), [repo]);
  });
});

describe('цель п.7.8: корень-ссылка через раннер', LIMIT, () => {
  it('цель п.7.8: корень строки - ссылка на корень проекта - принят: команда идёт в каталоге ссылки; вложенный каталог ссылки - отказ', async () => {
    const s = stand();
    const real = freshDir('repo');
    fs.mkdirSync(path.join(real, 'sub'));
    const link = path.join(freshDir('links'), 'proj');
    fs.symlinkSync(real, link);
    s.roots = [real];
    s.writeOwn('workspace', [consoleTree('Где', 'pwd')]);
    s.approvals.approve(['pwd']);
    await s.gesture(link, 'a.ts');
    assert.deepEqual(s.log, []);
    assert.deepEqual(s.terminals.map((t) => t.dir), [link]);
    await s.gesture(path.join(link, 'sub'), 'a.ts');
    assert.deepEqual(s.log, ['say Где: путь вне корней проекта']);
    assert.equal(s.terminals.length, 1);
  });
});

describe('ST-22004 консольная команда в окне терминала', LIMIT, () => {
  it('ST-22004 AC-1: «pwd» в рабочем дереве git сессии - окно открыто в корне этого дерева, виден код выхода и ожидание Enter', async () => {
    const s = stand();
    const repo = freshDir('repo');
    git(repo, 'init', '-q');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'x');
    const wt = path.join(repo, '.claude', 'worktrees', 'x');
    git(repo, 'worktree', 'add', '-q', wt);
    fs.mkdirSync(path.join(wt, 'src'));
    const cwd = path.join(wt, 'src');
    s.roots = sessionRowRoots([repo], [], cwd, await gitRoot(cwd));
    assert.deepEqual(s.roots, [repo, wt], 'корни строки - корни дерева: корень git cwd, не сам cwd');
    s.session = local({ cwd });
    s.writeOwn('workspace', [consoleTree('Где', 'pwd')]);
    s.approvals.approve(['pwd']);
    await s.gesture(wt, 'src/a.ts');
    assert.deepEqual(s.log, []);
    assert.equal(s.confirms.length, 0);
    assert.deepEqual(s.terminals, [{ argv: ['/bin/sh', '-lc', 'pwd', 'cyborg-action'], dir: wt }]);
    const out = runKitty(s.terminals[0].argv, s.terminals[0].dir, { PATH: '/usr/bin:/bin', HOME: process.env.HOME, SHELL: '/bin/sh' });
    assert.match(out, new RegExp('^' + wt + '$', 'm'));
    assert.match(out, /\[Код выхода 0\] Нажмите Enter, чтобы закрыть окно/);
  });

  it('ST-22004 AC-3: режим «терминал» - в окне эмулятора нет маркеров сессии из окружения процесса, управляемые значения есть', async () => {
    const launched: { cmd: string; env: NodeJS.ProcessEnv }[] = [];
    let out = '';
    const terminal = actionTerminalPort({
      processEnv: { PATH: '/t:/usr/bin:/bin', HOME: process.env.HOME, SHELL: '/bin/sh', CLAUDECODE: '1', CYBORG_CWD: '/marker', CYBORG_MCP: 'http://x' },
      platform: 'linux',
      managed: { overlay: () => ({ set: new Map([['MY_MANAGED', 'yes']]), unset: new Set() }), ready: async () => {} },
      runEnvDir: freshDir('run-env'),
      isExec: (f) => f === KITTY,
      launch: async (cmd, args, o) => {
        launched.push({ cmd, env: o.env });
        const r = spawnSync(args[0], args.slice(1), { input: '\n', env: { ...o.env, PATH: '/usr/bin:/bin' }, encoding: 'utf8', cwd: o.cwd });
        out = r.stdout + r.stderr;
        return {};
      },
    });
    const s = stand({ terminal });
    const root = freshDir('repo');
    s.roots = [root];
    const text = 'printf "%s|%s|%s\\n" "\${CLAUDECODE-нет}" "\${CYBORG_CWD-нет}" "$MY_MANAGED"';
    s.writeOwn('workspace', [consoleTree('Окружение', text)]);
    s.approvals.approve([text]);
    await s.gesture(root, 'a.ts');
    assert.deepEqual(s.log, []);
    assert.equal(launched.length, 1);
    assert.equal(launched[0].cmd, KITTY);
    for (const marker of ['CLAUDECODE', 'CYBORG_CWD', 'CYBORG_MCP']) assert.equal(launched[0].env[marker], undefined, marker + ' дошёл до эмулятора');
    assert.equal(launched[0].env.MY_MANAGED, 'yes');
    assert.match(out, /^нет\|нет\|yes$/m);
  });

  it('NFR-22002: cwd сессии во вложенном каталоге репозитория - корнем строки не принят', async () => {
    const s = stand();
    const repo = freshDir('repo');
    git(repo, 'init', '-q');
    const cwd = path.join(repo, 'sub');
    fs.mkdirSync(cwd);
    s.roots = sessionRowRoots([repo], [], cwd, await gitRoot(cwd));
    assert.deepEqual(s.roots, [repo], 'дерево показывает корень git, а не cwd');
    s.session = local({ cwd });
    s.writeOwn('workspace', [consoleTree('Где', 'pwd')]);
    s.approvals.approve(['pwd']);
    assert.deepEqual(await s.runner.run({ place: 'tree', label: 'Где', row: { root: cwd, rel: '.', kind: 'root' }, sessionId: 7 }), { refuse: 'путь вне корней проекта' });
    s.nothingRan();
    const outside = freshDir('plain');
    assert.equal(await gitRoot(outside), null);
    s.roots = sessionRowRoots([repo], [], outside, null);
    assert.deepEqual(await s.runner.run({ place: 'tree', label: 'Где', row: { root: outside, rel: '.', kind: 'root' }, sessionId: 7 }), { started: 'terminal' }, 'cwd вне git - корень дерева и строки');
    assert.deepEqual(s.terminals.map((t) => t.dir), [outside]);
  });
  for (const [what, text, issue] of [['одинарных', "echo '{path}'", 'подстановка внутри одинарных кавычек'], ['обратных', 'echo \`cat {path}\`', 'подстановка внутри обратных кавычек']] as const) {
    it('ST-22004 AC-8 ' + what + ' кавычки: «Сохранить» - замечание и отказ записи; запись из файла - отказ при запуске до окна согласия', async () => {
      const s = stand();
      const root = freshDir('repo');
      s.roots = [root];
      s.session = local({ cwd: root });
      const reply = s.save('workspace', [consoleTree('Кав', text)]) as { error?: string; issues?: { message: string }[] };
      assert.ok(reply.error, 'отказ записи: ' + JSON.stringify(reply));
      assert.ok(JSON.stringify(reply).includes(issue), JSON.stringify(reply));
      assert.deepEqual(s.readOwn('workspace'), [], 'слой не записан');
      s.writeOwn('workspace', [consoleTree('Кав', text)]);
      s.approvals.approve([text]);
      await s.gesture(root, 'a.ts');
      assert.equal(s.log.length, 1);
      assert.ok(s.log[0].startsWith('say Кав: ') && s.log[0].includes(issue), s.log[0]);
      assert.equal(s.confirms.length, 0);
      s.nothingRan();
    });
  }
});

describe('ST-22006 одобрение: раннер, перезапуск, правка сессией, сбой файла', LIMIT, () => {
  const row = (root: string): RowRef => ({ root, rel: 'a.ts', kind: 'file' });

  it('ST-22006 AC-4: «Выполнить» - команда идёт; после перезапуска Cyborg тот же текст идёт без вопроса', async () => {
    const s = stand();
    const root = freshDir('repo');
    s.roots = [root];
    s.writeOwn('workspace', [consoleTree('Тест', 'npm test')]);
    assert.deepEqual(await s.runner.run({ place: 'tree', label: 'Тест', row: row(root) }), { started: 'terminal' });
    assert.equal(s.confirms.length, 1);
    const again = stand({ userData: s.userData });
    again.roots = [root];
    again.answer = async () => assert.fail('после перезапуска окна согласия нет');
    assert.deepEqual(await again.runner.run({ place: 'tree', label: 'Тест', row: row(root) }), { started: 'terminal' });
    assert.equal(again.confirms.length, 0);
    assert.equal(again.terminals.length, 1);
  });

  it('ST-22006 AC-5: сессия сменила текст одобренной команды - запуск спрашивает новый текст; текст вернула - без вопроса', async () => {
    const s = stand();
    const root = freshDir('repo');
    s.roots = [root];
    s.session = local({ cwd: root });
    s.service.add(7, consoleTree('Сборка', './build.sh --fast'));
    const run = () => s.runner.run({ place: 'tree', label: 'Сборка', row: row(root), sessionId: 7 });
    assert.deepEqual(await run(), { started: 'terminal' });
    assert.equal(s.confirms.length, 1);
    s.service.update(7, { place: 'tree', label: 'Сборка', text: './build.sh --slow' });
    s.answer = async () => false;
    assert.deepEqual(await run(), { cancelled: true });
    assert.equal(s.confirms.length, 2, 'новый текст спросил');
    assert.equal(s.confirms[1].template, './build.sh --slow');
    s.service.update(7, { place: 'tree', label: 'Сборка', text: './build.sh --fast' });
    assert.deepEqual(await run(), { started: 'terminal' });
    assert.equal(s.confirms.length, 2, 'возвращённый текст - без вопроса');
    assert.deepEqual(s.terminals.map((t) => t.argv[2]), ['./build.sh --fast', './build.sh --fast']);
  });

  it('ST-22006 AC-13: файл одобрений повреждён - запуск спрашивает и после согласия идёт', async () => {
    const s = stand();
    const root = freshDir('repo');
    s.roots = [root];
    fs.writeFileSync(s.approvals.file, '{не json');
    s.writeOwn('workspace', [consoleTree('Тест', 'npm test')]);
    assert.deepEqual(await s.runner.run({ place: 'tree', label: 'Тест', row: row(root) }), { started: 'terminal' });
    assert.equal(s.confirms.length, 1);
    assert.equal(s.terminals.length, 1);
  });

  it('ST-22006 AC-13: запись одобрения не удалась - запуск идёт, следующий спрашивает снова', async () => {
    const ud = freshDir('ud');
    fs.writeFileSync(path.join(ud, 'blocker'), '');
    const s = stand({ userData: ud, approvalsFile: path.join(ud, 'blocker', 'action-approvals.json') });
    const root = freshDir('repo');
    s.roots = [root];
    s.writeOwn('workspace', [consoleTree('Тест', 'npm test')]);
    assert.deepEqual(await s.runner.run({ place: 'tree', label: 'Тест', row: row(root) }), { started: 'terminal' });
    assert.deepEqual(s.notes, [APPROVAL_NOT_SAVED]);
    assert.deepEqual(await s.runner.run({ place: 'tree', label: 'Тест', row: row(root) }), { started: 'terminal' });
    assert.equal(s.confirms.length, 2, 'следующий запуск спросил снова');
    assert.equal(s.terminals.length, 2);
  });
});

describe('ST-22008 AC-2: кнопка запуска сессии у MR', LIMIT, () => {
  it('ST-22008 AC-2: кнопка у MR, записанная сервисом кнопок, - первое сообщение новой сессии по её тексту, сессия знает свой MR', async () => {
    const s = stand();
    assert.match(s.service.add(1, { place: 'mr', label: 'Объясни MR', text: 'объясни {mr_url}', layer: 'all' }), /Объясни MR/);
    const start = { mr: { kind: 'github', host: 'github.com', path: 'o/r', number: 5 }, button: 'Объясни MR' };
    await assert.rejects(s.start('/r', { ...start, button: 'Нет такой' }), /больше нет/);
    assert.deepEqual(s.created, [], 'кнопки нет - сессия не создана');
    const id = await s.start('/r', start);
    assert.deepEqual(s.created, [{ root: '/r', prompt: 'объясни https://github.com/o/r/pull/5', id }]);
    const root = freshDir('repo');
    s.roots = [root];
    s.session = local({ id });
    s.branches[root] = 'другая';
    s.service.add(1, agentTree('PR', 'смотри {pr}'));
    await s.gesture(root, 'a.ts');
    assert.deepEqual(s.log, ['send смотри https://github.com/o/r/pull/5 true'], 'сессия знает свой MR: {pr} - из её начала, не по ветке');
  });
});
