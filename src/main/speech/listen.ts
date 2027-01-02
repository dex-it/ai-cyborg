import { BrowserWindow, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { VoiceResult } from '../../renderer/voice';
import type { VoiceJob } from './speech';

const LISTEN_MS = 5 * 60_000;
const PAGE = 'https://voice.invalid/';
const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'";
const open = new Set<BrowserWindow>();

/** Запись пришла из сети, движок - чужой код: оба работают в окне в песочнице, без сети и каналов Cyborg. Вызывать по одному. */
export async function listenVoice({ audio, names, words, ...files }: VoiceJob, signal: AbortSignal): Promise<string> {
  const isolated = session.fromPartition('voice');
  const script = path.join(__dirname, 'renderer', 'voice.js');
  isolated.protocol.handle('https', async ({ url }) => {
    const name = url.startsWith(PAGE) ? url.slice(PAGE.length) : null;
    if (name === '') return new Response('<!doctype html><meta charset="utf-8"><script src="voice.js"></script>', { headers: { 'content-type': 'text/html', 'content-security-policy': CSP } });
    if (name === 'voice.js') return new Response(await fs.promises.readFile(script), { headers: { 'content-type': 'text/javascript' } });
    if (name === 'audio') return new Response(Buffer.from(audio));
    const file = name === 'engine' || name === 'model' || name === 'silence' ? files[name] : null;
    return file ? new Response(await fs.promises.readFile(file)) : new Response(null, { status: 404 });
  });
  const win = new BrowserWindow({ show: false, webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  open.add(win);
  const stop = (): void => win.destroy();
  signal.addEventListener('abort', stop, { once: true });
  let timer: NodeJS.Timeout | undefined;
  try {
    const broken = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('распознавание не закончилось вовремя')), LISTEN_MS);
      win.once('closed', () => reject(new Error('распознавание прервано')));
      win.webContents.once('render-process-gone', () => reject(new Error('распознавание прервалось')));
    });
    const heard = win.loadURL(PAGE).then(() => win.webContents.executeJavaScript(`cyborgVoice.hear(${JSON.stringify({ names, words })})`) as Promise<VoiceResult>);
    const result = await Promise.race([heard, broken]);
    if ('problem' in result) throw new Error(result.problem);
    return result.text;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    open.delete(win);
    if (!win.isDestroyed()) win.destroy();
    isolated.protocol.unhandle('https');
  }
}

/** Скрытое окно не должно удерживать Cyborg от выхода. */
export function closeListeners(): void {
  for (const win of open) win.destroy();
}
