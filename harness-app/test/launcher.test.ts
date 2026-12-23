import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';

const script = join(import.meta.dirname, '..', 'cyborg');

const temp = (t: TestContext, name: string): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `cyborg-${name}-`)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const executable = (file: string, body: string): void => writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });

/** Подставные git, node и npm: скрипт доходит до проверки версии, не трогая настоящие. */
function stubBin(t: TestContext, nodeVersion: string, npm = 'echo "вызван подставной npm" >&2; exit 99'): string {
  const dir = temp(t, 'bin');
  executable(join(dir, 'git'), 'exit 0');
  executable(join(dir, 'npm'), npm);
  executable(join(dir, 'node'), `case "$1" in -v) echo v${nodeVersion};; -p) echo ${String(nodeVersion.split('.')[0])};; esac`);
  return dir;
}

const run = (bin: string, file: string, args: string[] = [], cwd?: string) =>
  spawnSync('sh', [file, ...args], { cwd, encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin` } });

describe('скрипт запуска cyborg приложения на ядре (FR-5001)', () => {
  it('исполняемый и разбирается как POSIX sh', () => {
    assert.ok(statSync(script).mode & 0o100, 'нет бита исполнения');
    const check = spawnSync('sh', ['-n', script], { encoding: 'utf8' });
    assert.equal(check.status, 0, check.stderr);
  });

  it('Node старше 24 - сообщение с найденной версией и код 1 до установки и сборки', (t) => {
    const out = run(stubBin(t, '22.1.0'), script);
    assert.equal(out.status, 1);
    assert.match(out.stderr, /нужен Node\.js 24 или новее, найден v22\.1\.0/);
    assert.doesNotMatch(out.stderr, /вызван подставной npm/);
  });

  it('по ссылке из другого каталога: сборка в каталоге приложения, Electron получает dist, аргументы и каталог вызова', (t) => {
    const app = temp(t, 'app');
    const caller = temp(t, 'caller');
    const links = temp(t, 'links');
    const calls = join(links, 'npm.log');
    const bin = stubBin(t, '24.20.0', `echo "$* $(pwd -P)" >> '${calls}'`);
    copyFileSync(script, join(app, 'cyborg'));
    chmodSync(join(app, 'cyborg'), 0o755);
    symlinkSync(join(app, 'cyborg'), join(links, 'cyborg'));
    writeFileSync(join(app, 'package-lock.json'), '{}');
    mkdirSync(join(app, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(app, 'node_modules', '.package-lock.json'), '{}');
    executable(join(app, 'node_modules', '.bin', 'electron'), 'echo "cwd=$(pwd -P) caller=$CYBORG_CWD args=$*"');

    const out = run(bin, join(links, 'cyborg'), ['--workspace=rel.cyws'], caller);
    assert.equal(out.status, 0, out.stderr);
    const [line] = out.stdout.trim().split('\n').slice(-1);
    assert.ok(line?.startsWith(`cwd=${app} caller=${caller} args=`), out.stdout);
    assert.match(line ?? '', /args=(--no-sandbox )?dist --workspace=rel\.cyws$|args=dist (--no-sandbox )?--workspace=rel\.cyws$/);
    assert.equal(spawnSync('cat', [calls], { encoding: 'utf8' }).stdout, `run build --silent ${app}\n`);
  });
});
