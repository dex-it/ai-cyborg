// Покрытие src/ объединением по процессам: позиция исходника покрыта, если её выполнил хотя бы один тест.
// Отчёт --experimental-test-coverage не годится: сливая десятки бандлов с общими исходниками, он даёт разные числа на одном и том же коде.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const isSource = (file) => file.startsWith('src/') && !file.endsWith('.test.ts');

const lineStarts = (text) => [0, ...[...text.matchAll(/\n/g)].map((m) => m.index + 1)];

function decode(segment) {
  const values = [];
  let value = 0;
  let shift = 0;
  for (const ch of segment) {
    const digit = BASE64.indexOf(ch);
    value |= (digit & 31) << shift;
    shift += 5;
    if (digit & 32) continue;
    values.push(value & 1 ? -(value >> 1) : value >> 1);
    value = shift = 0;
  }
  return values;
}

/** Позиции бандла, ведущие в src/: смещение в бандле, файл, «строка:столбец» с нуля. */
function positions(bundle) {
  const map = JSON.parse(readFileSync(`${bundle}.map`, 'utf8'));
  const files = map.sources.map((source) => relative(process.cwd(), resolve(dirname(bundle), source)));
  const starts = lineStarts(readFileSync(bundle, 'utf8'));
  const found = [];
  let [source, line, column] = [0, 0, 0];
  map.mappings.split(';').forEach((row, index) => {
    let generated = 0;
    for (const segment of row ? row.split(',') : []) {
      const [shift, ds, dl, dc] = decode(segment);
      generated += shift;
      if (ds === undefined) continue;
      source += ds;
      line += dl;
      column += dc;
      if (isSource(files[source])) found.push([starts[index] + generated, files[source], `${line}:${column}`]);
    }
  });
  return found;
}

// Вложенный диапазон V8 уточняет внешний: закрашивание идёт от больших к малым.
function executed(functions, length) {
  const painted = new Uint8Array(length).fill(1);
  const ranges = functions.flatMap((f) => f.ranges).sort((a, b) => b.endOffset - b.startOffset - (a.endOffset - a.startOffset));
  for (const { startOffset, endOffset, count } of ranges) painted.fill(count ? 1 : 0, startOffset, endOffset);
  return painted;
}

/** Файл src/ -> { total, hit }: все позиции и покрытые. `bundles` - собранные тесты с .map, `dir` - каталог NODE_V8_COVERAGE. */
export function collect(bundles, dir) {
  const mapped = new Map(bundles.map((bundle) => [bundle, positions(bundle)]));
  const files = new Map();
  for (const list of mapped.values()) {
    for (const [, file, key] of list) {
      if (!files.has(file)) files.set(file, { total: new Set(), hit: new Set() });
      files.get(file).total.add(key);
    }
  }
  for (const name of readdirSync(dir)) {
    let scripts;
    try {
      scripts = JSON.parse(readFileSync(join(dir, name), 'utf8')).result;
    } catch {
      continue; // Процесс убит посреди записи.
    }
    for (const { url, functions } of scripts) {
      if (!url.startsWith('file:')) continue;
      const script = fileURLToPath(url);
      const bundle = mapped.get(script);
      const own = files.get(relative(process.cwd(), script));
      if (!bundle && !own) continue;
      const text = readFileSync(script, 'utf8');
      const painted = executed(functions, text.length);
      if (bundle) {
        for (const [offset, file, key] of bundle) if (painted[offset]) files.get(file).hit.add(key);
        continue;
      }
      // src/**/*.test.ts Node исполняет без сборки: смещения те же, что в исходнике.
      const starts = lineStarts(text);
      for (const key of own.total) {
        const [line, column] = key.split(':').map(Number);
        if (painted[starts[line] + column]) own.hit.add(key);
      }
    }
  }
  return files;
}

const share = (hit, total) => `${((100 * hit) / total).toFixed(2)} %`.padStart(9);

export function table(files) {
  const rows = [...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([file, { total, hit }]) => [file, hit.size, total.size]);
  const sum = (i) => rows.reduce((n, row) => n + row[i], 0);
  return [...rows, ['всего', sum(1), sum(2)]].map(([file, hit, total]) => `${share(hit, total)}  ${file} (${hit} из ${total})`).join('\n');
}

export const snapshot = (files) => JSON.stringify(Object.fromEntries([...files].map(([file, { hit }]) => [file, [...hit].sort()])));

/** Места, покрытые в базе и не покрытые сейчас. Сравнение верно, пока сами файлы src/ не менялись. */
export function lost(base, files) {
  return Object.entries(base).flatMap(([file, keys]) => {
    const gone = keys.filter((key) => !files.get(file)?.hit.has(key));
    const lines = [...new Set(gone.map((key) => Number(key.split(':')[0]) + 1))].sort((a, b) => a - b);
    return gone.length ? [`${file}: строки ${lines.join(', ')}`] : [];
  });
}
