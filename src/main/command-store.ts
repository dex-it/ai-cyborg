import type { MachineConfig } from './machine-config';

/** Общий набор кнопок команд: раздел commands настроек машины - массив кнопок того же вида, что слой проекта. */
export class CommandStore {
  constructor(private readonly config: MachineConfig) {}

  /** raw - раздел как записан (нет - undefined), problem - файл есть, но не прочитан или не JSON. */
  read(): { raw: unknown; problem?: string } {
    return this.config.read('commands');
  }

  /** Не прочитанный файл не затирается: в редакторе был встроенный набор вместо записанного. */
  saveCommands(commands: unknown[]): void {
    this.config.write({ commands });
  }
}
