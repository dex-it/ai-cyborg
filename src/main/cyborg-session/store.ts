import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CYBORG_MODELS, type CyborgAction, type CyborgModel } from '../../shared/cyborg.ts';
import { writeJsonAtomic } from '../jsonfile.ts';

export const ACTIONS_MAX = 200;

/** Накопленное без сообщения человека: переживает перезапуск вместе с разговором. */
export interface Unattended {
  streak: number;
  /** В разговоре есть текст удалённой вкладки. */
  remote: boolean;
  /** В разговоре есть тексты MR, задач или кнопок проекта. */
  foreign: boolean;
  /** Одна вкладка уже закрыта без карточки. */
  closed: boolean;
}

export const ATTENDED: Unattended = { streak: 0, remote: false, foreign: false, closed: false };

export interface CyborgState {
  enabled: boolean;
  model: CyborgModel;
  /** Номер разговора Claude Code; null - следующий запуск начнёт новый. */
  sid: string | null;
  /** Проект, с которым работает человек (id): переживает новый разговор. */
  project: string | null;
  since: Unattended;
}

export const DEFAULTS: CyborgState = { enabled: true, model: 'opus', sid: null, project: null, since: ATTENDED };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isModel = (v: unknown): v is CyborgModel => CYBORG_MODELS.includes(v as CyborgModel);

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// Накопленное не прочиталось, а разговор продолжается: что в нём было, неизвестно.
function parseSince(v: unknown, sid: unknown): Unattended {
  if (!isObject(v)) return sid ? { ...ATTENDED, remote: true, foreign: true, closed: true } : ATTENDED;
  return { streak: Number.isInteger(v.streak) ? Math.max(0, v.streak as number) : 0, remote: v.remote !== false, foreign: v.foreign !== undefined && v.foreign !== false, closed: v.closed !== false };
}

function parseAction(v: unknown): CyborgAction | null {
  if (!isObject(v) || typeof v.at !== 'number' || typeof v.what !== 'string' || typeof v.origin !== 'string') return null;
  const outcome = v.outcome === 'failed' || v.outcome === 'declined' ? v.outcome : 'done';
  return { at: v.at, what: v.what, origin: v.origin, outcome, ...(typeof v.reason === 'string' ? { reason: v.reason } : {}), ...(typeof v.text === 'string' ? { text: v.text } : {}) };
}

/** Настройки, разговор и журнал действий сессии Cyborg одного воркспейса. */
export class CyborgStore {
  readonly dir: string;
  /** Один на все воркспейсы: о доверии к нему Claude Code спросит один раз. */
  readonly cwd: string;
  state: CyborgState;
  readonly actions: CyborgAction[];

  constructor(root: string, workspace: string) {
    this.dir = path.join(root, createHash('sha256').update(workspace).digest('hex').slice(0, 12));
    this.cwd = path.join(root, 'work');
    for (const dir of [this.dir, this.cwd]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const state = readJson(path.join(this.dir, 'state.json'));
    this.state = isObject(state)
      ? { enabled: state.enabled === true, model: isModel(state.model) ? state.model : DEFAULTS.model, sid: typeof state.sid === 'string' && /^[\w-]{1,100}$/.test(state.sid) ? state.sid : null, project: typeof state.project === 'string' ? state.project : null, since: parseSince(state.since, state.sid) }
      : { ...DEFAULTS };
    const actions = readJson(path.join(this.dir, 'actions.json'));
    this.actions = Array.isArray(actions) ? actions.map(parseAction).filter((a) => a !== null).slice(-ACTIONS_MAX) : [];
  }

  update(change: Partial<CyborgState>): void {
    this.state = { ...this.state, ...change };
    writeJsonAtomic(path.join(this.dir, 'state.json'), this.state, 0o600);
  }

  append(action: CyborgAction): void {
    this.actions.push(action);
    if (this.actions.length > ACTIONS_MAX) this.actions.splice(0, this.actions.length - ACTIONS_MAX);
    writeJsonAtomic(path.join(this.dir, 'actions.json'), this.actions, 0o600);
  }
}
