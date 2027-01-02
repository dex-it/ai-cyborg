import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { fakeEngine } from '../scripts/lib/fake-engine.mjs';
import { ENGINE, MODEL, SILENCE, type Asset } from '../src/main/speech/catalog';
import { Speech, type SpeechDeps, type VoiceJob } from '../src/main/speech/speech';
import { oggCrc, opusSeconds } from '../src/renderer/opus';
import { recognize } from '../src/renderer/voice-engine';
import { speechText } from '../src/shared/telegram';
import { until } from './helpers';

const URL = 'https://example.test/';
const assetOf = (name: string, data: Buffer): Asset => ({ name, url: URL + name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') });

interface Rig {
  speech: Speech;
  root: string;
  files: Map<string, Buffer>;
  urls: string[];
  changes: string[];
  jobs: VoiceJob[];
}

function rig(t: TestContext, extra: Partial<SpeechDeps> = {}): Rig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-speech-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = new Map([
    ['engine.wasm', Buffer.alloc(700, 3)],
    ['model.bin', Buffer.alloc(5000, 1)],
    ['silence.bin', Buffer.alloc(300, 2)],
  ]);
  const asset = (name: string): Asset => assetOf(name, files.get(name) as Buffer);
  const urls: string[] = [];
  const changes: string[] = [];
  const jobs: VoiceJob[] = [];
  const root = path.join(dir, 'speech');
  const speech: Speech = new Speech({
    root,
    fetch: async (url) => {
      urls.push(url);
      const data = files.get(url.slice(URL.length));
      return { status: data ? 200 : 404, body: data ? (async function* () { for (let i = 0; i < data.length; i += 1000) yield data.subarray(i, i + 1000); })() : null };
    },
    listen: async (job) => (jobs.push(job), 'Запусти тесты.'),
    names: () => ['Склад', 'Склад', 'Cyborg', ' Мой,  проект '],
    onChange: () => void changes.push(speechText(speech.view())),
    assets: { engine: asset('engine.wasm'), model: asset('model.bin'), silence: asset('silence.bin') },
    ...extra,
  });
  return { speech, root, files, urls, changes, jobs };
}
const live = (): AbortSignal => new AbortController().signal;
const voice = new Uint8Array([1]);

describe('установка распознавания (FR-25005)', () => {
  it('скачивает движок и модели, показывает ход; повторная ничего не качает', async (t) => {
    const r = rig(t);
    assert.equal(r.speech.view().state, 'absent');
    assert.match(r.speech.problem() ?? '', /не установлено/);
    await r.speech.install();
    assert.deepEqual(r.speech.view(), { state: 'ready', bytes: 0 });
    assert.equal(r.speech.problem(), null);
    assert.match(r.changes.join('\n'), /Скачивается: 0%[\s\S]*Скачивается: 100%[\s\S]*установлено/);
    assert.deepEqual(fs.readdirSync(r.root).sort(), ['engine.wasm', 'model.bin', 'silence.bin']);
    await r.speech.install();
    assert.equal(r.urls.length, 3);
    r.speech.remove();
    assert.equal(r.speech.view().state, 'absent');
    assert.deepEqual(fs.readdirSync(r.root), []);
  });

  it('подменённое, обрезанное и отсутствующее содержимое не ставится (NFR-25002)', async (t) => {
    for (const [name, data, reason] of [
      ['model.bin', Buffer.alloc(5000, 9), /не совпало с ожидаемым/],
      ['model.bin', Buffer.alloc(4000, 1), /не совпало с ожидаемым/],
      ['model.bin', Buffer.alloc(9000, 1), /не совпало с ожидаемым/],
      ['silence.bin', null, /сервер ответил 404/],
    ] as const) {
      const r = rig(t);
      if (data) r.files.set(name, data);
      else r.files.delete(name);
      await r.speech.install();
      assert.equal(r.speech.view().state, 'absent');
      assert.match(r.speech.view().problem ?? '', reason);
      assert.ok(!fs.existsSync(path.join(r.root, name)));
      assert.ok(!fs.readdirSync(r.root).some((n) => n.startsWith('load-')));
    }
  });

  it('отмена убирает недокачанное, готовое оставляет', async (t) => {
    const cancelling: Rig = rig(t, {
      onChange: () => undefined,
      fetch: async (url) => ({
        status: 200,
        body: (async function* () {
          const data = cancelling.files.get(url.slice(URL.length)) as Buffer;
          if (url.endsWith('model.bin')) cancelling.speech.cancel();
          yield data;
        })(),
      }),
    });
    await cancelling.speech.install();
    const view = cancelling.speech.view();
    assert.deepEqual([view.state, view.problem, view.bytes], ['absent', undefined, 5300]);
    assert.deepEqual(fs.readdirSync(cancelling.root), ['engine.wasm']);
  });

  it('недокачанное убирается при выходе и после сбоя; чужую загрузку не трогает и второй не начинает', async (t) => {
    const r: Rig = rig(t, {
      fetch: async (url, signal) => ({
        status: 200,
        body: (async function* () {
          yield (r.files.get(url.slice(URL.length)) as Buffer).subarray(0, 10);
          await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('обрыв')), { once: true }));
        })(),
      }),
    });
    const loads = (): string[] => fs.readdirSync(r.root).filter((n) => n.startsWith('load-'));
    const install = r.speech.install();
    await until(() => loads().length === 1);
    r.speech.close();
    assert.deepEqual(loads(), []);
    await install;
    const dead = spawnSync('true').pid;
    for (const pid of [dead, 1]) fs.mkdirSync(path.join(r.root, `load-${pid}-x`));
    await r.speech.install();
    assert.deepEqual(loads(), ['load-1-x']);
    assert.match(r.speech.view().problem ?? '', /другое окно Cyborg/);
  });

  it('закреплённые загрузки: только https, неизменная версия, размер и SHA-256', () => {
    for (const asset of [ENGINE, MODEL, SILENCE]) {
      assert.match(asset.url, /^https:\/\/(raw\.githubusercontent\.com\/dkaraush\/tinyasr|huggingface\.co\/TelegramMessenger\/TinyASR\/resolve)\/[0-9a-f]{40}\//);
      assert.match(asset.sha256, /^[0-9a-f]{64}$/);
      assert.ok(asset.size > 0);
    }
  });
});

describe('распознавание (FR-25001, NFR-25001)', () => {
  const ready = async (t: TestContext, extra?: Partial<SpeechDeps>): Promise<Rig> => {
    const r = rig(t, extra);
    await r.speech.install();
    return r;
  };

  it('окну уходят запись, файлы и подсказка с именами проектов', async (t) => {
    const r = await ready(t);
    assert.equal(await r.speech.hear(voice, live()), 'Запусти тесты.');
    const [job] = r.jobs;
    assert.equal(job.audio, voice);
    assert.deepEqual([job.engine, job.model, job.silence], ['engine.wasm', 'model.bin', 'silence.bin'].map((name) => path.join(r.root, name)));
    assert.equal(job.names, 'Cyborg, Склад, Мой проект');
    assert.match(job.words, /пул-реквест/);
    assert.deepEqual(fs.readdirSync(r.root).sort(), ['engine.wasm', 'model.bin', 'silence.bin']);
  });

  it('тишина, сбой и неустановленное распознавание - названная причина', async (t) => {
    const silent = await ready(t, { listen: async () => '' });
    await assert.rejects(silent.speech.hear(voice, live()), /речи в записи не слышно/);
    const broken = await ready(t, { listen: () => Promise.reject(new Error('запись не читается')) });
    await assert.rejects(broken.speech.hear(voice, live()), /запись не читается/);
    await assert.rejects(rig(t).speech.hear(voice, live()), /не установлено/);
  });

  it('по одному; отмена обрывает запись и пускает следующую', async (t) => {
    const signals: AbortSignal[] = [];
    const r = await ready(t, {
      listen: (_job, signal) => {
        signals.push(signal);
        return signals.length > 1 ? Promise.resolve('второе') : new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('прервано')), { once: true }));
      },
    });
    const stop = new AbortController();
    const first = assert.rejects(r.speech.hear(voice, stop.signal), /отменено/);
    const second = r.speech.hear(voice, live());
    await until(() => signals.length === 1);
    stop.abort();
    await first;
    assert.equal(await second, 'второе');
    const dropped = new AbortController();
    dropped.abort();
    await assert.rejects(r.speech.hear(voice, dropped.signal));
    assert.equal(signals.length, 2);
  });
});

describe('движок в окне распознавания (FR-25001)', () => {
  const parts = (engine: Parameters<typeof fakeEngine>[0], samples = 16_000) => ({
    engine: fakeEngine(engine),
    model: new Uint8Array(100),
    silence: new Uint8Array(10),
    sound: new Float32Array(samples),
    names: 'Cyborg',
    words: 'ревью',
  });

  it('слова собираются в текст; многоточие резкого конца становится точкой', async () => {
    assert.equal(await recognize(parts({ words: [{ text: 'Запусти' }, { text: 'тесты' }, { text: ',', join: true }, { text: 'Склад...' }], samples: 16_000 })), 'Запусти тесты, Склад.');
    assert.equal(await recognize(parts({ words: [] })), '');
  });

  it('незагруженная модель и падение движка - ошибка, а не пустой текст', async () => {
    await assert.rejects(recognize(parts({ words: [], broken: true })));
    await assert.rejects(recognize(parts({ words: [], samples: 16_000 }, 100)), WebAssembly.RuntimeError);
  });
});

describe('длина записи до разбора (FR-25004)', () => {
  const text = (value: string): number[] => [...Buffer.from(value)];
  const HEAD = [...text('OpusHead'), 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const page = (packets: number[][], { first = false, serial = 7, flags = 0 } = {}): number[] => {
    const lacing = packets.flatMap((p) => [...Array<number>(Math.floor(p.length / 255)).fill(255), p.length % 255]);
    const made = Buffer.from([...text('OggS'), 0, first ? 2 : flags, ...Array<number>(8).fill(0), serial, 0, 0, 0, ...Array<number>(8).fill(0), lacing.length, ...lacing, ...packets.flat()]);
    made.writeUInt32LE(oggCrc(made), 22);
    return [...made];
  };
  const record = (...pages: number[][]): Uint8Array => Uint8Array.from([...page([HEAD], { first: true }), ...page([text('OpusTags')]), ...pages.flat()]);

  it('настоящая запись и запись, сжатая до байта на пакет', () => {
    const real = opusSeconds(fs.readFileSync('fixtures/voice.oga')) ?? 0;
    assert.ok(real > 0.5 && real < 60, String(real));
    const minute = page(Array<number[]>(200).fill([3 << 3]));
    assert.equal(opusSeconds(record(...Array<number[]>(50).fill(minute))), 600);
  });

  it('длины кадров и число кадров в пакете', () => {
    const seconds = (...packet: number[]): number | null => opusSeconds(record(page([packet])));
    assert.equal(seconds(0), 0.01);
    assert.equal(seconds((13 << 3) | 1, 0), 0.04);
    assert.equal(seconds(16 << 3), 0.0025);
    assert.equal(seconds((31 << 3) | 3, 6), 0.12);
    assert.equal(seconds(...[1 << 3, ...Array<number>(600).fill(0)]), 0.02);
  });

  it('страницы, спрятанные в странице с неверной суммой, не проходят мимо подсчёта', () => {
    const hiding = page([page(Array<number[]>(200).fill([3 << 3]))]);
    assert.equal(opusSeconds(record(hiding)), 0.78);
    hiding[22] ^= 1;
    assert.equal(opusSeconds(record(hiding)), null);
    assert.equal(opusSeconds(record(page([[8]], { flags: 1 }))), null);
  });

  it('лишний бит в странице - не Ogg: декодер прочёл бы такой файл другим форматом', () => {
    const start = (flags: number): number[] => page([HEAD], { flags });
    const rest = [...page([text('OpusTags')]), ...page([[8]])];
    assert.equal(opusSeconds(Uint8Array.from([...start(2), ...rest])), 0.02);
    assert.equal(opusSeconds(Uint8Array.from([...start(0x0a), ...rest])), null);
  });

  it('другой формат, вторая дорожка, многоканальная и обрезанная - не читаются', () => {
    const one = page([[8]]);
    assert.equal(opusSeconds(Uint8Array.from(text('ID3 не Ogg, а mp3 с длинным заголовком'))), null);
    assert.equal(opusSeconds(new Uint8Array()), null);
    assert.equal(opusSeconds(record()), null);
    assert.equal(opusSeconds(record(one, page([HEAD], { first: true, serial: 8 }))), null);
    assert.equal(opusSeconds(record(page([[8]], { serial: 8 }))), null);
    assert.equal(opusSeconds(record(page([[]]))), null);
    assert.equal(opusSeconds(record(one).slice(0, -1)), null);
    assert.equal(opusSeconds(Uint8Array.from([...page([text('OpusHead').concat(1, 32)], { first: true }), ...one, ...one])), null);
  });
});
