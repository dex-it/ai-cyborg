import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

const driver = pathToFileURL(join(import.meta.dirname, '..', 'scripts', 'lib', 'app-run.mjs')).href;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('scripts/lib/app-run.mjs: запуск Electron', () => {
  it('запуск, не дошедший до порта DevTools, не оставляет процесс Electron', async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'cyborg-driver-test-')));
    const pidFile = join(base, 'pid');
    let pid = 0;
    try {
      // Подставной electron: записывает свой pid и молчит (DevTools не слушает), как зависший запуск.
      const electron = join(base, 'electron');
      writeFileSync(electron, '#!/bin/sh\necho $$ > "$PIDFILE"\nexec sleep 60\n');
      chmodSync(electron, 0o755);
      const script = `import { runApp } from ${JSON.stringify(driver)};
        try { await runApp({ executable: process.env.ELECTRON, portTimeout: 1000, scenario: async () => {} }); console.log('запуск удался'); }
        catch (e) { console.log('ошибка: ' + e.message.split('\\n')[0]); }`;
      const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 15_000, env: { ...process.env, ELECTRON: electron, PIDFILE: pidFile } });
      // Живой процесс Electron держит каналы stdout/stderr, и скрипт, получивший ошибку запуска, не завершается сам.
      assert.equal(run.error, undefined, `скрипт после ошибки запуска не завершился за 15 с: ${run.error?.message}`);
      assert.match(run.stdout, /ошибка: не дождались: порт DevTools/, run.stdout + run.stderr);
      assert.ok(existsSync(pidFile), 'подставной electron не запускался');
      pid = Number(readFileSync(pidFile, 'utf8').trim());
      for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(alive(pid), false, `процесс ${pid} пережил неудавшийся запуск`);
    } finally {
      if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
      rmSync(base, { recursive: true, force: true });
    }
  });
});
