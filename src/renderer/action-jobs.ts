import type { JobView } from '../main/action-jobs';
import { el } from './dom';

// Уведомления фоновых команд: «Идёт» с «Остановить», итог с «Закрыть» (FR-22013, D-52).
export const FLASH_MS = 1500;

export interface JobsApi {
  actionJobs(): Promise<JobView[]>;
  stopAction(id: number): Promise<void>;
  closeAction(id: number): Promise<void>;
  onActionJobs(cb: (list: JobView[]) => void): unknown;
}

function notice(job: JobView, api: JobsApi): HTMLElement {
  const box = el('div', `action-job ${job.state}`);
  box.dataset.job = String(job.id);
  box.setAttribute('role', 'status');
  const head = el('div', 'action-job-head');
  head.append(el('span', 'action-job-title', job.title));
  const running = job.state === 'running';
  const button = el('button', 'action-job-button', running ? 'Остановить' : 'Закрыть') as HTMLButtonElement;
  button.type = 'button';
  button.addEventListener('click', () => {
    button.disabled = true;
    void (running ? api.stopAction(job.id) : api.closeAction(job.id)).catch(() => {
      button.disabled = false;
    });
  });
  head.append(button);
  box.append(head);
  if (!running) {
    const out = el('pre', 'action-job-lines');
    out.textContent = job.lines.join('\n');
    box.append(out);
  }
  return box;
}

/** Реестр живёт в главном процессе: окно после перезагрузки берёт его заново (ST-22005 AC-7). */
export function initJobNotices(host: HTMLElement, api: JobsApi): { reveal(id: number): void } {
  const nodes = new Map<number, HTMLElement>();
  let pushed = false;
  let pending: number | null = null;
  const render = (list: JobView[]): void => {
    nodes.clear();
    const boxes = list.map((job) => {
      const box = notice(job, api);
      nodes.set(job.id, box);
      return box;
    });
    host.replaceChildren(...boxes);
    if (pending !== null && nodes.has(pending)) reveal(pending);
  };
  // Подсветка без фокуса: ввод в терминал не перехватывается (цель п.7.23).
  const reveal = (id: number): void => {
    const box = nodes.get(id);
    if (!box) {
      pending = id;
      return;
    }
    pending = null;
    box.scrollIntoView?.({ block: 'nearest' });
    box.classList.add('flash');
    setTimeout(() => box.classList.remove('flash'), FLASH_MS);
  };
  api.onActionJobs((list) => {
    pushed = true;
    render(list);
  });
  void api.actionJobs().then((list) => {
    if (!pushed) render(list);
  }, () => undefined);
  return { reveal };
}
