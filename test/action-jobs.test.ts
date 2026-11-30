import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { ChildProcess } from 'node:child_process';
import { ActionJobs, EXIT_SETTLE_MS, JOBS_CHANNEL, JOB_PREFIX, windowJobs, STOP_GRACE_MS, jobArgv, nodeSpawnPort, systemJobsDeps, type JobView, type JobsDeps, type SpawnPort } from '../src/main/action-jobs';
import { toShellScript } from '../src/main/action-shell';
import { initJobNotices } from '../src/renderer/action-jobs';

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  constructor(public pid: number | undefined) { super(); }
}

type Timer = { fn: () => void; ms: number; live: boolean };

function rig(opts: { throwOnSpawn?: string; noPid?: boolean } = {}) {
  const children: FakeChild[] = [];
  const spawns: { cmd: string; args: string[]; opts: unknown }[] = [];
  const kills: [number, string][] = [];
  const emits: JobView[][] = [];
  const timers: Timer[] = [];
  let pid = 1000;
  const spawn: SpawnPort = {
    spawn(cmd, args, o) {
      if (opts.throwOnSpawn) throw new Error(opts.throwOnSpawn);
      spawns.push({ cmd, args, opts: o });
      const c = new FakeChild(opts.noPid ? undefined : ++pid);
      children.push(c);
      return c as unknown as ChildProcess;
    },
    kill(p, s) { kills.push([p, s]); },
  };
  const deps: JobsDeps = {
    spawn,
    emit: (l) => emits.push(l),
    setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; },
    clearTimer: (t) => { (t as Timer).live = false; },
  };
  const fire = (ms: number): void => {
    for (const t of timers.slice()) if (t.live && t.ms === ms) { t.live = false; t.fn(); }
  };
  return { jobs: new ActionJobs(deps), children, spawns, kills, emits, timers, fire };
}

const req = (label: string, key = label) => ({ key, label, argv: jobArgv('/bin/sh', 'true', []), cwd: '/tmp', env: { PATH: '/usr/bin:/bin' } });

describe('ActionJobs на подставном spawn', () => {
  it('ST-22005 AC-1: запуск - «Идёт: <подпись>», своя группа, ввод пуст, start не ждёт команду', () => {
    const r = rig();
    const out = r.jobs.start(req('Сон'));
    assert.deepEqual(out, { id: 1 });
    assert.equal(r.spawns.length, 1);
    assert.deepEqual(r.spawns[0].opts, { cwd: '/tmp', env: { PATH: '/usr/bin:/bin' }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(r.spawns[0].cmd, '/bin/sh');
    assert.deepEqual(r.spawns[0].args, ['-lc', JOB_PREFIX + 'true', 'cyborg-action']);
    assert.deepEqual(r.jobs.list(), [{ id: 1, label: 'Сон', state: 'running', title: 'Идёт: Сон', lines: [] }]);
    assert.deepEqual(r.emits.at(-1), r.jobs.list());
    assert.equal(r.jobs.count(), 1);
  });

  it('ST-22005 AC-1: argv без «exec 2>&1» получает его первой строкой скрипта, повтор не удваивает', () => {
    const r = rig();
    r.jobs.start({ ...req('a'), argv: ['/bin/bash', '-lc', 'echo {x}', 'cyborg-action', 'v'] });
    r.jobs.start({ ...req('b'), argv: jobArgv('/bin/bash', 'echo', ['v']) });
    assert.deepEqual(r.spawns[0].args, ['-lc', 'exec 2>&1\necho {x}', 'cyborg-action', 'v']);
    assert.deepEqual(r.spawns[1].args, ['-lc', 'exec 2>&1\necho', 'cyborg-action', 'v']);
  });

  it('ST-22005 AC-2: «Остановить» - SIGTERM группе, через 2 с SIGKILL, итог «остановлено»', () => {
    const r = rig();
    r.jobs.start(req('Сон'));
    const pid = r.children[0].pid as number;
    r.jobs.stop(1);
    assert.deepEqual(r.kills, [[-pid, 'SIGTERM']]);
    assert.equal(STOP_GRACE_MS, 2000);
    assert.equal(r.jobs.list()[0].state, 'running');
    r.fire(2000);
    assert.deepEqual(r.kills, [[-pid, 'SIGTERM'], [-pid, 'SIGKILL']]);
    r.children[0].emit('exit', null, 'SIGKILL');
    r.children[0].emit('close', null, 'SIGKILL');
    assert.equal(r.jobs.list()[0].title, 'Сон: остановлено');
    assert.equal(r.jobs.count(), 0);
  });

  for (const [what, code, signal] of [['кодом 0', 0, null], ['кодом 143', 143, null], ['сигналом SIGTERM', null, 'SIGTERM'], ['сигналом SIGKILL', null, 'SIGKILL']] as const) {
    it(`цель п.7.2: остановленная команда, завершившаяся ${what}, - «остановлено»`, () => {
      const r = rig();
      r.jobs.start(req('Сборка'));
      r.jobs.stop(1);
      r.children[0].emit('exit', code, signal);
      r.children[0].emit('close', code, signal);
      assert.equal(r.jobs.list()[0].title, 'Сборка: остановлено');
    });
  }

  it('цель п.7.2: повторное «Остановить» второй SIGTERM не шлёт, у завершённой - ничего', () => {
    const r = rig();
    r.jobs.start(req('a'));
    r.jobs.stop(1);
    r.jobs.stop(1);
    assert.equal(r.kills.length, 1);
    r.children[0].emit('exit', 0, null);
    r.children[0].emit('close', 0, null);
    r.fire(2000);
    const before = r.kills.length;
    r.jobs.stop(1);
    r.jobs.stop(99);
    assert.equal(r.kills.length, before);
  });

  it('цель п.7.22: выход оболочки - итог сразу, оставшимся в группе SIGTERM и через 2 с SIGKILL, итог не меняется', () => {
    const r = rig();
    r.jobs.start(req('Тест'));
    const c = r.children[0];
    const pid = c.pid as number;
    c.stdout.emit('data', Buffer.from('ok\n'));
    c.emit('exit', 0, null);
    assert.deepEqual(r.kills, [[-pid, 'SIGTERM']]);
    // Остаток группы держит канал: close не приходит, итог - по выходу оболочки.
    r.fire(EXIT_SETTLE_MS);
    assert.deepEqual(r.jobs.list()[0], { id: 1, label: 'Тест', state: 'done', title: 'Тест: код выхода 0', lines: ['ok'] });
    r.fire(2000);
    assert.deepEqual(r.kills, [[-pid, 'SIGTERM'], [-pid, 'SIGKILL']]);
    c.emit('close', null, 'SIGKILL');
    assert.equal(r.jobs.list()[0].title, 'Тест: код выхода 0');
  });

  it('цель п.7.22: close раньше срока ожидания - итог по close, второго итога нет', () => {
    const r = rig();
    r.jobs.start(req('a'));
    r.children[0].emit('exit', 3, null);
    r.children[0].emit('close', 3, null);
    const n = r.emits.length;
    r.fire(EXIT_SETTLE_MS);
    assert.equal(r.emits.length, n);
    assert.equal(r.jobs.list()[0].title, 'a: код выхода 3');
  });

  it('ST-22005 AC-4: без вывода - строка «вывода нет»', () => {
    const r = rig();
    r.jobs.start(req('a'));
    r.children[0].emit('exit', 0, null);
    r.children[0].emit('close', 0, null);
    assert.deepEqual(r.jobs.list()[0].lines, ['вывода нет']);
  });

  it('ST-22005 AC-6: повтор той же записи с той же командой - «уже идёт» с номером уведомления; после итога - новый запуск', () => {
    const r = rig();
    assert.deepEqual(r.jobs.start(req('a', 'K')), { id: 1 });
    assert.deepEqual(r.jobs.start(req('a', 'K')), { busy: 1 });
    assert.equal(r.spawns.length, 1);
    r.children[0].emit('exit', 0, null);
    r.children[0].emit('close', 0, null);
    assert.deepEqual(r.jobs.start(req('a', 'K')), { id: 2 });
  });

  it('цель п.6.7: другой файл той же записи идёт параллельно, тот же - «уже идёт»', () => {
    const r = rig();
    const key = (file: string, cwd = '/p') => JSON.stringify(['tree', 'Тест', `npm test ${file}`, cwd]);
    assert.deepEqual(r.jobs.start(req('Тест', key('a.test.ts'))), { id: 1 });
    assert.deepEqual(r.jobs.start(req('Тест', key('b.test.ts'))), { id: 2 });
    assert.deepEqual(r.jobs.start(req('Тест', key('a.test.ts'))), { busy: 1 });
    assert.deepEqual(r.jobs.start(req('Тест', key('a.test.ts', '/q'))), { id: 3 });
    assert.equal(r.jobs.count(), 3);
  });

  it('ST-22005 AC-7: реестр в главном процессе - новое окно получает «Идёт» из list(), закрытие сессии команду не трогает', () => {
    const r = rig();
    r.jobs.start(req('Сон'));
    // Окно перезагружено: интерфейс спрашивает реестр заново.
    assert.deepEqual(r.jobs.list(), [{ id: 1, label: 'Сон', state: 'running', title: 'Идёт: Сон', lines: [] }]);
    assert.deepEqual(r.kills, []);
  });

  it('ST-22005 AC-9: реестр обращается только к spawn, emit и таймерам, windowJobs шлёт перемены только в окно', () => {
    const touched = new Set<string>();
    const r = rig();
    const base = { spawn: { spawn: (...a: Parameters<SpawnPort['spawn']>) => { const c = new FakeChild(7); r.children.push(c); void a; return c as unknown as ChildProcess; }, kill() {} }, emit() {}, setTimer: () => 0, clearTimer() {} };
    const deps = new Proxy(base, { get(t, p) { touched.add(String(p)); return (t as any)[p]; } }) as unknown as JobsDeps;
    const jobs = new ActionJobs(deps);
    jobs.start(req('a'));
    r.children[0].stdout.emit('data', Buffer.from('x\n'));
    r.children[0].emit('exit', 0, null);
    r.children[0].emit('close', 0, null);
    jobs.close(1);
    assert.deepEqual([...touched].sort(), ['clearTimer', 'emit', 'setTimer', 'spawn']);
    const sent: string[] = [];
    const port = { spawn: () => { const c = new FakeChild(9); r.children.push(c); return c as unknown as ChildProcess; }, kill() {} } as SpawnPort;
    const w = windowJobs((channel) => sent.push(channel), port);
    w.start(req('b'));
    r.children.at(-1)!.emit('exit', 0, null);
    r.children.at(-1)!.emit('close', 0, null);
    assert.deepEqual(sent, [JOBS_CHANNEL, JOBS_CHANNEL]);
    assert.equal(JOBS_CHANNEL, 'actions:jobs-changed');
  });

  it('ST-22005 AC-10: десять команд с быстрым выводом - emit только на смене состояния, вывод по событиям data', () => {
    const r = rig();
    for (let i = 0; i < 10; i++) r.jobs.start(req(`j${i}`));
    assert.equal(r.emits.length, 10);
    for (const c of r.children) {
      assert.equal(c.stdout.listenerCount('data'), 1);
      assert.equal(c.stderr.listenerCount('data'), 1);
      for (let k = 0; k < 2000; k++) c.stdout.emit('data', Buffer.from(`line ${k}\n`));
    }
    assert.equal(r.emits.length, 10);
    for (const c of r.children) { c.emit('exit', 0, null); c.emit('close', 0, null); }
    assert.equal(r.emits.length, 20);
    assert.deepEqual(r.jobs.list()[0].lines.at(-1), 'line 1999');
    assert.equal(r.jobs.list()[0].lines.length, 20);
  });

  it('цель п.7.35: в пути вывода нет синхронных вызовов - в action-jobs.ts нет «Sync(»', () => {
    const src = readFileSync(join(process.cwd(), 'src/main/action-jobs.ts'), 'utf8');
    assert.doesNotMatch(src, /Sync\(/);
  });

  it('цель п.7.27: spawn бросил - «не запущено: <причина>», «вывода нет»', () => {
    const r = rig({ throwOnSpawn: 'нет оболочки' });
    assert.deepEqual(r.jobs.start(req('a')), { id: 1 });
    assert.deepEqual(r.jobs.list(), [{ id: 1, label: 'a', state: 'done', title: 'a: не запущено: нет оболочки', lines: ['вывода нет'] }]);
    assert.equal(r.jobs.count(), 0);
  });

  it('цель п.7.27: ошибка запуска событием error - «не запущено»; без кода выхода - «завершено сигналом»', () => {
    // Процесс не появился: pid нет, Node шлёт error.
    const e = rig({ noPid: true });
    e.jobs.start(req('a'));
    e.children[0].emit('error', new Error('spawn /bin/nope ENOENT'));
    e.children[0].emit('close', -2, null);
    assert.equal(e.jobs.list()[0].title, 'a: не запущено: spawn /bin/nope ENOENT');
    assert.equal(e.jobs.count(), 0);
    const r = rig();
    r.jobs.start(req('b'));
    r.children[0].emit('exit', null, 'SIGSEGV');
    r.children[0].emit('close', null, 'SIGSEGV');
    assert.equal(r.jobs.list()[0].title, 'b: завершено сигналом SIGSEGV');
  });

  it('цель п.7.28: уведомления в порядке запуска, без предела числа; «Закрыть» убирает только итог', () => {
    const r = rig();
    for (let i = 0; i < 50; i++) r.jobs.start(req(`j${i}`));
    assert.deepEqual(r.jobs.list().map((j) => j.id), Array.from({ length: 50 }, (_, i) => i + 1));
    r.jobs.close(2);
    assert.equal(r.jobs.list().length, 50);
    r.children[1].emit('exit', 0, null);
    r.children[1].emit('close', 0, null);
    r.jobs.close(2);
    assert.equal(r.jobs.list().length, 49);
    assert.ok(!r.jobs.list().some((j) => j.id === 2));
    assert.equal(r.emits.at(-1)?.length, 49);
  });

  it('цель п.7.28: команда, снятая выходом из Cyborg, итога не даёт', () => {
    const r = rig();
    r.jobs.start(req('a'));
    const n = r.emits.length;
    r.jobs.killAll();
    r.children[0].emit('exit', null, 'SIGKILL');
    r.children[0].emit('close', null, 'SIGKILL');
    r.fire(EXIT_SETTLE_MS);
    assert.equal(r.emits.length, n);
  });

  it('цель п.7.29: killAll - SIGKILL всем группам синхронно, включая остатки группы после итога; таймеры сняты', () => {
    const r = rig();
    r.jobs.start(req('a'));
    r.jobs.start(req('b'));
    r.jobs.start(req('c'));
    const [a, b, c] = r.children;
    c.emit('exit', 0, null);
    c.emit('close', 0, null);
    r.kills.length = 0;
    r.jobs.killAll();
    assert.deepEqual(r.kills, [[-(a.pid as number), 'SIGKILL'], [-(b.pid as number), 'SIGKILL'], [-(c.pid as number), 'SIGKILL']]);
    assert.ok(r.timers.every((t) => !t.live));
  });

  it('kill бросил (группы уже нет) - не роняет', () => {
    const r = rig();
    const jobs = new ActionJobs({ spawn: { spawn: () => { const c = new FakeChild(5); r.children.push(c); return c as unknown as ChildProcess; }, kill() { throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); } }, emit() {}, setTimer: () => 0, clearTimer() {} });
    jobs.start(req('a'));
    assert.doesNotThrow(() => jobs.stop(1));
    assert.doesNotThrow(() => jobs.killAll());
  });
});

// Настоящий /bin/sh во временном каталоге с подставленным HOME.
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function realJobs() {
  const emits: JobView[][] = [];
  let wake: (() => void) | null = null;
  const jobs = new ActionJobs(systemJobsDeps((l) => { emits.push(l); wake?.(); }));
  const done = (id: number, ms = 10_000): Promise<JobView> => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('итога нет')), ms);
    const check = (): void => {
      const v = jobs.list().find((j) => j.id === id);
      if (v?.state === 'done') { clearTimeout(t); wake = null; resolve(v); }
    };
    wake = check;
    check();
  });
  return { jobs, emits, done };
}

function home(): string {
  const d = mkdtempSync(join(tmpdir(), 'cyborg-jobs-'));
  dirs.push(d);
  return d;
}

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitDead = async (pid: number, ms: number): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (!alive(pid)) return true; await new Promise((r) => setTimeout(r, 50)); }
  return !alive(pid);
};
const env = (h: string): Record<string, string> => ({ HOME: h, PATH: '/usr/bin:/bin', SHELL: '/bin/sh', ENV: '' });

describe('ActionJobs на настоящем /bin/sh', { skip: process.platform === 'win32' }, () => {
  it('ST-22004 AC-13: каталог из профиля логин-оболочки есть в итоге, шаблон - параметром', async () => {
    const h = home();
    writeFileSync(join(h, '.profile'), 'PATH="$HOME/from-profile:$PATH"; export PATH\n');
    const shell = toShellScript('echo "$PATH"; echo {name}', { name: 'a b; touch x' }, ['name']);
    assert.ok('script' in shell);
    const { jobs, done } = realJobs();
    const out = jobs.start({ key: 'k', label: 'Путь', argv: jobArgv('/bin/sh', shell.script, shell.args), cwd: h, env: env(h) });
    assert.ok('id' in out);
    const v = await done(out.id);
    assert.equal(v.title, 'Путь: код выхода 0');
    assert.ok(v.lines[0].split(':').includes(join(h, 'from-profile')), v.lines.join('|'));
    assert.equal(v.lines[1], 'a b; touch x');
    assert.throws(() => readFileSync(join(h, 'x')));
  });

  it('ST-22005 AC-1: stdout и stderr - один поток в порядке оболочки, ввод пуст', async () => {
    const h = home();
    const { jobs, done } = realJobs();
    const out = jobs.start({ key: 'k', label: 'Поток', argv: jobArgv('/bin/sh', 'echo a; echo b >&2; echo c; cat; echo end', []), cwd: h, env: env(h) }) as { id: number };
    const v = await done(out.id);
    assert.deepEqual(v.lines, ['a', 'b', 'c', 'end']);
  });

  it('ST-22005 AC-2: «Остановить» снимает всю группу, в том числе фонового потомка, игнорирующего SIGTERM, через 2 с', async () => {
    const h = home();
    const pidFile = join(h, 'pid');
    const { jobs, done } = realJobs();
    const script = `trap '' TERM; sleep 60 & echo $! > '${pidFile}'; sleep 60; wait`;
    const out = jobs.start({ key: 'k', label: 'Сон', argv: jobArgv('/bin/sh', script, []), cwd: h, env: env(h) }) as { id: number };
    let child = 0;
    for (let i = 0; i < 100 && !child; i++) {
      await new Promise((r) => setTimeout(r, 30));
      try { child = Number(readFileSync(pidFile, 'utf8').trim()); } catch { /* ещё нет */ }
    }
    assert.ok(child > 0);
    const t0 = Date.now();
    jobs.stop(out.id);
    const v = await done(out.id);
    assert.equal(v.title, 'Сон: остановлено');
    assert.ok(await waitDead(child, 4000), 'фоновый потомок жив');
    assert.ok(Date.now() - t0 >= 1500, 'SIGKILL раньше 2 с');
  });

  it('цель п.7.22: оболочка вышла, фоновый потомок остался - итог сразу, потомок снят', async () => {
    const h = home();
    const pidFile = join(h, 'pid');
    const { jobs, done } = realJobs();
    const t0 = Date.now();
    const out = jobs.start({ key: 'k', label: 'Хвост', argv: jobArgv('/bin/sh', `sleep 60 & echo $! > '${pidFile}'; echo готово`, []), cwd: h, env: env(h) }) as { id: number };
    const v = await done(out.id);
    assert.ok(Date.now() - t0 < 1500, 'итог ждал потомка');
    assert.equal(v.title, 'Хвост: код выхода 0');
    assert.deepEqual(v.lines, ['готово']);
    const child = Number(readFileSync(pidFile, 'utf8').trim());
    assert.ok(await waitDead(child, 4000), 'потомок жив');
  });

  it('цель п.7.27: оболочки нет - «не запущено: <причина>»', async () => {
    const h = home();
    const { jobs, done } = realJobs();
    const out = jobs.start({ key: 'k', label: 'Нет', argv: jobArgv(join(h, 'no-shell'), 'true', []), cwd: h, env: env(h) }) as { id: number };
    const v = await done(out.id);
    assert.match(v.title, /^Нет: не запущено: .*ENOENT/);
  });

  it('цель п.7.29: killAll снимает идущие группы', async () => {
    const h = home();
    const { jobs } = realJobs();
    const a = jobs.start({ key: 'a', label: 'a', argv: jobArgv('/bin/sh', `echo $$ > '${join(h, 'a')}'; sleep 60`, []), cwd: h, env: env(h) });
    const b = jobs.start({ key: 'b', label: 'b', argv: jobArgv('/bin/sh', `echo $$ > '${join(h, 'b')}'; sleep 60`, []), cwd: h, env: env(h) });
    assert.ok('id' in a && 'id' in b);
    const pids: number[] = [];
    for (const f of ['a', 'b']) {
      let p = 0;
      for (let i = 0; i < 100 && !p; i++) { await new Promise((r) => setTimeout(r, 30)); try { p = Number(readFileSync(join(h, f), 'utf8').trim()); } catch { /* ещё нет */ } }
      pids.push(p);
    }
    assert.equal(jobs.count(), 2);
    jobs.killAll();
    for (const p of pids) assert.ok(await waitDead(p, 3000));
  });
});

// Интерфейс: поддельный DOM на уровне того, что трогает модуль.
class Node0 {
  className = '';
  textContent = '';
  type = '';
  disabled = false;
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: Node0[] = [];
  scrolled: unknown[] = [];
  focused = 0;
  private listeners: Record<string, (() => void)[]> = {};
  constructor(readonly tag: string) {}
  classList = {
    add: (c: string) => { if (!this.has(c)) this.className = `${this.className} ${c}`.trim(); },
    remove: (c: string) => { this.className = this.className.split(' ').filter((x) => x && x !== c).join(' '); },
  };
  has(c: string): boolean { return this.className.split(' ').includes(c); }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  append(...n: Node0[]): void { this.children.push(...n); }
  replaceChildren(...n: Node0[]): void { this.children = n; }
  addEventListener(t: string, fn: () => void): void { (this.listeners[t] ??= []).push(fn); }
  click(): void { for (const fn of this.listeners.click ?? []) fn(); }
  scrollIntoView(o: unknown): void { this.scrolled.push(o); }
  focus(): void { this.focused++; }
  all(): Node0[] { return [this, ...this.children.flatMap((c) => c.all())]; }
  find(pred: (n: Node0) => boolean): Node0 | undefined { return this.all().find(pred); }
}
(globalThis as any).document = { createElement: (t: string) => new Node0(t) };

function uiRig(initial: JobView[]) {
  const calls: string[] = [];
  let push: (l: JobView[]) => void = () => {};
  const api = {
    actionJobs: async () => initial,
    stopAction: async (id: number) => { calls.push(`stop ${id}`); },
    closeAction: async (id: number) => { calls.push(`close ${id}`); },
    onActionJobs: (cb: (l: JobView[]) => void) => { push = cb; },
  };
  const host = new Node0('div');
  const ui = initJobNotices(host as unknown as HTMLElement, api);
  return { host, ui, calls, push: (l: JobView[]) => push(l) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const run1: JobView = { id: 1, label: 'Сон', state: 'running', title: 'Идёт: Сон', lines: [] };
const done2: JobView = { id: 2, label: 'Тест', state: 'done', title: 'Тест: код выхода 0', lines: ['a', 'b'] };

describe('уведомления фоновых команд в окне', () => {
  it('ST-22005 AC-1: «Идёт: <подпись>» с «Остановить», нажатие шлёт stopAction', async () => {
    const r = uiRig([run1]);
    await tick();
    const box = r.host.children[0];
    assert.equal(box.dataset.job, '1');
    assert.ok(box.find((n) => n.textContent === 'Идёт: Сон'));
    const stop = box.find((n) => n.tag === 'button');
    assert.equal(stop?.textContent, 'Остановить');
    stop?.click();
    await tick();
    assert.deepEqual(r.calls, ['stop 1']);
  });

  it('ST-22005 AC-7: окно после перезагрузки берёт реестр из главного процесса, итог - с «Закрыть» и строками', async () => {
    const r = uiRig([run1, done2]);
    await tick();
    assert.deepEqual(r.host.children.map((c) => c.dataset.job), ['1', '2']);
    const res = r.host.children[1];
    assert.ok(res.find((n) => n.textContent === 'Тест: код выхода 0'));
    assert.ok(res.find((n) => n.tag === 'pre' && n.textContent === 'a\nb'));
    const close = res.find((n) => n.tag === 'button');
    assert.equal(close?.textContent, 'Закрыть');
    close?.click();
    await tick();
    assert.deepEqual(r.calls, ['close 2']);
  });

  it('ST-22005 AC-7: рассылка раньше ответа на запрос - устаревший ответ не затирает её', async () => {
    const r = uiRig([run1]);
    r.push([done2]);
    await tick();
    assert.deepEqual(r.host.children.map((c) => c.dataset.job), ['2']);
  });

  it('цель п.7.23: reveal прокручивает и подсвечивает уведомление, фокус не трогает', async () => {
    const r = uiRig([run1, done2]);
    await tick();
    r.ui.reveal(1);
    const box = r.host.children[0];
    assert.deepEqual(box.scrolled, [{ block: 'nearest' }]);
    assert.ok(box.has('flash'));
    assert.ok(r.host.all().every((n) => n.focused === 0));
  });

  it('цель п.7.23: reveal до прихода списка срабатывает, когда уведомление появилось', async () => {
    const r = uiRig([]);
    r.ui.reveal(1);
    r.push([run1]);
    assert.deepEqual(r.host.children[0].scrolled, [{ block: 'nearest' }]);
  });
});

void nodeSpawnPort;
