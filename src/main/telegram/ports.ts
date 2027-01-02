import type { AskDesk } from '../asks.ts';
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
  asks: Pick<AskDesk, 'listen' | 'answer' | 'release'>;
  /** Распознавание голосовых. */
  speech: { problem(): string | null; hear(audio: Uint8Array, signal: AbortSignal): Promise<string> };
  projectName(id: string): string;
  /** Номер разговора удалённой вкладки на хосте; null - вкладка локальная. */
  remoteSid(id: number): string | null;
  /** Пауза перед словом об ожидании; не задана - обычная. */
  askGraceMs?: number;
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
