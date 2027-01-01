import type { HumanMessage } from '../human-message.ts';
import type { SessionInfo } from '../sessions.ts';

export interface BotSessions {
  info(id: number): SessionInfo | null;
  all(): SessionInfo[];
  sayHuman(id: number, text: string, message: HumanMessage): void;
  recallHuman(id: number, message: HumanMessage): boolean;
}

export interface BotPorts {
  sessions: BotSessions;
  projectName(id: string): string;
  /** Номер разговора удалённой вкладки на хосте; null - вкладка локальная. */
  remoteSid(id: number): string | null;
  /** true - человека нет за компьютером, null - система о простое не сообщает. */
  away(): boolean | null;
  isAlive(pid: number): boolean;
  /** Когда загружена система, мс. */
  bootedAt(): number;
}

/** Запуск Cyborg: номера вкладок после перезапуска повторяются. */
export interface Boot {
  id: string;
  pid: number;
}
