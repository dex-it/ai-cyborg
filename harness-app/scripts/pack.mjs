// Упаковка без подписи разработчика: приложение из dist (с поставкой внутри) в app.asar, node-pty в app.asar.unpacked,
// фьюзы, на macOS - подпись ad hoc (без неё пакет с изменёнными фьюзами не запустится на arm64) и архив для установки.
// Запуск после `npm run build` на той платформе, под которую пакет: node scripts/pack.mjs

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { flipFuses, FuseVersion } from '@electron/fuses';
import { packager } from '@electron/packager';
import { app, ASAR_UNPACK, electronVersion, fuses, LINUX_EXECUTABLE, NAME, out, packagedApp } from './lib/package-layout.mjs';
import { readJson } from './lib/delivery.mjs';

const darwin = process.platform === 'darwin';
const dist = join(app, 'dist');
if (!existsSync(join(dist, 'delivery', 'delivery.json'))) throw new Error('нет dist/delivery: сначала npm run build');
const { version } = readJson(join(app, 'package.json'));

const work = mkdtempSync(join(tmpdir(), 'cyborg-harness-pack-'));
try {
  const stage = join(work, 'app');
  cpSync(dist, stage, { recursive: true, filter: (file) => !file.endsWith('.map') || file.startsWith(join(dist, 'delivery')) });
  const pty = join(stage, 'node_modules', 'node-pty');
  cpSync(join(app, 'node_modules', 'node-pty'), pty, { recursive: true });
  for (const extra of [['deps'], ['build', 'Release', 'obj.target']]) rmSync(join(pty, ...extra), { recursive: true, force: true });

  const target = packagedApp();
  rmSync(out, { recursive: true, force: true });
  await packager({
    dir: stage,
    out,
    name: NAME,
    ...(!darwin && { executableName: LINUX_EXECUTABLE }),
    appBundleId: 'ru.dex-it.cyborg-harness',
    appVersion: version,
    electronVersion,
    platform: process.platform,
    arch: process.arch,
    asar: { unpack: ASAR_UNPACK },
    prune: false,
    ...(darwin && { icon: icns(work) }),
  });
  await flipFuses(target.bundle, { version: FuseVersion.V1, ...fuses() });
  if (darwin) {
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', target.bundle], { stdio: 'inherit' });
    execFileSync('codesign', ['--verify', '--deep', '--strict', target.bundle], { stdio: 'inherit' });
  }
  const archive = join(out, `cyborg-harness-${version}-${process.platform}-${process.arch}.${darwin ? 'zip' : 'tar.gz'}`);
  if (darwin) execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', target.bundle, archive], { stdio: 'inherit' });
  else {
    cpSync(join(app, '..', 'assets', 'icon.png'), join(target.dir, 'icon.png'));
    execFileSync('tar', ['-czf', archive, '-C', out, `${NAME}-${process.platform}-${process.arch}`], { stdio: 'inherit' });
  }
  console.log(`pack: ${target.bundle}\npack: ${archive}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}

/** Значок macOS из того же PNG, что у действующего Cyborg. */
function icns(dir) {
  const set = join(dir, 'icon.iconset');
  mkdirSync(set);
  const source = join(app, '..', 'assets', 'icon.png');
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) execFileSync('sips', ['-z', String(size * scale), String(size * scale), source, '--out', join(set, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)], { stdio: 'ignore' });
  }
  const file = join(dir, 'icon.icns');
  execFileSync('iconutil', ['-c', 'icns', set, '-o', file]);
  return file;
}
