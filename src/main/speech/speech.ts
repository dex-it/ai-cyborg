import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SpeechView } from '../../shared/telegram.ts';
import { isAlive } from '../pid.ts';
import { ENGINE, MODEL, SILENCE, type Asset } from './catalog.ts';

const STALL_MS = 60_000;
const STALE_LOAD_MS = 24 * 3600_000;
/** Модель берёт из подсказки не больше 32 слов: имена проектов не должны вытеснить остальные. */
const NAMES_MAX = 12;
/** Рабочие слова, которые модель без подсказки пишет на слух. */
const WORDS = 'Киборг, пул-реквест, пул-реквесту, закоммить, коммитить, коммить, коммит, коммите, запушь, сливай, ревью, дебаг, деплой, запушь ветку, посмотри лог, замечания, тесты';

export interface Download {
  status: number;
  body: AsyncIterable<Uint8Array> | null;
}

/** Всё, что нужно окну распознавания: запись Telegram (Opus), файлы на диске и подсказка. */
export interface VoiceJob {
  audio: Uint8Array;
  engine: string;
  model: string;
  silence: string;
  names: string;
  words: string;
}

export interface SpeechDeps {
  /** Каталог распознавания, общий для окон Cyborg. */
  root: string;
  fetch(url: string, signal: AbortSignal): Promise<Download>;
  listen(job: VoiceJob, signal: AbortSignal): Promise<string>;
  /** Имена, которые человек произносит: проекты воркспейса. */
  names(): string[];
  onChange(): void;
  /** Подстановка для тестов. */
  assets?: Record<'engine' | 'model' | 'silence', Asset>;
}

const problemOf = (error: unknown): string => ((error as NodeJS.ErrnoException).code === 'ENOSPC' ? 'на диске не хватило места' : (error as Error).message);

/** Распознавание речи на этом компьютере: TinyASR ставится по кнопке человека. */
export class Speech {
  private job: { abort: AbortController; done: number; percent: number; work: string } | null = null;
  private failure = '';
  private line: Promise<unknown> = Promise.resolve();
  private readonly assets: Record<'engine' | 'model' | 'silence', Asset>;

  constructor(private readonly deps: SpeechDeps) {
    this.assets = deps.assets ?? { engine: ENGINE, model: MODEL, silence: SILENCE };
  }

  private at(asset: Asset): string {
    return path.join(this.deps.root, asset.name);
  }

  private missing(): Asset[] {
    return Object.values(this.assets).filter((asset) => fs.statSync(this.at(asset), { throwIfNoEntry: false })?.size !== asset.size);
  }

  view(): SpeechView {
    if (this.job) return { state: 'loading', percent: this.job.percent, bytes: 0 };
    const missing = this.missing();
    return { state: missing.length ? 'absent' : 'ready', bytes: missing.reduce((sum, asset) => sum + asset.size, 0), ...(this.failure ? { problem: this.failure } : {}) };
  }

  /** Почему голосовое не распознать; null - можно. */
  problem(): string | null {
    const { state } = this.view();
    if (state === 'ready') return null;
    return state === 'loading' ? 'распознавание голоса ещё скачивается' : 'распознавание голоса не установлено: в Cyborg Воркспейс → Telegram…, «Голосовые сообщения»';
  }

  async install(): Promise<void> {
    if (this.job) return;
    const missing = this.missing();
    if (!missing.length) return;
    if (this.sweep()) {
      this.failure = 'распознавание уже скачивает другое окно Cyborg';
      return this.deps.onChange();
    }
    const job = (this.job = { abort: new AbortController(), done: 0, percent: 0, work: '' });
    this.failure = '';
    this.deps.onChange();
    const total = missing.reduce((sum, asset) => sum + asset.size, 0);
    try {
      fs.mkdirSync(this.deps.root, { recursive: true, mode: 0o700 });
      const work = (job.work = fs.mkdtempSync(path.join(this.deps.root, `load-${process.pid}-`)));
      for (const asset of missing) {
        const file = path.join(work, asset.name);
        await this.load(asset, file, job.abort.signal, (bytes) => {
          job.done += bytes;
          const percent = Math.floor((job.done / total) * 100);
          if (percent === job.percent) return;
          job.percent = percent;
          this.deps.onChange();
        });
        fs.renameSync(file, this.at(asset));
      }
    } catch (error) {
      if (!job.abort.signal.aborted) this.failure = `не установлено: ${problemOf(error)}`;
    } finally {
      this.discard(job.work);
      this.job = null;
      this.deps.onChange();
    }
  }

  private discard(work: string): void {
    if (work) fs.rmSync(work, { recursive: true, force: true });
  }

  /** Убирает недокачанное закрытыми окнами; true - прямо сейчас качает другое окно. */
  sweep(): boolean {
    if (!fs.existsSync(this.deps.root)) return false;
    let busy = false;
    for (const name of fs.readdirSync(this.deps.root).filter((n) => n.startsWith('load-'))) {
      const dir = path.join(this.deps.root, name);
      const pid = Number(name.split('-')[1]);
      if (pid === process.pid) continue;
      const fresh = Date.now() - (fs.statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? 0) < STALE_LOAD_MS;
      if (fresh && isAlive(pid)) busy = true;
      else this.discard(dir);
    }
    return busy;
  }

  private async load(asset: Asset, file: string, signal: AbortSignal, onBytes: (bytes: number) => void): Promise<void> {
    const stall = new AbortController();
    let timer = setTimeout(() => stall.abort(), STALL_MS);
    const hash = createHash('sha256');
    const out = await fs.promises.open(file, 'w', 0o600);
    try {
      const { status, body } = await this.deps.fetch(asset.url, AbortSignal.any([signal, stall.signal]));
      if (status !== 200 || !body) throw new Error(`сервер ответил ${status}`);
      let size = 0;
      for await (const chunk of body) {
        signal.throwIfAborted();
        clearTimeout(timer);
        timer = setTimeout(() => stall.abort(), STALL_MS);
        size += chunk.length;
        if (size > asset.size) break;
        hash.update(chunk);
        await out.writeFile(chunk);
        onBytes(chunk.length);
      }
      if (size !== asset.size || hash.digest('hex') !== asset.sha256) throw new Error('скачанное не совпало с ожидаемым');
    } catch (error) {
      throw stall.signal.aborted ? new Error('сервер перестал отвечать') : error;
    } finally {
      clearTimeout(timer);
      await out.close();
    }
  }

  cancel(): void {
    this.job?.abort.abort();
  }

  /** Cyborg закрывается: недокачанное не остаётся на диске. */
  close(): void {
    this.cancel();
    this.discard(this.job?.work ?? '');
  }

  remove(): void {
    this.cancel();
    this.failure = '';
    for (const asset of Object.values(this.assets)) fs.rmSync(this.at(asset), { force: true });
    this.deps.onChange();
  }

  /** Текст записи. Записи распознаются по одной; отмена отвечает сразу, не дожидаясь очереди. */
  hear(audio: Uint8Array, signal: AbortSignal): Promise<string> {
    const turn = this.line.then(() => this.recognize(audio, signal));
    this.line = turn.catch(() => undefined);
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('отменено')), { once: true });
      turn.then(resolve, reject);
    });
  }

  private async recognize(audio: Uint8Array, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const problem = this.problem();
    if (problem) throw new Error(problem);
    const { engine, model, silence } = this.assets;
    const names = ['Cyborg', ...this.deps.names().map((name) => name.replace(/[\s,]+/g, ' ').trim())].filter(Boolean);
    const text = await this.deps.listen(
      { audio, engine: this.at(engine), model: this.at(model), silence: this.at(silence), names: [...new Set(names)].slice(0, NAMES_MAX).join(', '), words: WORDS },
      signal,
    );
    if (!text) throw new Error('речи в записи не слышно');
    return text;
  }
}
