// Запуск приложения для проверок: временные userData и домашний каталог, окно по DevTools Protocol (без зависимостей),
// записи журнала ядра - из stderr, куда приложение их пишет (`[plugins] {…}`).

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor(what, check, ms = 30_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`не дождались: ${what}`);
    await sleep(150);
  }
}

/** Записи журнала, с которыми плагин не работает или работает не так, как заявлен. */
export const BAD_KINDS = new Set(['invalid', 'rejected', 'failed', 'not-found', 'skipped', 'switched-off', 'host-down', 'host-abandoned', 'integrity-failed', 'delivery-failed']);

export function journalOf(stderr) {
  return stderr.split('\n').flatMap((line) => {
    if (!line.startsWith('[plugins] {')) return [];
    return [JSON.parse(line.slice('[plugins] '.length))];
  });
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error(`нет соединения с ${url}`)), { once: true });
  });
  let seq = 0;
  const waiting = new Map();
  const events = [];
  socket.addEventListener('message', (message) => {
    const data = JSON.parse(String(message.data));
    if (data.id === undefined) events.push(data);
    else waiting.get(data.id)?.(data);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => reject(new Error(`${method}: нет ответа`)), 20_000);
      waiting.set(id, (data) => {
        clearTimeout(timer);
        waiting.delete(id);
        if (data.error) reject(new Error(`${method}: ${data.error.message}`));
        else resolve(data.result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(`${expression}: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    return result.result.value;
  };
  return { send, evaluate, events, close: () => socket.close() };
}

/**
 * Запускает `executable ...args`, ждёт окно и отдаёт его `scenario`. После сценария приложение получает SIGTERM и обязано выйти само.
 * `prepare(userData, home)` кладёт файлы в userData и домашний каталог до запуска.
 */
export async function runApp({ executable, args = [], flags = [], env = {}, prepare, scenario, portTimeout = 60_000 }) {
  const root = mkdtempSync(join(tmpdir(), 'cyborg-harness-run-'));
  const userData = join(root, 'data');
  const home = join(root, 'home');
  mkdirSync(userData);
  mkdirSync(home);
  // Без воркспейса плагины не запускаются, а первый запуск ждёт человека в окне создания (FR-1030): проверкам нужен готовый.
  writeFileSync(join(home, 'workspace.cyws'), '{}\n');
  prepare?.(userData, home);
  const child = spawn(executable, [...args, `--user-data-dir=${userData}`, '--remote-debugging-port=0', ...flags], { env: { ...process.env, HOME: home, ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (data) => (stderr += data));
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let page;
  try {
    const port = await waitFor('порт DevTools', () => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(stderr)?.[1], portTimeout);
    const targets = async () => (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const target = await waitFor('окно приложения', async () => (await targets()).find((t) => t.type === 'page' && t.url.endsWith('/renderer/index.html')));
    page = await connect(target.webSocketDebuggerUrl);
    await page.send('Runtime.enable');
    await scenario({ page, targets, connect, userData, stderr: () => stderr });
    child.kill('SIGTERM');
    const result = await Promise.race([exited, sleep(10_000)]);
    if (!result) throw new Error('приложение не вышло по SIGTERM за 10 с');
  } catch (error) {
    console.error(`--- stderr приложения ---\n${stderr.slice(-8000)}\n---`);
    throw error;
  } finally {
    page?.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await Promise.race([exited, sleep(3000)]);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  return stderr;
}
