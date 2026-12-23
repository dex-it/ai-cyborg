// Запуск действия по жесту человека (FR-22014, FR-22015, NFR-22002): интерфейс шлёт место, подпись и строку, остальное решает главный процесс.
import path from 'node:path';
import type { ActionApprovals } from './action-approvals';
import { jobArgv, type ActionJobs } from './action-jobs';
import { findRecord, type ActionsView } from './action-layers';
import { shellTemplateIssues, shownCommand, toShellScript } from './action-shell';
import { agentText, checkRowPath, placeholdersIn, resolveValues, staticReason, treeValues, type ValueCtx, type ValuePorts } from './action-values';
import { loginShell } from './child-env';
import { guardModeSign, LABEL_MAX, shellBranchProblem } from './commands';
import { findTerminal, noTerminalMessage, terminalLaunch, type IsExec } from './run-terminal';
import { applicable, type ActionPlace, type ActionRecord, type RowRef, type RunMode } from '../shared/actions';

export type RunRequest = { place: ActionPlace; label: string; row?: RowRef; sessionId?: number; projectId?: string };
export type RunOutcome =
  | { agent: { text: string; submit: boolean; note?: string } }
  | { started: 'terminal' }
  | { started: 'job'; id: number }
  | { cancelled: true }
  | { refuse: string; job?: number };

export interface ConsentInfo { key: string; template: string; shown: string; cwd: string; mode: RunMode }

export interface RunnerDeps {
  /** Свежее чтение файлов: ActionStore.load + resolveActions. */
  view(): ActionsView;
  ctx(req: RunRequest): Promise<ValueCtx>;
  ports: ValuePorts;
  approvals: ActionApprovals;
  /** Окно «Выполнить команду?»; «Отмена», × и выход - false. */
  confirm(info: ConsentInfo): Promise<boolean>;
  /** Повтор той же записи при открытом окне согласия: второго окна нет, фокус открытому. */
  focusConsent?(key: string): void;
  platform: NodeJS.Platform;
  env(): NodeJS.ProcessEnv;
  isExec?: IsExec;
  /** Оболочка -lc; по умолчанию унаследованная loginShell, как у «Запустить в терминале». */
  shell?(): string;
  dirExists(dir: string): Promise<boolean>;
  terminal(argv: string[], dir: string): Promise<{ error?: string }>;
  jobs: ActionJobs;
  /** sessionEnv({}): без маркеров сессии, с управляемым окружением (ST-22004 AC-3). */
  jobEnv(): Record<string, string>;
  notify?(text: string): void;
}

export const MISSING_RECORD = 'запись выключена или её нет';
export const COMMAND_CHANGED = 'Команда изменилась, пока вы решали: запуск отменён';
export const APPROVAL_NOT_SAVED = 'Одобрение не записано: следующий запуск спросит снова';
export const REMOTE_CONSOLE = 'в удалённой сессии консольных команд нет';
export const NOT_SH = 'оболочка не семейства sh';
export const NO_DIR = 'рабочий каталог не найден';
export const NO_PLATFORM = 'консольные команды есть на macOS и Linux';
export const BUSY = 'уже идёт';
export const BAD_REQUEST = 'неверный запрос запуска';
export const NO_ENTER = 'вставка без Enter: нужна открытая сессия';
export const DASH_FIRST = 'первое сообщение не может начинаться с -';

const REQUEST_KEYS: ReadonlySet<string> = new Set(['place', 'label', 'row', 'sessionId', 'projectId']);
const ROW_KEYS: ReadonlySet<string> = new Set(['root', 'rel', 'kind']);

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function validRow(v: unknown): RowRef | null {
  if (!isPlain(v) || Object.keys(v).some((k) => !ROW_KEYS.has(k))) return null;
  const { root, rel, kind } = v;
  if (typeof root !== 'string' || !root || typeof rel !== 'string' || !rel) return null;
  if (kind !== 'file' && kind !== 'dir' && kind !== 'root') return null;
  return { root, rel, kind };
}

/** Запрос запуска - только место, подпись, строка и номера; текст, каталог и значения в нём - отказ (NFR-22002). */
export function validateRunRequest(value: unknown): RunRequest | null {
  if (!isPlain(value) || Object.keys(value).some((k) => !REQUEST_KEYS.has(k))) return null;
  const { place, label, row, sessionId, projectId } = value;
  if (place !== 'bar' && place !== 'tree') return null;
  if (typeof label !== 'string' || !label.trim() || label.length > LABEL_MAX) return null;
  if (sessionId !== undefined && !(typeof sessionId === 'number' && Number.isSafeInteger(sessionId) && sessionId >= 0)) return null;
  if (projectId !== undefined && typeof projectId !== 'string') return null;
  const req: RunRequest = { place, label };
  if (place === 'tree') {
    const parsed = validRow(row);
    if (!parsed) return null;
    req.row = parsed;
  } else if (row !== undefined) return null;
  if (sessionId !== undefined) req.sessionId = sessionId;
  if (projectId !== undefined) req.projectId = projectId;
  return req;
}

/** Строки окна согласия (FR-22015, §8): кнопка по умолчанию и по Esc - «Отмена». */
export function consentDialog(info: ConsentInfo): { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number } {
  return {
    message: 'Выполнить команду?',
    detail: [
      `Команда: ${info.template}`,
      `Будет выполнено: ${info.shown}`,
      `Каталог: ${info.cwd}`,
      `Режим: ${info.mode === 'terminal' ? 'В окне терминала' : 'В фоне'}`,
      '',
      'Команда выполнится с правами вашего пользователя и может изменить или удалить ваши данные. Запускайте только команду, которой доверяете.',
    ].join('\n'),
    buttons: ['Отмена', 'Выполнить'],
    defaultId: 0,
    cancelId: 0,
  };
}

/** Текст уходит без Enter, если запись без Enter или текст начинается с «/» либо «#» (FR-22019). */
const sendsWithEnter = (rec: ActionRecord): boolean => rec.submit && !/^[/#]/.test(rec.text);

const recordKey = (rec: ActionRecord): string => `${rec.place}\n${rec.label}`;

interface Plan { template: string; shell: string; script: string; args: string[]; shown: string; cwd: string; mode: RunMode }
type Found = { rec: ActionRecord; ctx: ValueCtx } | { refuse: string };

export function createActionRunner(deps: RunnerDeps): { run(req: unknown): Promise<RunOutcome>; firstMessage(projectId: string, start: { label: string; row: RowRef }): Promise<string> } {
  // Запись в работе: от проверок до запуска; 'consent' - открыто её окно согласия (цель п.7.5, п.7.31).
  const inFlight = new Map<string, 'check' | 'consent'>();

  async function lookup(req: RunRequest): Promise<Found> {
    const rec = findRecord(deps.view(), req.place, req.label);
    if (!rec) return { refuse: MISSING_RECORD };
    // Место и строка - из запроса, а не из того, что вернул ctx.
    const ctx: ValueCtx = { ...(await deps.ctx(req)), place: req.place, row: req.row };
    if (req.row) {
      if (!applicable(rec, { kind: req.row.kind, name: treeValues(req.row).name })) return { refuse: 'пункт не подходит этой строке' };
      const why = await checkRowPath(req.row, ctx.roots, ctx.session?.remote === true, deps.ports, ctx.session?.cwd);
      if (why) return { refuse: why };
    }
    return { rec, ctx };
  }

  /** Отказы консольной команды до окна согласия в порядке FR-22014; {pr} - после проверок без сети (цель п.7.31). */
  async function plan(rec: ActionRecord, ctx: ValueCtx): Promise<Plan | { refuse: string }> {
    if (ctx.session?.remote) return { refuse: REMOTE_CONSOLE };
    if (rec.place === 'bar' && !ctx.session) return { refuse: 'нет открытой сессии' };
    const names = placeholdersIn(rec.text, rec.place);
    const quoting = shellTemplateIssues(rec.text, names)[0];
    if (quoting) return { refuse: quoting };
    const offline = await resolveValues(names, ctx, deps.ports, true);
    if ('refuse' in offline) return offline;
    if (deps.platform !== 'linux' && deps.platform !== 'darwin') return { refuse: NO_PLATFORM };
    const env = deps.env();
    // Перечень оболочек не семейства sh - тот же, что у «Запустить в терминале»: его отказ на darwin зависит только от SHELL.
    const shell = deps.shell ? deps.shell() : loginShell('/bin/sh');
    if ('error' in terminalLaunch('darwin', { SHELL: shell }, '/', [])) return { refuse: `${NOT_SH}: ${path.basename(shell)}` };
    const mode: RunMode = rec.mode ?? 'terminal';
    if (mode === 'terminal' && deps.platform === 'linux' && findTerminal(env, deps.isExec) === null) return { refuse: noTerminalMessage(env) };
    // Полоса - cwd сессии по хукам, у завершённой - последний известный (цель п.7.9); дерево - корень строки (п.7.3).
    const cwd = rec.place === 'tree' ? ctx.row?.root ?? null : ctx.session?.cwd ?? null;
    if (!cwd || !(await deps.dirExists(cwd))) return { refuse: NO_DIR };
    let values = offline.values;
    if (names.includes('pr')) {
      const online = await resolveValues(['pr'], ctx, deps.ports, false);
      if ('refuse' in online) return online;
      values = { ...values, ...online.values };
    }
    const script = toShellScript(rec.text, values, names);
    if ('refuse' in script) return script;
    return { template: rec.text, shell, script: script.script, args: script.args, shown: shownCommand(rec.text, values, names), cwd, mode };
  }

  async function launch(rec: ActionRecord, p: Plan): Promise<RunOutcome> {
    if (p.mode === 'terminal') {
      const r = await deps.terminal([p.shell, '-lc', p.script, 'cyborg-action', ...p.args], p.cwd);
      return r.error ? { refuse: r.error } : { started: 'terminal' };
    }
    // Повтор - та же запись, та же подставленная команда и тот же каталог (цель п.6.7).
    const key = JSON.stringify([rec.place, rec.label, p.shown, p.cwd]);
    const r = deps.jobs.start({ key, label: rec.label, argv: jobArgv(p.shell, p.script, p.args), cwd: p.cwd, env: deps.jobEnv() });
    return 'busy' in r ? { refuse: BUSY, job: r.busy } : { started: 'job', id: r.id };
  }

  async function runConsole(req: RunRequest, rec: ActionRecord, ctx: ValueCtx): Promise<RunOutcome> {
    const key = recordKey(rec);
    const busy = inFlight.get(key);
    if (busy) {
      if (busy === 'consent') deps.focusConsent?.(key);
      return { cancelled: true };
    }
    inFlight.set(key, 'check');
    try {
      const first = await plan(rec, ctx);
      if ('refuse' in first) return first;
      if (deps.approvals.has(first.template)) return await launch(rec, first);
      inFlight.set(key, 'consent');
      const agreed = await deps.confirm({ key, template: first.template, shown: first.shown, cwd: first.cwd, mode: first.mode });
      if (!agreed) return { cancelled: true };
      inFlight.set(key, 'check');
      // После «Выполнить» запись и значения - заново (D-38); каталог сверяется тоже (цель п.7.32), режим - действующий.
      const again = await lookup(req);
      if ('refuse' in again) return { refuse: again.refuse === MISSING_RECORD ? COMMAND_CHANGED : again.refuse };
      if (again.rec.kind !== 'console') return { refuse: COMMAND_CHANGED };
      const second = await plan(again.rec, again.ctx);
      if ('refuse' in second) return second;
      if (second.template !== first.template || second.shown !== first.shown || second.cwd !== first.cwd) return { refuse: COMMAND_CHANGED };
      if (!deps.approvals.approve([second.template])) deps.notify?.(APPROVAL_NOT_SAVED);
      return await launch(again.rec, second);
    } finally {
      inFlight.delete(key);
    }
  }

  async function runAgent(rec: ActionRecord, ctx: ValueCtx): Promise<RunOutcome> {
    const why = await staticReason(rec, ctx, deps.ports);
    if (why) return { refuse: why };
    // Дерево проекта без сессии открывает новую сессию через session:create (firstMessage).
    if (!ctx.session) return { refuse: 'нет открытой сессии' };
    const values = await resolveValues(placeholdersIn(rec.text, rec.place), ctx, deps.ports, false);
    if ('refuse' in values) return values;
    const text = agentText(rec, values.values);
    const guard = guardModeSign(text, rec, sendsWithEnter(rec));
    if ('refuse' in guard) return guard;
    const unsafe = shellBranchProblem(text, values.values.branch);
    return unsafe ? { refuse: unsafe } : { agent: { text, ...guard } };
  }

  return {
    async run(raw: unknown): Promise<RunOutcome> {
      const req = validateRunRequest(raw);
      if (!req) return { refuse: BAD_REQUEST };
      const found = await lookup(req);
      if ('refuse' in found) return found;
      const { rec, ctx } = found;
      if (rec.kind === 'builtin') return { refuse: 'встроенный пункт исполняет окно Cyborg' };
      return rec.kind === 'console' ? runConsole(req, rec, ctx) : runAgent(rec, ctx);
    },

    async firstMessage(projectId: string, start: { label: string; row: RowRef }): Promise<string> {
      if (!isPlain(start) || Object.keys(start).some((k) => k !== 'label' && k !== 'row')) throw new Error(BAD_REQUEST);
      const req = validateRunRequest({ place: 'tree', label: start.label, row: start.row, projectId });
      if (!req) throw new Error(BAD_REQUEST);
      const found = await lookup(req);
      if ('refuse' in found) throw new Error(found.refuse);
      const { rec } = found;
      if (rec.kind !== 'agent') throw new Error('новую сессию открывает только текст агенту');
      if (!sendsWithEnter(rec)) throw new Error(NO_ENTER);
      // Сессии ещё нет: {task} и {pr} сессии ей не принадлежат.
      const ctx: ValueCtx = { ...found.ctx, session: undefined };
      const why = await staticReason(rec, ctx, deps.ports);
      if (why) throw new Error(why);
      const values = await resolveValues(placeholdersIn(rec.text, rec.place), ctx, deps.ports, false);
      if ('refuse' in values) throw new Error(values.refuse);
      const text = agentText(rec, values.values);
      if (text.trim().startsWith('-')) throw new Error(DASH_FIRST);
      const guard = guardModeSign(text, rec, true);
      if ('refuse' in guard) throw new Error(guard.refuse);
      // Первое сообщение уходит сразу: где Enter не положен, нужна открытая сессия.
      if (!guard.submit) throw new Error(NO_ENTER);
      const unsafe = shellBranchProblem(text, values.values.branch);
      if (unsafe) throw new Error(unsafe);
      return text;
    },
  };
}
