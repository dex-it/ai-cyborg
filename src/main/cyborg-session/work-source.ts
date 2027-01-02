import type { JiraService } from '../jira-service.ts';
import type { JiraIssue } from '../jira.ts';
import { mrUrl, validateSessionStart, type Mr, type MrIntent, type MrRef } from '../mrs.ts';
import type { MrsService } from '../mrs-service.ts';
import type { HandoffStart } from '../session-tools.ts';
import { fetchDescription } from '../task-details.ts';
import { taskUrl, type CliRunner, type SourceResult, type Task, type TrackerSettings, type TrackersService } from '../trackers.ts';
import type { WorkPort } from './ports.ts';

export interface WorkSourceDeps {
  ready(): Promise<unknown>;
  run: CliRunner;
  /** Свой у сессии Cyborg: общий с панелью вытеснял бы её выборку. */
  mrs: Pick<MrsService, 'listMrs' | 'details'>;
  trackers: Pick<TrackersService, 'list'>;
  jira: Pick<JiraService, 'list' | 'details'>;
  /** Jira включена в свойствах проекта. */
  hasJira(project: string): boolean;
  /** Промпты запуска файла воркспейса. */
  prompts(): unknown;
  open(project: string, repo: string, prompt: string, start: HandoffStart): Promise<number>;
  /** Живые вкладки и то, с чего они начаты. */
  tabs(): { id: number; task: string | null; mr: string | null }[];
}

const NO_TRACKERS = 'трекеры проекта выключены: GitHub, GitLab и Jira включаются в свойствах проекта';

const refOf = ({ kind, host, path, number }: MrRef): MrRef => ({ kind, host, path, number });
const sourceProblems = (sources: SourceResult[]): string[] => sources.flatMap((s) => (s.error || s.note ? [`${s.host}/${s.path}: ${s.error ?? s.note}`] : []));
const anyTracker = (enabled: TrackerSettings): boolean => enabled.github || enabled.gitlab;

/** MR и задачи для сессии Cyborg: только чтение трекеров и запуск вкладки по шаблону панели. */
export class WorkSource implements WorkPort {
  constructor(private readonly deps: WorkSourceDeps) {}

  async mrs(project: string, filter: 'mine' | 'all'): Promise<{ mrs: Mr[]; problems: string[] }> {
    await this.deps.ready();
    const list = await this.deps.mrs.listMrs(project, filter, []);
    if (list.error) throw new Error(list.error);
    if (!anyTracker(list.enabled)) return { mrs: [], problems: ['GitHub и GitLab в проекте выключены: включаются в свойствах проекта'] };
    const found = list.detailsId === null ? null : await this.deps.mrs.details(list.detailsId);
    const details = new Map(found?.details.map((d) => [d.key, d]));
    return { mrs: list.mrs.map((mr) => ({ ...mr, ...details.get(mr.key) })), problems: sourceProblems(list.sources) };
  }

  async tasks(project: string, mine: boolean): Promise<{ tasks: Task[]; issues: JiraIssue[]; problems: string[] }> {
    await this.deps.ready();
    const hasJira = this.deps.hasJira(project);
    const [list, jira] = await Promise.all([this.deps.trackers.list(project, mine, [], false), hasJira ? this.deps.jira.list(project, false) : null]);
    if (list.error) throw new Error(list.error);
    const problems = [...sourceProblems(list.sources), ...(jira?.error ? [`Jira: ${jira.error}`] : []), ...(jira?.notes ?? []).map((note) => `Jira: ${note}`)];
    if (!anyTracker(list.enabled) && !hasJira) problems.push(NO_TRACKERS);
    return { tasks: list.tasks, issues: jira?.issues ?? [], problems };
  }

  async read(project: string, start: HandoffStart): Promise<{ description: string; comments?: string[] }> {
    await this.deps.ready();
    if ('jira' in start) {
      const res = await this.deps.jira.details(project, start.jira.key);
      if ('error' in res) throw new Error(res.error);
      return { description: res.details.issue.description, comments: res.details.comments.map((c) => `${c.author}: ${c.text}`) };
    }
    const res = await ('mr' in start ? fetchDescription(this.deps.run, start.mr, 'mr') : fetchDescription(this.deps.run, start.task, 'task'));
    if ('error' in res) throw new Error(res.error);
    return res;
  }

  async start(project: string, repo: string, start: HandoffStart, intent?: MrIntent): Promise<number> {
    const safe = 'mr' in start ? { mr: refOf(start.mr), intent } : 'task' in start ? { task: refOf(start.task) } : { jira: { key: start.jira.key } };
    const prompt = validateSessionStart(safe, this.deps.prompts());
    if (!prompt) throw new Error('задание не составлено: ссылка не прошла проверку');
    return this.deps.open(project, repo, prompt, start);
  }

  tab(start: HandoffStart): number | null {
    const same = 'mr' in start ? { mr: mrUrl(start.mr) } : { task: 'task' in start ? taskUrl(start.task) : start.jira.key };
    return this.deps.tabs().find((t) => ('mr' in same ? t.mr === same.mr : t.task === same.task))?.id ?? null;
  }
}
