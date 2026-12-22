import type { MachineConfig, SectionRead } from './machine-config';

export type PromptsRead = SectionRead;

/** Промпты кнопок запуска сессий: раздел prompts настроек машины, объект `{ "<id>": { "text", "description" } }`. */
export class PromptStore {
  constructor(private readonly config: MachineConfig) {}

  read(): PromptsRead {
    return this.config.read('prompts');
  }

  /** Для старта сессии: файл, который не прочитан, - ошибка, а не молчаливая замена встроенными промптами. */
  load(): unknown {
    const { raw, problem } = this.read();
    if (problem) throw new Error(`${problem}. Исправьте его или окно «Кнопки…».`);
    return raw;
  }

  savePrompts(prompts: Record<string, unknown>): void {
    this.config.write({ prompts });
  }
}
