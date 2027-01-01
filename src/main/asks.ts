import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createEventsFile } from './events-store.ts';
import type { SessionEvent } from './session-state.ts';

/** Хук ждёт меньше своего срока (ASK_HOOK_TIMEOUT_S): закрывает ожидание Cyborg, а не Claude Code. */
export const ASK_HOLD_MS = 7_100_000;
const CONFIRM_MS = 10_000;
const MAX_HELD = 20;

export const QUESTION_TOOL = 'AskUserQuestion';
const PLAN_TOOL = 'ExitPlanMode';

/** Запрос, который сессия показала в терминале и который можно решить и извне. */
export interface Ask {
  id: string;
  session: number;
  tool: string;
  input: Record<string, unknown>;
  cwd: string;
  /** Субагент; '' - главная модель. */
  agent: string;
}

/** answers - текст вопроса и ответ на него. */
export type AskAnswer = { kind: 'allow' } | { kind: 'deny' } | { kind: 'answers'; answers: Record<string, string> };

/** terminal - решено в терминале, keys - человек отвечает в терминале, released - ждать больше нельзя, вопрос остался в терминале, gone - сессии нет. */
export type AskEnd = 'terminal' | 'keys' | 'released' | 'gone';
export type AskResult = 'accepted' | 'late' | 'unconfirmed';

export interface AskListener {
  /** false - этот запрос решается только в окне. */
  open(ask: Ask): boolean;
  closed(ask: Ask, end: AskEnd): void;
  /** Запрос, который извне не решают: почему сессия ждёт окна. */
  windowOnly(session: number, label: string): void;
}

export interface Held {
  output: unknown;
  /** Ответ ушёл хуку; false - хук к этому времени завершён. */
  delivered(ok: boolean): void;
}

interface Entry {
  ask: Ask;
  end(held: Held | null): void;
  timer: NodeJS.Timeout;
}

interface Confirming {
  ask: Ask;
  settle(result: AskResult): void;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v) => (isObject(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

const questionsOf = (input: unknown): string => stable(isObject(input) && Array.isArray(input.questions) ? input.questions.map((q) => (isObject(q) ? q.question : null)) : null);

/** Номера вызова у запроса нет: он узнаётся по имени и аргументам, а вопрос - по своему тексту, ответы к нему добавляет Claude Code. */
const isSameCall = (ask: Ask, event: SessionEvent): boolean => {
  if (ask.tool !== event.tool_name || ask.agent !== (event.agent_id ?? '')) return false;
  return ask.tool === QUESTION_TOOL ? questionsOf(ask.input) === questionsOf(event.tool_input) : stable(ask.input) === stable(event.tool_input);
};

/** Субагенты одной сессии: пока хук ждёт, диалог фонового в терминале не виден. */
class Agents {
  private readonly calls = new Map<string, string>();
  private readonly background = new Set<string>();
  private detached = false;

  note(event: SessionEvent): string | null {
    const name = event.hook_event_name;
    const owner = event.agent_id ?? '';
    if (event.tool_name === 'Workflow' && name === 'PreToolUse') this.detached = true;
    if ((event.tool_name === 'Agent' || event.tool_name === 'Task') && event.tool_use_id) {
      if (name === 'PreToolUse') this.calls.set(event.tool_use_id, owner);
      else {
        this.calls.delete(event.tool_use_id);
        const id = isObject(event.tool_response) ? event.tool_response.agentId : undefined;
        if (typeof id === 'string') {
          this.background.add(id);
          return id;
        }
      }
    }
    if (name === 'Stop' || name === 'SubagentStop') for (const [call, of] of this.calls) if (of === owner) this.calls.delete(call);
    return null;
  }

  /** Вызов агента вернулся - агент фоновый: дождавшийся своего ответа больше не работает. */
  inForeground(agent: string): boolean {
    if (this.detached || this.background.has(agent)) return false;
    return [...this.calls.values()].some((owner) => owner === '' || !this.background.has(owner));
  }
}

/** Нажатие, которое могло решить диалог терминала: не стрелка, не движение мыши и не ответ самого терминала. */
export function isDecisive(data: string): boolean {
  if (/\x1b\[<0;\d+;\d+M/.test(data)) return true;
  const rest = data.replace(/\x1b\[<[\d;]+[Mm]|\x1b\[M[\s\S]{3}|\x1b\][\s\S]*?(?:\x07|\x1b\\)|\x1b[P_][\s\S]*?\x1b\\|\x1b\[[\d;:?>=$]*[A-Za-z~]|\x1bO[A-Za-z]/g, '');
  return rest !== '';
}

export interface AskDeps {
  /** Дочитать события сессии: решение о фоновом субагенте зависит от последних. */
  sync(session: number): void;
  /** Запрос решён извне: сессия снова работает. */
  answered(session: number): void;
  /** Файл-признак для хука: без него хук не запускает ничего. */
  flag?: string;
  holdMs?: number;
  confirmMs?: number;
}

/** Ожидающие хуки PermissionRequest: терминал и внешний ответ равноправны, решает первый. */
export class AskDesk {
  private readonly entries = new Map<string, Entry>();
  private readonly confirming = new Set<Confirming>();
  private readonly agents = new Map<number, Agents>();
  private listener: AskListener | null = null;

  constructor(private readonly deps: AskDeps) {}

  /** null - отвечать извне некому: ожидающие хуки отпускаются, вопросы остаются в терминале. */
  listen(listener: AskListener | null): void {
    if (this.listener) for (const { ask } of [...this.entries.values()]) this.close(ask.id, 'released');
    this.listener = listener;
    if (!this.deps.flag) return;
    if (listener) createEventsFile(this.deps.flag);
    else fs.rmSync(this.deps.flag, { force: true });
  }

  private agentsOf(session: number): Agents {
    let agents = this.agents.get(session);
    if (!agents) this.agents.set(session, (agents = new Agents()));
    return agents;
  }

  /** Вход хука; null - решения нет, диалог остаётся терминалу. */
  hold(session: number, body: unknown, signal: AbortSignal): Promise<Held | null> {
    if (!this.listener || !isObject(body) || typeof body.tool_name !== 'string' || !isObject(body.tool_input)) return Promise.resolve(null);
    this.deps.sync(session);
    const agent = typeof body.agent_id === 'string' ? body.agent_id : '';
    const ask: Ask = { id: randomUUID(), session, tool: body.tool_name, input: body.tool_input, cwd: typeof body.cwd === 'string' ? body.cwd : '', agent };
    const label = ask.tool === PLAN_TOOL ? 'План ждёт одобрения' : agent && !this.agentsOf(session).inForeground(agent) ? 'Фоновый агент просит разрешение' : null;
    if (label) this.listener.windowOnly(session, label);
    if (label || signal.aborted || [...this.entries.values()].filter((e) => e.ask.session === session).length >= MAX_HELD) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.close(ask.id, 'released'), this.deps.holdMs ?? ASK_HOLD_MS);
      timer.unref?.();
      this.entries.set(ask.id, { ask, end: resolve, timer });
      signal.addEventListener('abort', () => this.close(ask.id, 'terminal'), { once: true });
      if (!this.listener?.open(ask)) this.take(ask.id)?.end(null);
    });
  }

  private take(id: string): Entry | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    clearTimeout(entry.timer);
    this.entries.delete(id);
    return entry;
  }

  private close(id: string, end: AskEnd): void {
    const entry = this.take(id);
    if (!entry) return;
    entry.end(null);
    this.listener?.closed(entry.ask, end);
  }

  /** Отпустить хук без решения: запрос остаётся терминалу. */
  release(id: string): void {
    this.take(id)?.end(null);
  }

  /** accepted - сессия приняла, late - решено раньше, unconfirmed - ответ отдан, но сессия его не подтвердила. */
  answer(id: string, answer: AskAnswer): Promise<AskResult> {
    const entry = this.take(id);
    if (!entry) return Promise.resolve('late');
    const { ask } = entry;
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      const waiting: Confirming = {
        ask,
        settle: (result) => {
          clearTimeout(timer);
          this.confirming.delete(waiting);
          if (result === 'accepted' && ![...this.entries.values()].some((e) => e.ask.session === ask.session)) this.deps.answered(ask.session);
          resolve(result);
        },
      };
      this.confirming.add(waiting);
      entry.end({
        output: outputOf(ask, answer),
        delivered: (ok) => {
          if (!this.confirming.has(waiting)) return;
          if (!ok) return waiting.settle('late');
          // Разрешённая команда может работать долго, а её PostToolUse придёт в конце: нажатие в терминале снимает ожидание раньше.
          if (ask.tool !== QUESTION_TOOL) return waiting.settle('accepted');
          timer = setTimeout(() => waiting.settle('unconfirmed'), this.deps.confirmMs ?? CONFIRM_MS);
        },
      });
    });
  }

  event(session: number, event: SessionEvent): void {
    const name = event.hook_event_name;
    const detached = this.agentsOf(session).note(event);
    const own = (ask: Ask): boolean => ask.session === session;
    if (name === 'PostToolUse' || name === 'PostToolUseFailure') {
      const answered = [...this.confirming].find((c) => own(c.ask) && isSameCall(c.ask, event));
      if (answered) answered.settle('accepted');
      else {
        const entry = [...this.entries.values()].find((e) => own(e.ask) && isSameCall(e.ask, event));
        if (entry) this.close(entry.ask.id, 'terminal');
      }
    }
    for (const { ask } of [...this.entries.values()].filter((e) => own(e.ask))) {
      if (detached && ask.agent === detached) this.close(ask.id, 'released');
      else if (name === 'Stop' || name === 'SessionStart' || (name === 'SubagentStop' && ask.agent && ask.agent === event.agent_id)) this.close(ask.id, 'terminal');
    }
  }

  /** Ввод человека в терминал: разрешение, решённое там, до конца команды ничем себя не выдаёт. */
  keys(session: unknown, data: unknown): void {
    if (typeof data !== 'string' || !this.entries.size || !isDecisive(data)) return;
    for (const { ask } of [...this.entries.values()]) if (ask.session === session && ask.tool !== QUESTION_TOOL) this.close(ask.id, 'keys');
  }

  drop(session: number): void {
    for (const { ask } of [...this.entries.values()]) if (ask.session === session) this.close(ask.id, 'gone');
    for (const waiting of [...this.confirming]) if (waiting.ask.session === session) waiting.settle('unconfirmed');
    this.agents.delete(session);
  }
}

function outputOf(ask: Ask, answer: AskAnswer): unknown {
  const decision =
    answer.kind === 'deny'
      ? { behavior: 'deny', message: 'Человек отклонил запрос из Telegram' }
      : answer.kind === 'allow'
        ? { behavior: 'allow' }
        : { behavior: 'allow', updatedInput: { ...ask.input, answers: answer.answers } };
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
}
