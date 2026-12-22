// Тесты на встроенном node:test, без новых зависимостей: src/**/*.test.ts Node запускает сам, каждый test/*.test.ts esbuild собирает во временный каталог.
// Аргументы - части имён файлов; --coverage печатает покрытие src/, --save=<файл> сохраняет его, --against=<файл> сверяет с сохранённым.
import { spawnSync } from 'node:child_process';
import { globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { collect, lost, snapshot, table } from './lib/coverage.mjs';

const { values, positionals: only } = parseArgs({ allowPositionals: true, options: { coverage: { type: 'boolean' }, save: { type: 'string' }, against: { type: 'string' } } });
const pick = (pattern) => globSync(pattern).filter((file) => !only.length || only.some((o) => basename(file).includes(o))).sort();
const direct = pick('src/**/*.test.ts');
const entries = pick('test/*.test.ts');
if (!direct.length && !entries.length) {
  console.error(`Нет тестов с именем: ${only.join(', ')}`);
  process.exit(1);
}
const base = values.against && JSON.parse(readFileSync(values.against, 'utf8'));
const out = realpathSync(mkdtempSync(join(tmpdir(), 'cyborg-test-')));
const raw = join(out, 'v8');
try {
  await build({ entryPoints: entries, outdir: out, bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron', 'node-pty'], sourcemap: values.coverage && 'linked', logLevel: 'warning' });
  const bundles = entries.map((e) => join(out, basename(e).replace(/\.ts$/, '.js')));
  if (values.coverage) mkdirSync(raw);
  const env = values.coverage ? { ...process.env, NODE_V8_COVERAGE: raw } : process.env;
  const run = spawnSync(process.execPath, ['--test', ...direct, ...bundles], { stdio: 'inherit', env });
  process.exitCode = run.status ?? 1;
  if (values.coverage) {
    const files = collect(bundles, raw);
    console.log(`\nПокрытие src/, доля выполненных позиций кода\n${table(files)}`);
    if (values.save) writeFileSync(values.save, snapshot(files));
    if (base) {
      const gone = lost(base, files);
      console.log(gone.length ? `\nПотеряно против ${values.against}:\n${gone.join('\n')}` : `\nПротив ${values.against} ничего не потеряно`);
      if (gone.length) process.exitCode = 1;
    }
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
