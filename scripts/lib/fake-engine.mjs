// Подставной движок распознавания: настоящий WebAssembly с функциями TinyASR, который на любой звук отвечает готовым текстом.
import { gzipSync } from 'node:zlib';

const I32 = 0x7f;
const F32 = 0x7d;
const TEXT_AT = 1024;
const HEAP_AT = 65_536;

function leb(value) {
  const out = [];
  for (let rest = value; ; rest >>= 7) {
    const done = (rest >> 7 === 0 && !(rest & 64)) || (rest >> 7 === -1 && rest & 64);
    out.push(done ? rest & 127 : (rest & 127) | 128);
    if (done) return out;
  }
}
const uleb = (value) => (value < 128 ? [value] : [(value & 127) | 128, ...uleb(value >>> 7)]);
const list = (items) => [...uleb(items.length), ...items.flat()];
const text = (value) => list([...Buffer.from(value)].map((byte) => [byte]));
const section = (id, body) => [id, ...uleb(body.length), ...body];

/** words - слова ответа, size - до скольких байт добить файл, samples - меньше стольких отсчётов звука движок падает, broken - модель не загружается. */
export function fakeEngine({ words, size = 0, samples = 1, broken = false }) {
  const set = (global, ...value) => [...value, 0x24, global];
  const functions = [
    ['tinyasr_alloc', [I32], [I32], [0x23, 0, ...set(0, 0x23, 0, 0x20, 0, 0x6a, 0x41, 15, 0x6a, 0x41, ...leb(-16), 0x71)]],
    ['tinyasr_load', Array(6).fill(I32), [I32], [0x41, broken ? 0 : 1]],
    ['tinyasr_file_new', Array(5).fill(I32), [I32], [0x41, 1]],
    ['tinyasr_file_set_context', [I32, I32, I32, I32, F32], [], []],
    ['tinyasr_file_push', [I32, I32, I32], [], [0x20, 2, 0x41, ...leb(samples), 0x48, 0x04, 0x40, 0x00, 0x0b]],
    ['tinyasr_file_finish', [I32], [], set(1, 0x41, 1)],
    ['tinyasr_file_next', [I32], [I32], [0x23, 1, 0x04, I32, ...set(1, 0x41, 0), 0x41, ...leb(TEXT_AT), 0x05, 0x41, 0, 0x0b]],
  ];
  const answer = Buffer.from(`${JSON.stringify(words)}\0`);
  const body = [
    ...section(1, list(functions.map(([, args, results]) => [0x60, ...list(args.map((a) => [a])), ...list(results.map((r) => [r]))]))),
    ...section(3, list(functions.map((_, i) => [i]))),
    ...section(5, list([[0, 64]])),
    ...section(6, list([HEAP_AT, 0].map((start) => [I32, 1, 0x41, ...leb(start), 0x0b]))),
    ...section(7, list([[...text('memory'), 2, 0], ...functions.map(([name], i) => [...text(name), 0, i])])),
    ...section(10, list(functions.map(([, , , code]) => [...uleb(code.length + 2), 0, ...code, 0x0b]))),
    ...section(11, list([[0, 0x41, ...leb(TEXT_AT), 0x0b, ...list([...answer].map((byte) => [byte]))]])),
  ];
  const module = Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...body]);
  if (!size) return module;
  // Пять байт длины при любом размере; имя раздела пустое, остальное движку безразлично.
  const rest = size - module.length - 6;
  const length = [0, 7, 14, 21].map((shift) => ((rest >>> shift) & 127) | 128);
  return Buffer.concat([module, Buffer.from([0, ...length, rest >>> 28]), Buffer.alloc(rest)]);
}

/** Исправный gzip ровно такого размера: лишнее место занимает имя файла в заголовке. */
export function fakeGzip(size) {
  const packed = gzipSync('модель');
  const head = Buffer.from(packed.subarray(0, 10));
  head[3] = 8;
  return Buffer.concat([head, Buffer.alloc(size - packed.length - 1, 0x61), Buffer.from([0]), packed.subarray(10)]);
}
