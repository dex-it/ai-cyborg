import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { ActionJobs, jobArgv, systemJobsDeps } from '../src/main/action-jobs';
import { EventEmitter } from 'node:events';
import { bindJobsTeardown, confirmEnd, endSessionsQuestion, type QuitQuestion } from '../src/main/quit-confirm';

const root = process.cwd();
const mainSource = (): string => readFileSync(join(root, 'src/main/main.ts'), 'utf8');

const groupAlive = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(check: () => boolean, ms = 3000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return check();
}

describe('выход из Cyborg и фоновые команды', () => {
  it('ST-22005 AC-8: окно подтверждения называет число 2 фоновых команд и спрашивает без работающих сессий', () => {
    const q = endSessionsQuestion({ sessions: 0, jobs: 2 }, 'Закрыть', 'При закрытии окна они будут завершены.');
    assert.ok(q, 'без сессий, но с фоновыми командами окно спрашивает');
    assert.match(q.message, /Фоновых команд: 2/);
    assert.doesNotMatch(q.message, /сессий/);
    assert.deepEqual(q.buttons, ['Закрыть', 'Отмена']);
    assert.equal(q.cancelId, 1);
    assert.equal(q.defaultId, 1);
    const both = endSessionsQuestion({ sessions: 1, jobs: 2 }, 'Открыть', 'x');
    assert.match(both!.message, /Работающих сессий Claude Code: 1/);
    assert.match(both!.message, /Фоновых команд: 2/);
    assert.equal(endSessionsQuestion({ sessions: 0, jobs: 0 }, 'Закрыть', 'x'), null);
  });

  it('ST-22005 AC-8: confirmEnd спрашивает о несохранённой правке, затем о сессиях и фоновых командах; «Отмена» на любом шаге - не завершать', () => {
    const asked: QuitQuestion[] = [];
    const deps = (unsaved: number, answers: number[]) => ({ unsavedEdits: () => unsaved, sessions: () => 1, jobs: () => 2, ask: (q: QuitQuestion) => (asked.push(q), answers.shift() ?? 1) });
    assert.equal(confirmEnd(deps(3, [0, 0])), true);
    assert.deepEqual(asked.map((q) => q.message), ['Файлов с несохранённой правкой: 3', 'Работающих сессий Claude Code: 1\nФоновых команд: 2']);
    assert.deepEqual(asked[1].buttons, ['Закрыть', 'Отмена']);
    asked.length = 0;
    assert.equal(confirmEnd(deps(3, [1])), false);
    assert.equal(asked.length, 1);
    asked.length = 0;
    assert.equal(confirmEnd(deps(0, [1]), 'Открыть', 'При смене воркспейса они будут завершены.'), false);
    assert.deepEqual(asked.map((q) => [q.buttons[0], q.detail]), [['Открыть', 'При смене воркспейса они будут завершены.']]);
    assert.equal(confirmEnd({ unsavedEdits: () => 0, sessions: () => 0, jobs: () => 0, ask: () => assert.fail('спрашивать не о чем') }), true);
  });

  it('ST-22005 AC-8: выход снимает группы двух идущих фоновых команд вместе с их потомками', { skip: process.platform === 'win32' }, async () => {
    const jobs = new ActionJobs(systemJobsDeps(() => undefined));
    const argv = jobArgv('/bin/sh', 'sleep 30 & sleep 30; wait', []);
    const a = jobs.start({ key: 'a', label: 'Первая', argv, cwd: '/', env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } });
    const b = jobs.start({ key: 'b', label: 'Вторая', argv, cwd: '/', env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } });
    assert.ok('id' in a && 'id' in b);
    assert.equal(jobs.count(), 2);
    const pids = (jobs as unknown as { jobs: { pid?: number }[] }).jobs.map((j) => j.pid!);
    assert.ok(await until(() => pids.every(groupAlive)), 'обе группы запущены');
    jobs.killAll();
    assert.ok(await until(() => pids.every((pid) => !groupAlive(pid))), 'группы сняты');
  });

  it('цель п.7.29: will-quit (туда Electron ведёт SIGINT и SIGTERM) и exit процесса снимают фоновые команды', () => {
    for (const event of ['will-quit', 'exit']) {
      const app = new EventEmitter();
      const proc = new EventEmitter();
      let kills = 0;
      bindJobsTeardown((l) => app.on('will-quit', l), (l) => proc.on('exit', l), { killAll: () => void kills++ });
      (event === 'exit' ? proc : app).emit(event);
      assert.equal(kills, 1, event);
    }
  });

  it('цель п.7.29: главный процесс подключает подтверждение и снятие фоновых команд к выходу, закрытию окна и смене воркспейса', () => {
    const src = mainSource();
    assert.match(src, /bindJobsTeardown\(\s*\(listener\) => app\.on\('will-quit', listener\),\s*\(listener\) => process\.on\('exit', listener\),\s*jobs,\s*\);/);
    assert.match(src, /jobs: \(\) => jobs\.count\(\)/);
    assert.match(src, /function quitWithConfirm\(\): void \{\s*if \(confirmEndSessions\(\)\) app\.quit\(\);/);
    // Смена воркспейса завершает сессии и снимает фоновые команды тем же вопросом.
    assert.match(src, /endSessions: \(\) => \{\s*sessions\.killAll\(\);\s*jobs\.killAll\(\);/);
  });

  it('цель п.7.5: выход закрывает открытые окна согласия как «Отмена»', () => {
    const src = mainSource();
    assert.match(src, /app\.on\('before-quit', \(\) => \{\s*for \(const c of consents\) c\.abort\(\);/);
    assert.match(src, /return controller\.signal\.aborted \? 0 : response;/);
    assert.match(src, /\(await askConsent\(consentDialog\(info\)\)\) === 1;/);
  });
});
