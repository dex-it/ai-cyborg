import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { childEnvNow, envReady } from './child-env.ts';

// Конфиг репозитория из cwd не доверенный: ключи, исполняющие команды, отключаются при каждом вызове.
// log.showSignature: иначе `stash list` проверял бы подпись программой из gpg.program того же конфига.
export const SAFE_CONFIG = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'log.showSignature=false'];
// Приложению сеть от git не нужна: пустой GIT_ALLOW_PROTOCOL закрывает все транспорты (понимают все версии и он старше
// protocol.* из конфига), с GIT_NO_LAZY_FETCH (git 2.45) недостающий объект partial clone - просто отсутствующий.
export const SAFE_ENV = { GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1' };

async function gitRaw(cwd: string, args: string[], env?: NodeJS.ProcessEnv, timeoutMs = 0): Promise<Buffer> {
  await envReady();
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...SAFE_CONFIG, '-C', cwd, ...args],
      { maxBuffer: 64 * 1024 * 1024, encoding: 'buffer', env: childEnvNow({ set: { ...env, ...SAFE_ENV } }), timeout: timeoutMs },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  return (await gitRaw(cwd, args, env)).toString('utf8');
}

// Имя фильтра и хука бывает пустым ([filter ""], [hook ""]), а хук git берёт и из секции без имени ([hook]).
const OVERRIDE_KEY = /^(filter\..*\.(clean|process|required)|hook\.(.*\.)?(command|event))$/;
const REPO_SCOPES = new Set(['local', 'worktree']);
// Глубже git status спустился бы без перекрытия, поэтому превышение предела - ошибка, а не обрезка.
const MAX_DEPTH = 8;

const isDir = (p: fs.PathLike) => fs.promises.stat(p).then((s) => s.isDirectory(), () => false);
const exists = (p: fs.PathLike) => fs.promises.stat(p).then(() => true, () => false);

// `git status` гоняет clean-фильтр по файлам с изменившимися stat-данными, а драйвер фильтра задаётся ключами конфига
// репозитория; хуки, объявленные в конфиге (hook.<имя>.*, git 2.54), core.hooksPath не отключает. Одним ключом не отключить
// ни те, ни другие, поэтому ключи репозитория и вложенных (их status запускает дочерним процессом с тем же окружением)
// перекрываются через GIT_CONFIG_COUNT: в отличие от -c, имя ключа берётся как есть.
// Фильтры и хуки из пользовательского и системного конфига доверенные и остаются.
// Сбор ключей не должен молча давать неполный набор: любая ошибка, кроме «нет совпадений», уходит наверх.
async function repoFilterKeys(dir: string, timeoutMs?: number, depth = 0): Promise<Set<string>> {
  const keys = new Set<string>();
  // Конфиг, индекс и рабочее дерево читаются независимо, поэтому параллельно; ошибка любого из них уходит наверх.
  const [raw, indexRaw, topRaw] = await Promise.all([
    gitRaw(dir, ['config', '--show-scope', '--null', '--name-only', '--get-regexp', OVERRIDE_KEY.source], { LC_ALL: 'C' }, timeoutMs).catch((e) => {
      if ((e as { code?: unknown }).code !== 1) throw e;
      return Buffer.alloc(0);
    }),
    // Весь индекс с путями от корня дерева, а не только то, что под dir: status смотрит репозиторий целиком.
    gitRaw(dir, ['ls-files', '--stage', '-z', '--full-name', '--', ':/'], { GIT_LITERAL_PATHSPECS: '0' }, timeoutMs),
    gitRaw(dir, ['rev-parse', '--show-toplevel'], undefined, timeoutMs),
  ]);
  // LC_ALL=C выше: в UTF-8 локали `.` в ERE git не матчит невалидный UTF-8, и такой ключ не попал бы в вывод.
  // latin1 сохраняет байты один в один; ключ отбирает git, повторная проверка именем в JS расходилась бы с его ERE.
  const cfg = raw.toString('latin1').split('\0');
  for (let i = 0; i + 1 < cfg.length; i += 2) {
    if (!REPO_SCOPES.has(cfg[i])) continue;
    const bytes = Buffer.from(cfg[i + 1], 'latin1');
    if (!Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes)) throw new Error('ключ конфига репозитория не в UTF-8, перекрыть нельзя');
    const key = bytes.toString('utf8');
    // Хук не переписывается, а выключается: hook.<имя>.enabled, имя - всё между первой и последней точкой; у секции без имени - hook.enabled.
    keys.add(key.startsWith('hook.') ? `${key.slice(0, key.lastIndexOf('.'))}.enabled` : key);
  }
  // Подмодули git status ищет от рабочего дерева, а core.worktree уводит его от dir; демон же задаёт дерево сам
  // (--work-tree). Поэтому подмодули берутся в обоих.
  const topBytes = topRaw.subarray(0, -1);
  const top = topBytes.toString('utf8');
  if (!Buffer.from(top, 'utf8').equals(topBytes)) throw new Error('путь рабочего дерева не в UTF-8, перекрыть его конфиг нельзя');
  const trees = top === (await fs.promises.realpath(dir)) ? [dir] : [dir, top];
  // Путь gitlink может быть не UTF-8: строкой он не представим, поэтому читается байтами и в fs идёт как Buffer.
  const index = indexRaw.toString('latin1').split('\0');
  const populated = new Set<string>();
  for (const entry of index) {
    if (!entry.startsWith('160000 ')) continue;
    const bytes = Buffer.from(entry.slice(entry.indexOf('\t') + 1), 'latin1');
    const text = bytes.toString('utf8');
    const utf8 = Buffer.from(text, 'utf8').equals(bytes);
    for (const tree of trees) {
      if (utf8) {
        // git не отдаёт компонент `..` и абсолютный путь, но имя `..x` законно: отсекается только выход из дерева.
        const rel = path.relative(tree, path.resolve(tree, text));
        if (rel === '' || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) continue;
      }
      const sub = Buffer.concat([Buffer.from(tree), Buffer.from(path.sep), bytes]);
      // Незаполненный подмодуль git status не открывает, а `git -C` из него нашёл бы родителя и зациклил рекурсию.
      if (!(await isDir(sub)) || !(await exists(Buffer.concat([sub, Buffer.from(path.sep + '.git')])))) continue;
      if (!utf8) throw new Error('путь вложенного репозитория не в UTF-8, перекрыть его конфиг нельзя');
      populated.add(path.join(tree, text));
    }
  }
  if (populated.size > 0 && depth >= MAX_DEPTH) throw new Error('вложенность репозиториев глубже предела');
  for (const nested of await Promise.all([...populated].map((sub) => repoFilterKeys(sub, timeoutMs, depth + 1)))) {
    for (const key of nested) keys.add(key);
  }
  return keys;
}

/** Окружение для status, diff и switch: перекрывает фильтры и хуки из конфига репозитория и вложенных. timeoutMs - предел на каждый запуск git. */
export async function filterOverrides(root: string, timeoutMs?: number): Promise<Record<string, string>> {
  await envReady();
  const base = Number(childEnvNow().GIT_CONFIG_COUNT) || 0;
  const keys = [...(await repoFilterKeys(root, timeoutMs))];
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(base + keys.length) };
  keys.forEach((key, i) => {
    env[`GIT_CONFIG_KEY_${base + i}`] = key;
    env[`GIT_CONFIG_VALUE_${base + i}`] = key.endsWith('.required') || key.startsWith('hook.') ? 'false' : '';
  });
  return env;
}

export async function gitRoot(dir: string): Promise<string | null> {
  try {
    return (await git(dir, ['rev-parse', '--show-toplevel'])).trim();
  } catch {
    return null;
  }
}

/** Общий каталог git: у репозитория и всех его worktree один; null - dir не в git. Только чтение. */
export async function gitCommonDir(dir: string): Promise<string | null> {
  try {
    return (await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
  } catch {
    return null;
  }
}

export async function gitBranch(root: string): Promise<string | null> {
  try {
    return (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  } catch {
    return null;
  }
}

/** Файлы под root относительно него, без игнорируемых .gitignore; null - root не в git. */
export async function gitFiles(root: string): Promise<string[] | null> {
  try {
    const out = await git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
    return [...new Set(out.split('\0').filter(Boolean))];
  } catch {
    return null;
  }
}

/** Путь относительно корня репозитория -> код состояния: M, A, D, R, U либо ? для неотслеживаемого. */
export async function gitStatus(root: string): Promise<Record<string, string>> {
  let out: string;
  try {
    const overrides = await filterOverrides(root);
    const args = ['status', '--porcelain=v1', '-z', '--untracked-files=all'];
    // Распознавание переименований читает содержимое объектов, а в partial clone его может не быть: тогда без него.
    out = await git(root, args, overrides).catch(() => git(root, [...args, '--no-renames'], overrides));
  } catch {
    return {};
  }
  const status: Record<string, string> = {};
  const entries = out.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    const index = entry[0];
    const worktree = entry[1];
    const file = entry.slice(3).replace(/\/$/, '');
    // При переименовании и копировании следом идёт исходный путь.
    if (index === 'R' || index === 'C') i++;
    if (index === '?') status[file] = '?';
    else if (index === 'U' || worktree === 'U') status[file] = 'U';
    else status[file] = worktree !== ' ' ? worktree : index;
  }
  return status;
}

const MAX_ORIGINAL_BYTES = 5 * 1024 * 1024;

/** Текст файла в HEAD его репозитория; нет репозитория, файла в HEAD, двоичный или больше предела - null. */
export async function gitHeadContent(file: string): Promise<string | null> {
  const root = await gitRoot(path.dirname(file));
  if (!root) return null;
  const rel = path.relative(root, file).split(path.sep).join('/');
  if (!rel || rel.startsWith('..')) return null;
  try {
    const spec = `HEAD:./${rel}`;
    if (Number(await git(root, ['cat-file', '-s', spec])) > MAX_ORIGINAL_BYTES) return null;
    // cat-file blob отдаёт байты как есть: ни textconv, ни smudge-фильтр репозитория не запускаются.
    const blob = await gitRaw(root, ['cat-file', 'blob', spec]);
    return blob.subarray(0, 8000).includes(0) ? null : blob.toString('utf8');
  } catch {
    return null;
  }
}

/** URL всех fetch-remote репозитория (у частичного клона после `(fetch)` стоит `[blob:none]`); не git или нет remote - пусто. Только читающая команда. */
export async function gitRemotes(root: string): Promise<string[]> {
  try {
    const out = await git(root, ['remote', '-v']);
    return out
      .split('\n')
      .map((line) => /^\S+\s+(\S+)\s+\(fetch\)(?:\s+\[[^\]]*\])?$/.exec(line.trim())?.[1])
      .filter((url): url is string => !!url);
  } catch {
    return [];
  }
}

/** Адрес origin; нет репозитория или remote origin - null. Только читающая команда. */
export async function gitOriginUrl(root: string): Promise<string | null> {
  try {
    return (await git(root, ['remote', 'get-url', 'origin'])).trim() || null;
  } catch {
    return null;
  }
}

export interface Branches {
  current: string | null;
  local: string[];
  /** Ветки remote без локальной копии, без имени remote: `git switch` заведёт локальную с отслеживанием. */
  remote: string[];
}

/** Свежие первыми; не git - пустые списки. */
export async function gitBranches(root: string): Promise<Branches> {
  try {
    const [current, out] = await Promise.all([gitBranch(root), git(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)', 'refs/heads', 'refs/remotes'])]);
    const local: string[] = [];
    const remote = new Set<string>();
    for (const ref of out.split('\n')) {
      if (ref.startsWith('refs/heads/')) local.push(ref.slice('refs/heads/'.length));
      else {
        const name = /^refs\/remotes\/[^/]+\/(.+)$/.exec(ref)?.[1];
        if (name && name !== 'HEAD') remote.add(name);
      }
    }
    for (const name of local) remote.delete(name);
    return { current: current === 'HEAD' ? null : current, local, remote: [...remote] };
  } catch {
    return { current: null, local: [], remote: [] };
  }
}

// Выписывание файлов запускает smudge-фильтры, а в partial clone - докачку недостающих объектов транспортом из конфига
// (core.sshCommand, remote.*.uploadpack). Транспорты закрыты у всех запусков (SAFE_ENV), отказ здесь даёт понятную причину
// и не оставляет рабочее дерево выписанным наполовину.
async function repoSwitchRisk(root: string): Promise<string | null> {
  let raw: string;
  try {
    raw = (await gitRaw(root, ['config', '--show-scope', '--null', '--name-only', '--get-regexp', '^(filter\\.|extensions\\.partialclone$|remote\\..*\\.promisor$)'], { LC_ALL: 'C' })).toString('latin1');
  } catch (e) {
    if ((e as { code?: unknown }).code !== 1) throw e;
    return null;
  }
  const cfg = raw.split('\0');
  for (let i = 0; i + 1 < cfg.length; i += 2) if (REPO_SCOPES.has(cfg[i])) return cfg[i + 1];
  return null;
}

/** Только ветка из gitBranches: имя не уходит в git опцией. Незакоммиченные правки git переносит сам или отказывает. */
export async function gitSwitch(root: string, branch: string): Promise<void> {
  const { local, remote } = await gitBranches(root);
  if (branch.startsWith('-') || (!local.includes(branch) && !remote.includes(branch))) throw new Error(`Ветки ${branch} нет`);
  const risk = await repoSwitchRisk(root);
  if (risk) throw new Error(`в конфиге репозитория задан ${risk}: при смене ветки git запустил бы команду из него, переключите ветку в терминале`);
  try {
    // Подмодули со своим непроверенным конфигом switch не трогает, даже если репозиторий задал submodule.recurse.
    // -q: без него switch после переключения печатает локальные правки и для этого запускает status во вложенных
    // репозиториях целевой ветки, ключи которых до переключения не собрать.
    await git(root, ['-c', 'submodule.recurse=false', 'switch', '-q', branch], await filterOverrides(root));
  } catch (error) {
    // Первая строка message - сама команда, причина отказа git идёт следом.
    const reason = (error as Error).message.split('\n').slice(1).find((line) => line.trim());
    throw new Error(reason?.replace(/^(error|fatal): /, '') || 'git switch не выполнен');
  }
}
