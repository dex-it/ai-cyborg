import { cpSync, rmSync } from 'node:fs';
import { basename } from 'node:path';
import { build } from 'esbuild';
import { appVersion as buildVersion } from './app-version.mjs';

rmSync('dist', { recursive: true, force: true });

const common = { bundle: true, sourcemap: true, logLevel: 'info' };

const appVersion = buildVersion();

await build({
  ...common,
  entryPoints: ['src/main/main.ts'],
  outfile: 'dist/main.js',
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'node-pty'],
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
});
await build({
  ...common,
  entryPoints: ['src/main/preload.ts'],
  outfile: 'dist/preload.js',
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
});
await build({
  ...common,
  entryPoints: ['src/main/cyborg-preload.ts'],
  outfile: 'dist/cyborg-preload.js',
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
});
await build({
  ...common,
  entryPoints: ['src/renderer/cyborg.ts'],
  outfile: 'dist/renderer/cyborg.js',
  platform: 'browser',
  format: 'iife',
  target: 'chrome130',
});
await build({
  ...common,
  entryPoints: ['src/renderer/voice.ts'],
  outfile: 'dist/renderer/voice.js',
  platform: 'browser',
  format: 'iife',
  globalName: 'cyborgVoice',
  target: 'chrome130',
});
await build({
  ...common,
  entryPoints: ['src/agentd/agentd.ts'],
  outfile: 'dist/agentd.js',
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  sourcemap: false,
  minify: false,
});
await build({
  ...common,
  entryPoints: ['src/renderer/app.ts'],
  outfile: 'dist/renderer/app.js',
  platform: 'browser',
  format: 'iife',
  target: 'chrome130',
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
});

cpSync('assets/icon.png', 'dist/icon.png');
// Тесты модов гоняет `claude plugin test` по исходникам, в поставку они не идут.
cpSync('plugins', 'dist/plugins', { recursive: true, filter: (src) => basename(src) !== 'tests' });
cpSync('src/renderer/index.html', 'dist/renderer/index.html');
cpSync('src/renderer/styles.css', 'dist/renderer/styles.css');
cpSync('src/renderer/cyborg.html', 'dist/renderer/cyborg.html');
cpSync('src/renderer/cyborg.css', 'dist/renderer/cyborg.css');
cpSync('assets/fonts', 'dist/renderer/fonts', { recursive: true });
cpSync('node_modules/@xterm/xterm/css/xterm.css', 'dist/renderer/xterm.css');
// Monaco грузится своим AMD-загрузчиком из min-сборки: так не нужно бандлить его воркеры.
cpSync('node_modules/monaco-editor/min/vs', 'dist/renderer/vs', { recursive: true });
