// Где лежит упакованное приложение и какие у него фьюзы (TR-07 ядра, чек-лист electron/README.md).

import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { FuseV1Options } from '@electron/fuses';

export const NAME = 'Cyborg Harness';
export const LINUX_EXECUTABLE = 'cyborg-harness';
export const ASAR_UNPACK = '**/node_modules/node-pty/**';

export const app = resolve(import.meta.dirname, '..', '..');
export const out = join(app, 'out');
export const electronVersion = createRequire(import.meta.url)('electron/package.json').version;

export function packagedApp(platform = process.platform, arch = process.arch) {
  const dir = join(out, `${NAME}-${platform}-${arch}`);
  if (platform === 'darwin') {
    const bundle = join(dir, `${NAME}.app`);
    return { dir, bundle, resources: join(bundle, 'Contents', 'Resources'), executable: join(bundle, 'Contents', 'MacOS', NAME) };
  }
  return { dir, bundle: join(dir, LINUX_EXECUTABLE), resources: join(dir, 'resources'), executable: join(dir, LINUX_EXECUTABLE) };
}

/**
 * RunAsNode, NODE_OPTIONS и --inspect выключены: иначе любой процесс пользователя запустит бинарник приложения как Node с его
 * личностью. Код берётся только из app.asar; его целостность Electron проверяет на macOS (на Linux фьюз не действует).
 */
export const fuses = (platform = process.platform) => ({
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.EnableCookieEncryption]: true,
  ...(platform === 'darwin' && { [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true }),
});
