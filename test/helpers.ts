import fs from 'node:fs';
import path from 'node:path';
import type { EnvPort, Overlay } from '../src/main/child-env';
import type { CliResult } from '../src/main/trackers';

/** Только для тестов настоящих процессов и файлов; паузу внутри кода двигают t.mock.timers. */
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Ждёт условия, а не срока: пауза «с запасом» под нагрузкой мала. */
export async function until(check: () => boolean, ms = 10_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await sleep(20);
  }
  return check();
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export const groupAlive = (pid: number): boolean => alive(-pid);

/** Файл с каталогами по пути. */
export function write(dir: string, rel: string, text: string): void {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

export const ok = (stdout: string, stderr = ''): CliResult => ({ code: 0, stdout, stderr, missing: false });
export const fail = (code: number, stderr: string): CliResult => ({ code, stdout: '', stderr, missing: false });

export const overlay = (set: Record<string, string> = {}, unset: string[] = []): Overlay => ({ set: new Map(Object.entries(set)), unset: new Set(unset) });
export const envPort = (o: Overlay, ready: Promise<void> = Promise.resolve()): EnvPort => ({ overlay: () => o, ready: () => ready, stamp: (remote) => ({ digests: new Map(), remote }), stale: () => [] });
