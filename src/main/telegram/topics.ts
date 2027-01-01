import { createHash } from 'node:crypto';
import path from 'node:path';
import type { SessionInfo } from '../sessions.ts';
import { workspaceDisplayName } from '../workspaces.ts';
import { isTopicGone, type Body, type Chat, type PostOptions } from './chat.ts';
import type { Key } from './buttons.ts';
import type { Boot, BotPorts } from './ports.ts';
import type { TelegramData, Topic } from './store.ts';

const TITLE_MAX = 128;
const MARKS = { done: '✓ ', paused: '⏸ ' };
const MARK_MAX = 2;
type Mark = keyof typeof MARKS;

const printOf = (info: SessionInfo): string => createHash('sha256').update(`${info.state}\n${info.lastAnswer ?? ''}`).digest('base64url').slice(0, 16);

export const DELETE_PREFIX = 'rm:';
const deleteKey = (topic: Topic): Key => ({ text: 'Удалить тему', data: `${DELETE_PREFIX}${topic.thread}` });

/** Темы чата: одна на вкладку, создаётся к первому сообщению о ней. */
export class Topics {
  private readonly keys = new Map<number, string>();

  constructor(
    private readonly chat: Chat,
    private readonly data: TelegramData,
    private readonly save: () => void,
    private readonly ports: BotPorts,
    private readonly boot: Boot,
    private readonly workspace: string,
  ) {}

  /** Ключ запоминается: после выхода удалённой сессии её номера на хосте уже не узнать. */
  keyOf(info: SessionInfo): string {
    let key = this.keys.get(info.id);
    if (!key) {
      const sid = info.host ? this.ports.remoteSid(info.id) : null;
      key = sid ? `remote:${info.host}:${sid}` : `local:${this.boot.id}:${info.id}`;
      this.keys.set(info.id, key);
    }
    return key;
  }

  byThread(thread: number): Topic | undefined {
    return this.data.topics.find((t) => t.thread === thread);
  }

  of(id: number): Topic | undefined {
    const key = this.keys.get(id) ?? `local:${this.boot.id}:${id}`;
    return this.data.topics.find((t) => t.key === key);
  }

  /** Живая вкладка темы; строка - почему писать некуда. */
  sessionOf(topic: Topic): SessionInfo | string {
    const info = this.ports.sessions.all().find((s) => this.keyOf(s) === topic.key);
    if (info) return info;
    if (!this.elsewhere(topic)) return 'вкладка закрыта';
    return `сессия в другом окне Cyborg${topic.workspace && topic.workspace !== this.workspace ? `, воркспейс «${workspaceDisplayName(topic.workspace)}»: перейти к нему - /workspaces` : ''}`;
  }

  private elsewhere(topic: Topic): boolean {
    return topic.pid !== undefined && topic.pid !== this.boot.pid && (topic.at ?? 0) > this.ports.bootedAt() && this.ports.isAlive(topic.pid);
  }

  titleOf(info: SessionInfo): string {
    const title = [`CC${info.id}`, this.ports.projectName(info.project), info.ref ?? path.basename(info.dirs[0] ?? '')].filter(Boolean).join(' · ');
    return title.replace(/\s+/g, ' ').slice(0, TITLE_MAX - MARK_MAX);
  }

  private home(): Pick<Topic, 'pid' | 'at' | 'workspace'> {
    return { pid: this.boot.pid, at: Date.now(), workspace: this.workspace };
  }

  private async ensure(info: SessionInfo): Promise<Topic> {
    const key = this.keyOf(info);
    const title = this.titleOf(info);
    const known = this.data.topics.find((t) => t.key === key);
    if (known) {
      Object.assign(known, this.home());
      if (info.state !== 'exited' && (known.closed || known.paused || known.title !== title)) await this.retitle(known, title);
      return known;
    }
    const { message_thread_id: thread } = await this.chat.api.call<{ message_thread_id: number }>('createForumTopic', { chat_id: this.chat.id, name: title });
    const topic: Topic = { thread, key, title, ...this.home() };
    this.data.topics.push(topic);
    this.save();
    return topic;
  }

  /** Действие в теме вкладки внутри отправки; удалённая в Telegram тема заводится заново. */
  private async within<T>(info: SessionInfo, action: (topic: Topic) => Promise<T>): Promise<T> {
    for (let again = false; ; again = true) {
      let topic: Topic | undefined;
      try {
        topic = await this.ensure(info);
        return await action(topic);
      } catch (error) {
        if (again || !isTopicGone(error)) throw error;
        this.forget(topic ?? this.data.topics.find((t) => t.key === this.keyOf(info)));
      }
    }
  }

  post(info: SessionInfo, body: Body, options?: PostOptions): Promise<{ thread: number; message: number }> {
    return this.within(info, async (topic) => {
      const message = await this.chat.post(topic.thread, body, options);
      topic.shown = printOf(this.ports.sessions.info(info.id) ?? info);
      this.save();
      return { thread: topic.thread, message };
    });
  }

  /** Человек уже видел в теме нынешнее состояние вкладки. */
  isShown(info: SessionInfo): boolean {
    return this.of(info.id)?.shown === printOf(info);
  }

  /** Тема вкладки, заведённая по просьбе человека. */
  open(info: SessionInfo): Promise<Topic | undefined> {
    return this.chat.sender.send(() => this.within(info, async (topic) => topic));
  }

  private async retitle(topic: Topic, title: string, mark?: Mark): Promise<void> {
    await this.chat.api.call('editForumTopic', { chat_id: this.chat.id, message_thread_id: topic.thread, name: mark ? MARKS[mark] + title : title }).catch((error) => {
      if (!/not.?modified/i.test(String(error?.message))) throw error;
    });
    topic.title = title;
    topic.closed = mark === 'done';
    topic.paused = mark === 'paused';
    this.save();
  }

  forget(topic: Topic | undefined): void {
    if (!topic) return;
    this.data.topics = this.data.topics.filter((t) => t !== topic);
    this.save();
  }

  rename(id: number): void {
    const topic = this.of(id);
    const info = this.ports.sessions.info(id);
    if (!topic || topic.closed || !info || topic.title === this.titleOf(info)) return;
    void this.chat.sender
      .send(() => this.retitle(topic, this.titleOf(info)), { key: `title:${topic.key}`, valid: () => !topic.closed })
      .catch((error) => isTopicGone(error) && this.forget(topic));
  }

  /** Вкладки больше нет: слово об этом, отметка в названии и предложение удалить тему. */
  close(topic: Topic, body: Body, rows: Key[][] = []): void {
    if (topic.closed) return;
    topic.closed = true;
    this.save();
    void this.chat.sender
      .send(() => this.retitle(topic, topic.title, 'done'), { key: `title:${topic.key}` })
      .then(() => this.chat.sender.send(() => this.chat.post(topic.thread, body, { rows: [...rows, [deleteKey(topic)]], silent: true })))
      .catch((error) => isTopicGone(error) && this.forget(topic));
  }

  closeOrphans(): void {
    for (const topic of [...this.data.topics]) {
      if (topic.closed || topic.key.startsWith('remote:')) continue;
      const session = this.sessionOf(topic);
      if (session === 'вкладка закрыта') this.close(topic, { note: 'Вкладка закрыта: Cyborg завершал работу' });
    }
  }

  /** Темы вкладок, у которых сейчас отвечает не их воркспейс. */
  get paused(): Topic[] {
    return this.data.topics.filter((t) => t.paused);
  }

  /** Отвечает этот воркспейс: темы остальных отмечаются, свои живут дальше. */
  pauseOthers(): void {
    for (const topic of this.data.topics) {
      if (topic.closed || topic.paused || typeof this.sessionOf(topic) !== 'string') continue;
      if (topic.workspace ? topic.workspace === this.workspace : !this.elsewhere(topic)) continue;
      void this.chat.sender
        .send(() => this.retitle(topic, topic.title, 'paused'), { key: `title:${topic.key}`, valid: () => !topic.closed })
        .catch((error) => isTopicGone(error) && this.forget(topic));
    }
  }

  /** Сколько тем других воркспейсов удалено; их вкладки работают, тема появится снова. */
  async removePaused(): Promise<number> {
    let removed = 0;
    for (const { thread } of this.paused) if ((await this.remove(thread)) === undefined) removed++;
    return removed;
  }

  /** Ответ на кнопку «Удалить тему». */
  async remove(thread: number): Promise<string | undefined> {
    const topic = this.byThread(thread);
    if (topic && !topic.closed && !topic.paused) return 'Вкладка снова открыта';
    await this.chat.sender.send(() => this.chat.api.call('deleteForumTopic', { chat_id: this.chat.id, message_thread_id: thread })).catch((error) => {
      if (!isTopicGone(error)) throw error;
    });
    this.forget(topic);
    return undefined;
  }
}
