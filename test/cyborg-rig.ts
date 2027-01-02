import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import type { CyborgAction, CyborgCard, CyborgView } from '../src/shared/cyborg';
import type { CyborgDeps, CyborgTopic } from '../src/main/cyborg-session/ports';
import { CyborgService } from '../src/main/cyborg-session/service';
import type { CyborgProject } from '../src/main/cyborg-session/tools';
import { validateButtonCall } from '../src/shared/buttons';
import type { JiraIssue } from '../src/main/jira';
import type { Mr } from '../src/main/mrs';
import type { Task } from '../src/main/trackers';
import type { HumanMessage, HumanState } from '../src/main/human-message';
import type { SessionEvent } from '../src/main/session-state';
import type { LaunchSpec, SessionInfo } from '../src/main/sessions';
import { settle } from './telegram-rig';

/** Процесс сессии Cyborg без терминала: тест сам шлёт события хуков. */
export class FakeProcess {
  launched: LaunchSpec[] = [];
  said: { text: string; message: HumanMessage }[] = [];
  written: unknown[] = [];
  state: SessionInfo['state'] | null = null;
  kills = 0;
  info = (): SessionInfo | null => (this.state ? { id: 0, project: '', dirs: [], cwd: '/c', state: this.state, queued: 0 } : null);
  launch = (_id: number, spec: LaunchSpec): void => {
    this.launched.push(spec);
    this.state = 'starting';
  };
  sync = (): void => undefined;
  sayHuman = (_id: number, text: string, message: HumanMessage): void => void this.said.push({ text, message });
  write = (_id: number, data: unknown): void => void this.written.push(data);
  resize = (): void => undefined;
  kill = (): void => {
    this.kills++;
    this.state = null;
  };
  terminate = async (): Promise<void> => undefined;
}

export class FakeTopic implements CyborgTopic {
  human = 1;
  notes: string[] = [];
  answers: string[] = [];
  actions: CyborgAction[] = [];
  silent: (boolean | undefined)[] = [];
  cards: { card: CyborgCard; press(yes: boolean): string | undefined; outcome?: string }[] = [];
  typingNow = false;
  hidden = false;
  note(text: string): void {
    this.notes.push(text);
  }
  answer(text: string, options: { silent?: boolean } = {}): void {
    this.answers.push(text);
    this.silent.push(options.silent);
  }
  action(action: CyborgAction, { silent }: { silent: boolean }): void {
    this.actions.push(action);
    this.silent.push(silent);
  }
  card(card: CyborgCard, _options: unknown, press: (yes: boolean) => string | undefined): (outcome: string) => void {
    const shown: FakeTopic['cards'][number] = { card, press };
    this.cards.push(shown);
    return (outcome) => void (shown.outcome = outcome);
  }
  typing(on: boolean): void {
    this.typingNow = on;
  }
  reasonOnly(): boolean {
    return this.hidden;
  }
}

export interface CyborgRig {
  service: CyborgService;
  process: FakeProcess;
  topic: FakeTopic;
  deps: CyborgDeps;
  tabs: Map<number, SessionInfo>;
  /** Исполненное над вкладками. */
  done: string[];
  notices: string[];
  views: CyborgView[];
  out: string[];
  /** Запросы к трекерам. */
  asked: string[];
  /** Исполненное над кнопками и пунктами. */
  controls: string[];
  trackers: { projects: CyborgProject[]; mrs: Mr[]; tasks: Task[]; issues: JiraIssue[]; problems: string[]; description: string; tabs: Map<string, number> };
  env: { topic: boolean; away: boolean | null; focused: number | null; problem: string | null; workspace: string | null; left: string; now: number; openFails: string | null; refuses: string | null };
  tab(id: number, extra?: Partial<SessionInfo>): void;
  hook(name: string, extra?: Partial<SessionEvent>): void;
  /** Включена и ждёт сообщения. */
  boot(sid?: string): Promise<void>;
  /** Сообщение человека из темы, ход начат. */
  ask(text: string): Promise<HumanState[]>;
  /** Ход из окна. */
  type(text: string): void;
  answer(text?: string): Promise<void>;
  call(name: string, value?: object): Promise<string>;
  what(): string[];
}

export function cyborgRig(t: TestContext): CyborgRig {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-own-'));
  const proc = new FakeProcess();
  const topic = new FakeTopic();
  const tabs = new Map<number, SessionInfo>();
  const rig = {
    process: proc,
    topic,
    tabs,
    done: [] as string[],
    notices: [] as string[],
    views: [] as CyborgView[],
    out: [] as string[],
    asked: [] as string[],
    controls: [] as string[],
    trackers: {
      projects: [
        { id: 'p', name: 'Платежи', repos: ['/repo/api', '/repo/web'] },
        { id: 'q', name: 'Сайт', repos: ['/repo/site'] },
      ],
      mrs: [],
      tasks: [],
      issues: [],
      problems: [],
      description: 'описание',
      tabs: new Map(),
    } as CyborgRig['trackers'],
    env: { topic: true, away: true, focused: null, problem: null, workspace: '/w/main.cyws', left: '', now: 1_000_000, openFails: null, refuses: null } as CyborgRig['env'],
  };
  const deps: CyborgDeps = {
    root,
    process: proc,
    check: async () => rig.env.problem,
    tabs: {
      all: () => [...tabs.values()],
      info: (id) => tabs.get(id) ?? null,
      sync: () => undefined,
      say: async (id, text) => {
        rig.done.push(`say ${id}: ${text}`);
        return 'sent';
      },
      open: async (project, repo, prompt) => {
        if (rig.env.openFails) throw new Error(rig.env.openFails);
        rig.done.push(`open ${project} ${repo}: ${prompt}`);
        return 9;
      },
      close: async (id) => {
        rig.done.push(`close ${id}`);
        tabs.delete(id);
        return rig.env.left;
      },
    },
    work: {
      mrs: async (project, filter) => {
        rig.asked.push(`mrs ${project} ${filter}`);
        return { mrs: rig.trackers.mrs, problems: rig.trackers.problems };
      },
      tasks: async (project, mine) => {
        rig.asked.push(`tasks ${project} ${mine ? 'mine' : 'all'}`);
        return { tasks: rig.trackers.tasks, issues: rig.trackers.issues, problems: rig.trackers.problems };
      },
      read: async () => ({ description: rig.trackers.description }),
      start: async (project, repo, start, intent) => {
        if (rig.env.openFails && rig.done.length) throw new Error(rig.env.openFails);
        const { key } = 'mr' in start ? start.mr : 'task' in start ? start.task : start.jira;
        rig.done.push(`start ${project} ${repo} ${key}${intent ? ` ${intent}` : ''}`);
        return 20 + rig.done.length;
      },
      tab: (start) => ('mr' in start ? (rig.trackers.tabs.get(start.mr.key) ?? null) : null),
    },
    controls: {
      list: (project) => `набор ${project}`,
      check: (name, value) => {
        if (rig.env.refuses) throw new Error(rig.env.refuses);
        const call = validateButtonCall(name, value);
        if (typeof call === 'string') throw new Error(call);
        return call;
      },
      apply: (name, value, project) => {
        rig.controls.push(`${name} ${project ?? 'all'} ${JSON.stringify(value)}`);
        return 'Готово.';
      },
    },
    projects: () => rig.trackers.projects,
    workspace: () => (rig.env.workspace ? { file: rig.env.workspace, name: 'main' } : null),
    topic: () => (rig.env.topic ? topic : null),
    away: () => rig.env.away,
    focused: () => rig.env.focused,
    watched: () => false,
    notify: (title, body) => void rig.notices.push(`${title}: ${body}`),
    onView: (view) => void rig.views.push(view),
    onData: ({ data }) => void rig.out.push(data),
    now: () => rig.env.now,
  };
  const service = new CyborgService(deps);
  service.reload();
  const hook: CyborgRig['hook'] = (name, extra = {}) => {
    if (name === 'SessionStart' || name === 'Stop' || name === 'StopFailure') proc.state = 'waiting';
    if (name === 'UserPromptSubmit') proc.state = 'working';
    service.hook({ hook_event_name: name, ...extra } as SessionEvent);
  };
  const full: CyborgRig = {
    ...rig,
    env: rig.env,
    service,
    deps,
    tab: (id, extra = {}) => void tabs.set(id, { id, project: 'p', dirs: ['/repo/api'], cwd: '/repo/api', state: 'waiting', queued: 0, ...extra }),
    hook,
    boot: async (sid = 'sid-1') => {
      service.opened();
      await settle();
      hook('SessionStart', { session_id: sid });
      await settle();
    },
    ask: async (text) => {
      const states: HumanState[] = [];
      service.sayHuman(text, { onState: (state) => void states.push(state) });
      await settle();
      const handed = proc.said.at(-1);
      if (handed?.text === text) {
        hook('UserPromptSubmit', { prompt: text });
        handed.message.onState({ kind: 'sent' });
      }
      return states;
    },
    type: (text) => {
      service.write(`${text}\r`);
      hook('UserPromptSubmit', { prompt: text });
    },
    answer: async (text = '') => {
      hook('Stop', { last_assistant_message: text });
      await settle();
    },
    call: (name, value = {}) => service.call(0, name, value),
    what: () => service.view().actions.map((a) => a.what),
  };
  t.after(() => {
    service.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return full;
}
