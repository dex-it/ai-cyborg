import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { writeJsonAtomic } from './jsonfile';

const LIMIT = 1000;
const SHA256 = /^[0-9a-f]{64}$/;

const digest = (template: string): string => createHash('sha256').update(template, 'utf8').digest('hex');

/** Ключ одобрения - sha256 точного текста (без нормализации): файл не хранит ни текста команд, ни значений подстановок. */
const keysOf = (data: unknown): string[] => {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return [];
  const { version, approved } = data as Record<string, unknown>;
  if (version !== 1 || typeof approved !== 'object' || approved === null || Array.isArray(approved)) return [];
  return Object.keys(approved).filter((key) => SHA256.test(key));
};

/** Одобренные тексты действий. Порядок ключей файла - очередь вытеснения: повтор одобрения переносит ключ в конец. */
export class ActionApprovals {
  constructor(readonly file: string, readonly limit = LIMIT) {}

  /** Файл читается при каждом вызове: переживает перезапуск и видит запись другого экземпляра; нечитаемый файл - пусто. */
  private read(): string[] {
    try {
      return keysOf(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch {
      return [];
    }
  }

  has(template: string): boolean {
    return this.read().includes(digest(template));
  }

  /** Сбой записи не бросает и не меняет файл: текст останется неодобренным, следующий запуск спросит снова. */
  approve(templates: readonly string[]): boolean {
    if (templates.length === 0) return true;
    const keys = this.read().filter((key) => !templates.some((t) => digest(t) === key));
    for (const template of templates) keys.push(digest(template));
    const kept = keys.slice(-this.limit);
    try {
      writeJsonAtomic(this.file, { version: 1, approved: Object.fromEntries(kept.map((key) => [key, 1])) });
      return true;
    } catch {
      return false;
    }
  }
}
