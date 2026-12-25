import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Та же версия сборки, что у приложения в корне репозитория (scripts/app-version.mjs): «О программе» и диагностика называют коммит.

/** `мажор.минор.ДДММ-хеш`: патч заменяет дата коммита сборки; без коммита - версия из package.json. */
export function formatVersion(version, commit) {
  if (!commit) return version;
  const [major = '0', minor = '0'] = version.split('.');
  const day = String(commit.date.getDate()).padStart(2, '0');
  const month = String(commit.date.getMonth() + 1).padStart(2, '0');
  return `${major}.${minor}.${day}${month}-${commit.hash}`;
}

/** Тег выпуска приложения: свой префикс, чтобы не пересечься с тегами приложения в корне репозитория. */
export const TAG_PREFIX = 'harness-app-v';
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;

const checked = (version, source) => {
  if (!SEMVER.test(version)) throw new Error(`${source}: ${JSON.stringify(version)} - не версия вида мажор.минор.патч[-пометка]`);
  return version;
};

/**
 * Версия выпуска для прогона workflow: по тегу `harness-app-vX.Y.Z` - `X.Y.Z`; без такого тега это репетиция, и версия из
 * package.json помечается коммитом, чтобы её архивы не спутать с выпуском.
 */
export function releaseVersion(root, { GITHUB_REF_TYPE: type, GITHUB_REF_NAME: ref = '', GITHUB_SHA: sha = '' }) {
  if (type === 'tag' && ref.startsWith(TAG_PREFIX)) return checked(ref.slice(TAG_PREFIX.length), `тег ${ref}`);
  if (!sha) throw new Error('репетиции нужен GITHUB_SHA');
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  return checked(`${version}-rehearsal.g${sha.slice(0, 7)}`, 'репетиция');
}

/** HARNESS_APP_VERSION задаёт выпуск: его версию называют и архив, и само приложение. */
export function appVersion(root, env = process.env) {
  if (env.HARNESS_APP_VERSION) return checked(env.HARNESS_APP_VERSION, 'HARNESS_APP_VERSION');
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  let commit = null;
  try {
    const [hash, seconds] = execFileSync('git', ['log', '-1', '--format=%h %ct'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()
      .split(' ');
    if (hash && seconds) commit = { date: new Date(Number(seconds) * 1000), hash };
  } catch {
    // Сборка из архива без .git: версия остаётся из package.json.
  }
  return formatVersion(version, commit);
}
