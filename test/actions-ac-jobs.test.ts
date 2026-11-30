import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { ActionApprovals } from '../src/main/action-approvals';
import { JOBS_CHANNEL, windowJobs, type ActionJobs, type JobView } from '../src/main/action-jobs';
import { resolveActions, type ActionsConfig, type ActionsView } from '../src/main/action-layers';
import { createActionRunner, type RunRequest } from '../src/main/action-run';
import type { ValueCtx } from '../src/main/action-values';
import { bindJobsTeardown, confirmEnd, type QuitQuestion } from '../src/main/quit-confirm';
import { noteStartRefs, registerActionChannels, type Handler } from '../src/main/action-ipc';
import { SessionRefs } from '../src/main/action-values';
import { initJobNotices } from '../src/renderer/action-jobs';
import { bindTreeActions, type RunOutcome } from '../src/renderer/tree-actions';

// Стенд ST-22005: раннер и реестр на настоящем /bin/sh, канал окна - структурная копия, окно - на подставном DOM.

type Listener = (e: any) => void;
class El {
  parent: El | null = null;
  className = '';
  textContent = '';
  type = '';
  disabled = false;
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: El[] = [];
  scrolled: unknown[] = [];
  focused = 0;
  listeners: { type: string; fn: Listener; capture: boolean }[] = [];
  constructor(readonly tag = 'div') {}
  classList = {
    add: (c: string) => { if (!this.classList.contains(c)) this.className = (this.className + ' ' + c).trim(); },
    remove: (c: string) => { this.className = this.className.split(' ').filter((x) => x && x !== c).join(' '); },
    contains: (c: string) => this.className.split(' ').includes(c),
  };
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  append(...n: El[]): void { for (const c of n) c.parent = this; this.children.push(...n); }
  replaceChildren(...n: El[]): void { for (const c of n) c.parent = this; this.children = n; }
  addEventListener(type: string, fn: Listener, capture = false): void { this.listeners.push({ type, fn, capture }); }
  matches(sel: string): boolean { return sel === '[role="treeitem"]' ? this.attrs.role === 'treeitem' : sel === this.tag; }
  closest(sel: string): El | null { for (let n: El | null = this; n; n = n.parent) if (n.matches(sel)) return n; return null; }
  contains(other: El | null): boolean { for (let n = other; n; n = n.parent) if (n === this) return true; return false; }
  scrollIntoView(o: unknown): void { this.scrolled.push(o); }
  focus(): void { this.focused++; }
  click(): void { for (const l of this.listeners) if (l.type === 'click') l.fn({}); }
  all(): El[] { return [this, ...this.children.flatMap((c) => c.all())]; }
}
(globalThis as any).document = { createElement: (t: string) => new El(t), querySelector: () => null };
(globalThis as any).window = { setTimeout, clearTimeout };

/** Событие мыши идёт захватом через контейнер дерева, как в окне. */
function fire(container: El, target: El, type: string, init: Record<string, unknown> = {}) {
  const ev = { type, target, button: 0, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...init, defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
  for (const l of container.listeners) if (l.type === type && l.capture) l.fn(ev);
  return ev;
}

const base = mkdtempSync(join(tmpdir(), 'cyborg-ac-jobs-'));
const allJobs: ActionJobs[] = [];
after(() => {
  for (const j of allJobs) j.killAll();
  rmSync(base, { recursive: true, force: true });
});
let seq = 0;
const PATH = process.env.PATH ?? '/usr/bin:/bin';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 10_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await sleep(20);
  }
  return check();
}
const groupAlive = (pid: number): boolean => { try { process.kill(-pid, 0); return true; } catch { return false; } };
const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v));

const empty: ActionsConfig = { global: undefined, workspace: undefined, globalActions: undefined, workspaceActions: undefined };
type Entry = Record<string, unknown>;
const bg = (label: string, text: string, extra: Entry = {}): Entry => ({ place: 'tree', label, text, kind: 'console', mode: 'background', ...extra });

interface StandOpts { sessionId?: number; bar?: Entry[] }

function stand(entries: Entry[], opts: StandOpts = {}) {
  const dir = join(base, 's' + ++seq);
  const home = join(dir, 'home');
  const root = join(dir, 'repo');
  mkdirSync(home, { recursive: true });
  mkdirSync(root, { recursive: true });
  const config: ActionsConfig = { ...empty, workspaceActions: { version: 1, entries: [...entries, ...(opts.bar ?? [])] } as ActionsConfig['workspaceActions'] };
  const view = (): ActionsView => resolveActions(config, false);
  const approvals = new ActionApprovals(join(dir, 'action-approvals.json'));
  assert.ok(approvals.approve([...entries, ...(opts.bar ?? [])].map((e) => e.text as string)));
  const s = {
    dir, home, root,
    /** Всё, что ушло в окно из главного процесса, каналом и копией. */
    toWindow: [] as { channel: string; payload: unknown }[],
    /** Всё, что ушло в сессию: ввод терминала, текст агенту, вставка, новая сессия. */
    toSession: [] as string[],
    said: [] as string[],
    runs: [] as RunOutcome[],
    sessionClosed: false,
    projectId: 'p',
    menu: null as string | null,
    jobs: undefined as unknown as ActionJobs,
    host: new El('div'),
    container: new El('div'),
    notices: undefined as unknown as { reveal(id: number): void },
    rows: new Map<string, El>(),
    push: (_l: JobView[]) => {},
  };
  s.jobs = windowJobs((channel, payload) => {
    s.toWindow.push({ channel, payload: clone(payload) });
    if (channel === JOBS_CHANNEL) s.push(clone(payload as JobView[]));
  });
  allJobs.push(s.jobs);
  const runner = createActionRunner({
    view,
    ctx: async (req: RunRequest): Promise<ValueCtx> => ({
      projectId: s.projectId,
      place: req.place,
      row: req.row,
      roots: [root],
      session: req.sessionId === undefined ? undefined : { id: req.sessionId, remote: false, exited: s.sessionClosed, cwd: root, task: null, mr: null },
    }),
    ports: { branch: async () => 'main', prs: async () => ({ mrs: [], enabled: { github: false, gitlab: false } }) as never, allows: async () => false, exists: async () => true },
    approvals,
    confirm: async () => { throw new Error('одобренная команда спросила снова'); },
    platform: process.platform,
    env: () => ({ SHELL: '/bin/sh', PATH, HOME: home }),
    shell: () => '/bin/sh',
    dirExists: async (d) => existsSync(d),
    terminal: async () => ({ error: 'режим «терминал» в стенде не участвует' }),
    jobs: s.jobs,
    jobEnv: () => ({ HOME: home, PATH, SHELL: '/bin/sh', ENV: '' }),
    notify: (t) => s.said.push('notify ' + t),
  });
  // Канал actions:run: запрос и ответ проходят структурной копией, как через ipcRenderer.invoke.
  const runAction = async (req: unknown): Promise<RunOutcome> => {
    const out = clone(await runner.run(clone(req))) as RunOutcome;
    s.runs.push(out);
    return out;
  };
  const jobsApi = (host: El) => {
    let cb: (l: JobView[]) => void = () => {};
    const api = {
      actionJobs: async () => clone(s.jobs.list()),
      stopAction: async (id: number) => s.jobs.stop(id),
      closeAction: async (id: number) => s.jobs.close(id),
      onActionJobs: (f: (l: JobView[]) => void) => { cb = f; },
    };
    const ui = initJobNotices(host as unknown as HTMLElement, api);
    s.push = (l) => cb(l);
    return ui;
  };
  s.notices = jobsApi(s.host);
  bindTreeActions(s.container as unknown as HTMLElement, {
    mac: false,
    view,
    ctx: () => ({ ...(opts.sessionId !== undefined ? { sessionId: opts.sessionId } : {}), projectId: s.projectId, exited: s.sessionClosed }),
    api: {
      actionMenu: async () => s.menu,
      runAction: (req) => runAction(req),
      openPath: async () => {},
      runFile: async () => {},
      runnable: async () => true,
      trashPath: async () => null,
    },
    send: (text, submit) => s.toSession.push('send ' + text + ' ' + submit),
    paste: (paths) => s.toSession.push('paste ' + paths.join(' ')),
    newSession: async (r, start) => void s.toSession.push('newSession ' + r + ' ' + JSON.stringify(start)),
    say: (text) => s.said.push(text),
    reveal: (job) => s.notices.reveal(job),
    rowAlive: () => true,
    refresh: () => {},
  });
  const row = (rel: string): El => {
    let r = s.rows.get(rel);
    if (!r) {
      r = new El('div');
      r.attrs.role = 'treeitem';
      r.dataset.key = root + '\u0001' + rel;
      r.className = 'row file';
      s.container.append(r);
      s.rows.set(rel, r);
    }
    return r;
  };
  return {
    ...s,
    get s() { return s; },
    runAction,
    row,
    /** Жест Alt и левый клик по строке. */
    gesture: (rel: string) => fire(s.container, row(rel), 'click', { altKey: true }),
    /** Правый клик: меню строки, выбор пункта label. */
    pick: (rel: string, label: string) => { s.menu = label; return fire(s.container, row(rel), 'contextmenu', { button: 2 }); },
    /** Окно перезагружено: новые уведомления берут реестр заново. */
    reload: () => { const host = new El('div'); return { host, ui: jobsApi(host) }; },
    notice: (id: number, host = s.host) => host.children.find((c) => c.dataset.job === String(id)),
  };
}
type Stand = ReturnType<typeof stand>;

const titleOf = (box: El | undefined) => box?.all().find((n) => n.className === 'action-job-title')?.textContent;
const buttonOf = (box: El | undefined) => box?.all().find((n) => n.tag === 'button');
const linesOf = (box: El | undefined) => box?.all().find((n) => n.tag === 'pre')?.textContent;
const doneJob = (st: Stand, id: number, ms = 10_000) => until(() => st.s.jobs.list().find((j) => j.id === id)?.state === 'done', ms);
const started = (st: Stand) => st.s.runs.filter((r): r is { started: 'job'; id: number } => 'started' in r && r.started === 'job');

/** Задержка цикла событий главного процесса: сколько ждёт обработчик, поставленный в очередь. */
function lagProbe() {
  let max = 0;
  let live = true;
  const loop = (): void => {
    const t = Date.now();
    setImmediate(() => {
      max = Math.max(max, Date.now() - t);
      if (live) setTimeout(loop, 5);
    });
  };
  loop();
  return { stop: () => { live = false; return max; } };
}

const LIMIT = { timeout: 30_000, skip: process.platform === 'win32' };

describe('ST-22005: фоновая команда через раннер, канал окна и уведомления', LIMIT, () => {
  it('ST-22005 AC-1: жест пункта «sleep 60» в режиме «фон» - уведомление «Идёт: Сон» с «Остановить», раннер не ждёт команду, цикл событий свободен', async () => {
    const st = stand([bg('Сон', 'sleep 60', { gesture: 'alt+left' })], { sessionId: 7 });
    const t0 = Date.now();
    st.gesture('a.ts');
    assert.ok(await until(() => st.s.runs.length === 1, 3000), 'запуск не вернулся');
    assert.ok(Date.now() - t0 < 3000, 'раннер ждал команду');
    const [job] = started(st);
    assert.ok(job, JSON.stringify(st.s.runs));
    const box = st.notice(job.id);
    assert.equal(titleOf(box), 'Идёт: Сон');
    assert.equal(buttonOf(box)?.textContent, 'Остановить');
    assert.equal(st.s.jobs.list()[0].state, 'running');
    // Терминал сессии отвечает: ввод сессии идёт тем же циклом событий главного процесса, он не занят командой.
    const probe = lagProbe();
    await sleep(300);
    assert.ok(probe.stop() < 200, 'цикл событий занят');
    assert.deepEqual(st.s.toSession, []);
    buttonOf(box)!.click();
    assert.ok(await doneJob(st, job.id), 'не остановлена');
    assert.equal(titleOf(st.notice(job.id)), 'Сон: остановлено');
  });

  for (const [n, want] of [[3, 3], [20, 20], [21, 20], [25, 20]] as const) {
    it('ST-22005 AC-3: команда напечатала ' + n + ' строк и вышла с кодом 0 - итог «код выхода 0» и ' + (n === want ? 'все ' + n : 'последние 20') + ' строк в уведомлении', async () => {
      const nums = Array.from({ length: n }, (_, i) => String(i + 1));
      const st = stand([bg('Строки', "printf 'l%s\\n' " + nums.join(' '))]);
      st.pick('a.ts', 'Строки');
      assert.ok(await until(() => started(st).length === 1), JSON.stringify(st.s.runs));
      const id = started(st)[0].id;
      assert.ok(await doneJob(st, id));
      const box = st.notice(id);
      assert.equal(titleOf(box), 'Строки: код выхода 0');
      assert.equal(linesOf(box), nums.slice(n - want).map((x) => 'l' + x).join('\n'));
      assert.equal(buttonOf(box)?.textContent, 'Закрыть');
    });
  }

  it('ST-22005 AC-3: код выхода в итоге - настоящий код команды', async () => {
    const st = stand([bg('Сбой', 'echo a; exit 3')]);
    st.pick('a.ts', 'Сбой');
    assert.ok(await until(() => started(st).length === 1));
    const id = started(st)[0].id;
    assert.ok(await doneJob(st, id));
    assert.equal(titleOf(st.notice(id)), 'Сбой: код выхода 3');
    assert.equal(linesOf(st.notice(id)), 'a');
  });

  it('ST-22005 AC-4: команда ничего не напечатала - итог «код выхода 0» и строка «вывода нет»', async () => {
    const st = stand([bg('Тихо', 'true')]);
    st.pick('a.ts', 'Тихо');
    assert.ok(await until(() => started(st).length === 1));
    const id = started(st)[0].id;
    assert.ok(await doneJob(st, id));
    assert.equal(titleOf(st.notice(id)), 'Тихо: код выхода 0');
    assert.equal(linesOf(st.notice(id)), 'вывода нет');
  });

  it('ST-22005 AC-6: повтор той же записи с той же командой - отказ «уже идёт», уведомление идущей прокручено и подсвечено, фокус не тронут, второй команды нет', async () => {
    const st = stand([bg('Тесты', 'sleep 30', { gesture: 'alt+left' })]);
    st.gesture('a.ts');
    assert.ok(await until(() => started(st).length === 1));
    const id = started(st)[0].id;
    st.gesture('a.ts');
    assert.ok(await until(() => st.s.runs.length === 2));
    assert.deepEqual(st.s.runs[1], { refuse: 'уже идёт', job: id });
    assert.ok(st.s.said.includes('Тесты: уже идёт'), st.s.said.join('|'));
    const box = st.notice(id)!;
    assert.deepEqual(box.scrolled, [{ block: 'nearest' }]);
    assert.ok(box.classList.contains('flash'));
    assert.ok(st.s.host.all().every((n) => n.focused === 0));
    assert.equal(st.s.jobs.count(), 1);
    assert.equal(st.s.host.children.length, 1);
    st.s.jobs.killAll();
  });

  it('ST-22005 AC-7: окно перезагружено при другом проекте - «Идёт» на месте; сессия, с полосы которой запущена команда, закрыта - команда идёт дальше и даёт итог', async () => {
    const st = stand([], { sessionId: 7, bar: [{ place: 'bar', label: 'Долго', kind: 'console', mode: 'background', text: 'echo $$ > "$HOME/pid"; sleep 1; echo после', after: null }] });
    const out = await st.runAction({ place: 'bar', label: 'Долго', sessionId: 7 });
    assert.ok('started' in out && out.started === 'job', JSON.stringify(out));
    const id = (out as { id: number }).id;
    // Смена проекта и перезагрузка: уведомления окна строятся заново из реестра главного процесса.
    st.s.projectId = 'другой';
    const fresh = st.reload();
    await sleep(0);
    assert.equal(titleOf(st.notice(id, fresh.host)), 'Идёт: Долго');
    assert.equal(buttonOf(st.notice(id, fresh.host))?.textContent, 'Остановить');
    // Сессия закрыта: её группа процессов снимается, фоновая команда в своей группе.
    const pidFile = join(st.s.home, 'pid');
    assert.ok(await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== ''));
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    assert.ok(pid > 0, JSON.stringify(readFileSync(pidFile, 'utf8')) + JSON.stringify(st.s.runs));
    const pgid = Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)]).toString().trim());
    assert.equal(pgid, pid, 'команда не в своей группе процессов');
    assert.notEqual(pgid, Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)]).toString().trim()));
    st.s.sessionClosed = true;
    assert.ok(await doneJob(st, id));
    assert.equal(titleOf(st.notice(id, fresh.host)), 'Долго: код выхода 0');
    assert.equal(linesOf(st.notice(id, fresh.host)), 'после');
  });

  it('ST-22005 AC-8: идут две фоновые команды - окно подтверждения выхода называет число 2; «Отмена» их не трогает, выход снимает их группы', async () => {
    const st = stand([bg('Первая', 'echo $$ > "$HOME/a"; sleep 30 & sleep 30; wait'), bg('Вторая', 'echo $$ > "$HOME/b"; sleep 30')]);
    st.pick('a.ts', 'Первая');
    st.pick('a.ts', 'Вторая');
    assert.ok(await until(() => started(st).length === 2), JSON.stringify(st.s.runs));
    const pids: number[] = [];
    for (const f of ['a', 'b']) {
      assert.ok(await until(() => existsSync(join(st.s.home, f)) && readFileSync(join(st.s.home, f), 'utf8').trim() !== ''));
      pids.push(Number(readFileSync(join(st.s.home, f), 'utf8').trim()));
    }
    assert.ok(pids.every(groupAlive));
    const app = new EventEmitter();
    const proc = new EventEmitter();
    bindJobsTeardown((l) => app.on('will-quit', l), (l) => proc.on('exit', l), st.s.jobs);
    const asked: QuitQuestion[] = [];
    const deps = (answer: number) => ({ unsavedEdits: () => 0, sessions: () => 0, jobs: () => st.s.jobs.count(), ask: (q: QuitQuestion) => (asked.push(q), answer) });
    let quits = 0;
    const quit = () => { quits++; app.emit('will-quit'); };
    if (confirmEnd(deps(1), 'Выйти')) quit();
    assert.equal(asked.length, 1);
    assert.equal(asked[0].message, 'Фоновых команд: 2');
    assert.deepEqual(asked[0].buttons, ['Выйти', 'Отмена']);
    assert.equal(asked[0].cancelId, 1);
    assert.equal(quits, 0);
    await sleep(200);
    assert.ok(pids.every(groupAlive), '«Отмена» сняла команды');
    if (confirmEnd(deps(0), 'Выйти')) quit();
    assert.equal(quits, 1);
    assert.ok(await until(() => pids.every((p) => !groupAlive(p)), 3000), 'группы не сняты');
  });

  it('ST-22005 AC-9: фоновая команда из дерева сессии и с полосы завершилась - в сессию ничего не отправлено, итог ушёл только в окно', async () => {
    const st = stand([bg('Дерево', 'echo из дерева', { gesture: 'alt+left' })], { sessionId: 7, bar: [{ place: 'bar', label: 'Полоса', kind: 'console', mode: 'background', text: 'echo с полосы', after: null }] });
    const { CommandBars } = await import('../src/renderer/command-bar');
    const bars = new CommandBars({
      mac: false,
      send: (id, data) => st.s.toSession.push('input ' + id + ' ' + data),
      layout: () => {},
      openButtons: () => {},
      workspaceOpen: () => true,
      disableButton: async () => ({}),
      menu: () => {},
      undoButtons: async () => ({}),
      runAction: (req) => st.runAction(req),
      reveal: (job) => st.s.notices.reveal(job),
    });
    const target = { id: 7, isExited: () => false, values: async () => ({}), focus: () => {} };
    st.gesture('a.ts');
    await bars.run(target, { label: 'Полоса', text: 'echo с полосы', submit: true, kind: 'console' } as never);
    assert.ok(await until(() => started(st).length === 2), JSON.stringify(st.s.runs));
    for (const j of started(st)) assert.ok(await doneJob(st, j.id));
    await sleep(300);
    assert.deepEqual(started(st).map((j) => linesOf(st.notice(j.id))).sort(), ['из дерева', 'с полосы']);
    assert.deepEqual(st.s.toSession, []);
    assert.ok(st.s.toWindow.length > 0);
    assert.deepEqual([...new Set(st.s.toWindow.map((m) => m.channel))], [JOBS_CHANNEL]);
  });

  it('ST-22005 AC-10: десять фоновых команд с быстрым выводом - нажатие кнопки доходит до сессии сразу, цикл событий свободен, окно получает только смены состояния', async () => {
    const st = stand([bg('Поток', 'yes {name} | head -n 400000', { gesture: 'alt+left' })], { sessionId: 7 });
    const { CommandBars } = await import('../src/renderer/command-bar');
    const sent: { data: string; at: number }[] = [];
    const bars = new CommandBars({
      mac: false,
      send: (_id, data) => sent.push({ data, at: Date.now() }),
      layout: () => {}, openButtons: () => {}, workspaceOpen: () => true, disableButton: async () => ({}), menu: () => {}, undoButtons: async () => ({}),
    });
    const target = { id: 7, isExited: () => false, values: async () => ({}), focus: () => {} };
    for (let i = 0; i < 10; i++) {
      st.gesture('f' + i + '.ts');
      assert.ok(await until(() => st.s.runs.length === i + 1));
    }
    assert.ok(await until(() => started(st).length === 10), JSON.stringify(st.s.runs));
    const probe = lagProbe();
    const presses: number[] = [];
    while (st.s.jobs.count() > 0 && presses.length < 40) {
      const t = Date.now();
      await bars.run(target, { label: 'Набор', text: 'x', submit: false });
      presses.push(sent.at(-1)!.at - t);
      await sleep(25);
    }
    for (const j of started(st)) assert.ok(await doneJob(st, j.id, 20_000));
    const lag = probe.stop();
    assert.ok(presses.length > 0);
    assert.ok(Math.max(...presses) < 200, 'кнопка ждала: ' + Math.max(...presses) + ' мс');
    assert.ok(lag < 500, 'цикл событий занят ' + lag + ' мс');
    // 10 запусков и 10 итогов: вывод в окно по строкам не идёт.
    assert.equal(st.s.toWindow.length, 20);
    for (const j of started(st)) assert.equal(st.s.jobs.list().find((v) => v.id === j.id)!.lines.length, 20);
  });
});

describe('ссылки {task} и {pr} сессии ставит главный процесс', () => {
  it('NFR-22002: {task} и {pr} сессии - из её начала в session:create; ни один канал действий их не перезаписывает и не ставит чужой сессии', async () => {
    const refs = new SessionRefs();
    noteStartRefs(refs, 7, { mr: { kind: 'github', host: 'github.com', path: 'o/r', number: 5 } });
    noteStartRefs(refs, 8, { task: { kind: 'github', host: 'github.com', path: 'o/r', number: 12 } });
    noteStartRefs(refs, 9, { jira: { key: 'PRJ-1' } });
    const before = [7, 8, 9, 10].map((id) => refs.get(id));
    assert.deepEqual(before, [
      { task: null, mr: 'https://github.com/o/r/pull/5' },
      { task: 'https://github.com/o/r/issues/12', mr: null },
      { task: 'PRJ-1', mr: null },
      { task: null, mr: null },
    ]);
    // Неверная ссылка в начале сессии значения не даёт.
    noteStartRefs(refs, 11, { task: { kind: 'github', host: 'evil.example', path: 'o/r', number: 1 }, mr: { kind: 'x' } });
    assert.deepEqual(refs.get(11), { task: null, mr: null });
    const handlers = new Map<string, Handler>();
    registerActionChannels({ handle: (channel, fn) => void handlers.set(channel, fn) }, {
      approved: () => false,
      menu: async () => null,
      run: async () => ({ refuse: 'неверный запрос запуска' }),
      jobs: { list: () => [], stop: () => {}, close: () => {} },
    });
    assert.ok(!handlers.has('actions:session-ref'));
    const forged = (id: number) => ({ id, task: { kind: 'github', host: 'github.com', path: 'evil/x', number: 1 }, mr: { kind: 'github', host: 'github.com', path: 'evil/x', number: 2 }, jira: { key: 'EVIL-1' } });
    for (const [channel, fn] of handlers) {
      for (const id of [7, 8, 9, 10]) {
        try {
          await fn({}, forged(id));
        } catch {
          // Отказ канала - тоже исход: ссылки не тронуты.
        }
      }
      assert.deepEqual([7, 8, 9, 10].map((id) => refs.get(id)), before, channel);
    }
  });

  it('NFR-22002: главный процесс заводит каналы действий только через registerActionChannels', () => {
    const main = readFileSync(join(process.cwd(), 'src/main/main.ts'), 'utf8');
    assert.deepEqual(main.match(/['"`]actions:[^'"`]*/g) ?? [], [], 'имя канала actions: в main.ts мимо registerActionChannels');
    assert.equal(main.match(/registerActionChannels\(ipcMain,/g)?.length, 1);
  });
  it('цель п.7.29: main.ts открывает сессию действия через startSession и окно терминала через actionTerminalPort', () => {
    const main = readFileSync(join(process.cwd(), 'src/main/main.ts'), 'utf8');
    assert.match(main, /return startSession\(/, 'session:create мимо startSession (ST-22003 AC-7, AC-9; ST-22008 AC-2)');
    assert.match(main, /actionTerminalPort\(\{ processEnv: process\.env,/, 'окно терминала мимо actionTerminalPort (ST-22004 AC-3)');
  });
});
