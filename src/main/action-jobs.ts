import { spawn, type ChildProcess } from 'node:child_process';
import { NO_OUTPUT, OutputTail, resultTitle, type JobEnd } from './action-tail';

// Фоновые команды действий: своя группа процессов, «Идёт», «Остановить», итог (FR-22013, NFR-22003).
export const STOP_GRACE_MS = 2000;
// Данные, записанные оболочкой до выхода, ещё могут лежать в канале: итог ждёт их не дольше этого.
export const EXIT_SETTLE_MS = 50;
export const JOB_PREFIX = 'exec 2>&1\n';

export interface JobView { id: number; label: string; state: 'running' | 'done'; title: string; lines: string[] }

export interface SpawnPort {
  spawn(cmd: string, args: string[], opts: { cwd: string; env: Record<string, string>; detached: true; stdio: ['ignore', 'pipe', 'pipe'] }): ChildProcess;
  kill(pid: number, signal: NodeJS.Signals): void;
}

export interface JobsDeps {
  spawn: SpawnPort;
  emit(list: JobView[]): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(t: unknown): void;
}

export type JobRequest = { key: string; label: string; argv: string[]; cwd: string; env: Record<string, string> };

/** argv фоновой команды: stdout и stderr - один поток в порядке записи оболочкой (ADR-8). */
export function jobArgv(shell: string, script: string, args: readonly string[]): string[] {
  return [shell, '-lc', JOB_PREFIX + script, 'cyborg-action', ...args];
}

function withPrefix(argv: string[]): string[] {
  if (argv[1] !== '-lc' || typeof argv[2] !== 'string' || argv[2].startsWith(JOB_PREFIX)) return argv;
  return [argv[0], argv[1], JOB_PREFIX + argv[2], ...argv.slice(3)];
}

export const nodeSpawnPort: SpawnPort = {
  spawn: (cmd, args, opts) => spawn(cmd, args, opts),
  kill: (pid, signal) => process.kill(pid, signal),
};

export function systemJobsDeps(emit: (list: JobView[]) => void): JobsDeps {
  return { spawn: nodeSpawnPort, emit, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t as NodeJS.Timeout) };
}

export const JOBS_CHANNEL = 'actions:jobs-changed';

/** Реестр фоновых команд главного процесса: перемены уходят только в окно, каналом JOBS_CHANNEL, а не в сессию (ST-22005 AC-9). */
export function windowJobs(sendToWindow: (channel: string, payload: unknown) => void, port: SpawnPort = nodeSpawnPort): ActionJobs {
  return new ActionJobs({ ...systemJobsDeps((list) => sendToWindow(JOBS_CHANNEL, list)), spawn: port });
}

interface Job {
  id: number;
  key: string;
  label: string;
  pid?: number;
  tail: OutputTail;
  state: 'running' | 'done';
  title: string;
  lines: string[];
  stopped: boolean;
  exit?: { code: number | null; signal: string | null };
  settle?: unknown;
  kill?: unknown;
}

export class ActionJobs {
  private readonly jobs: Job[] = [];
  private seq = 0;
  private quitting = false;

  constructor(private readonly deps: JobsDeps) {}

  start(req: JobRequest): { id: number } | { busy: number } {
    const busy = this.jobs.find((j) => j.state === 'running' && j.key === req.key);
    if (busy) return { busy: busy.id };
    const job: Job = { id: ++this.seq, key: req.key, label: req.label, tail: new OutputTail(), state: 'running', title: `Идёт: ${req.label}`, lines: [], stopped: false };
    this.jobs.push(job);
    const argv = withPrefix(req.argv);
    let child: ChildProcess;
    try {
      child = this.deps.spawn.spawn(argv[0], argv.slice(1), { cwd: req.cwd, env: req.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      this.end(job, { code: null, signal: null, stopped: false, spawnError: (error as Error).message });
      return { id: job.id };
    }
    job.pid = child.pid;
    const onData = (chunk: Buffer): void => {
      if (job.state === 'running') job.tail.push(chunk);
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (error) => {
      if (job.pid === undefined) this.end(job, { code: null, signal: null, stopped: false, spawnError: error.message });
    });
    child.on('exit', (code, signal) => {
      job.exit = { code, signal };
      // Оставшиеся в группе снимаются как «Остановить», итог от этого не меняется (цель п.7.22).
      if (!this.quitting && job.kill === undefined) this.terminate(job);
      job.settle = this.deps.setTimer(() => this.finishExit(job), EXIT_SETTLE_MS);
    });
    child.on('close', () => this.finishExit(job));
    this.emit();
    return { id: job.id };
  }

  stop(id: number): void {
    const job = this.jobs.find((j) => j.id === id);
    if (!job || job.state !== 'running' || job.stopped) return;
    job.stopped = true;
    if (job.kill === undefined) this.terminate(job);
  }

  close(id: number): void {
    const i = this.jobs.findIndex((j) => j.id === id);
    if (i < 0 || this.jobs[i].state !== 'done') return;
    this.jobs.splice(i, 1);
    this.emit();
  }

  list(): JobView[] {
    return this.jobs.map((j) => ({ id: j.id, label: j.label, state: j.state, title: j.title, lines: j.lines.slice() }));
  }

  count(): number {
    return this.jobs.filter((j) => j.state === 'running').length;
  }

  killAll(): void {
    this.quitting = true;
    for (const job of this.jobs) {
      if (job.settle !== undefined) this.deps.clearTimer(job.settle);
      if (job.kill !== undefined) this.deps.clearTimer(job.kill);
      if (job.pid !== undefined && (job.state === 'running' || job.kill !== undefined)) this.signal(job.pid, 'SIGKILL');
      job.settle = job.kill = undefined;
    }
  }

  private terminate(job: Job): void {
    if (job.pid === undefined) return;
    const pid = job.pid;
    this.signal(pid, 'SIGTERM');
    job.kill = this.deps.setTimer(() => {
      job.kill = undefined;
      this.signal(pid, 'SIGKILL');
    }, STOP_GRACE_MS);
  }

  private signal(pid: number, signal: NodeJS.Signals): void {
    try {
      this.deps.spawn.kill(-pid, signal);
    } catch {
      // Группы уже нет (ESRCH): снимать нечего.
    }
  }

  private finishExit(job: Job): void {
    if (job.state !== 'running' || !job.exit) return;
    if (job.settle !== undefined) this.deps.clearTimer(job.settle);
    job.settle = undefined;
    this.end(job, { ...job.exit, stopped: job.stopped });
  }

  private end(job: Job, end: JobEnd): void {
    if (job.state !== 'running') return;
    job.state = 'done';
    job.title = resultTitle(job.label, end);
    const lines = job.tail.finish();
    job.lines = lines.length ? lines : [NO_OUTPUT];
    this.emit();
  }

  private emit(): void {
    // Снятые выходом из Cyborg итогов не дают (цель п.7.28).
    if (!this.quitting) this.deps.emit(this.list());
  }
}
