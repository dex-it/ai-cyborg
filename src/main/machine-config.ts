import fs from 'node:fs';
import path from 'node:path';
import { keepCorruptCopy, writeJsonAtomic } from './jsonfile';

export const CONFIG_FILE = 'config.json';

export type MachineSection = 'commands' | 'actions' | 'prompts';

const LEGACY_FILES: Record<MachineSection, string> = { commands: 'commands.json', actions: 'actions.json', prompts: 'prompts.json' };
const WHAT: Record<MachineSection, string> = { commands: 'Файл общих кнопок', actions: 'Файл действий', prompts: 'Файл промптов' };
const SECTIONS: MachineSection[] = ['commands', 'actions', 'prompts'];

export interface SectionRead {
  /** Раздел как записан; нет раздела или файла - undefined. */
  raw: unknown;
  /** Файл есть, но не прочитан или не разобран: раздел не читается и не затирается. */
  problem?: string;
}

type ConfigRead = { kind: 'absent' } | { kind: 'ok'; data: Record<string, unknown> } | { kind: 'problem'; problem: string };

// Настройки машины: userData/config.json { version: 1, commands, actions, prompts }; пока его нет, раздел читается из прежнего файла, который запись не трогает.
export class MachineConfig {
  readonly file: string;
  private readonly copied = new Map<string, string>();

  constructor(
    readonly dir: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.file = path.join(dir, CONFIG_FILE);
  }

  read(section: MachineSection): SectionRead {
    const config = this.readConfig();
    if (config.kind === 'problem') return { raw: undefined, problem: config.problem };
    if (config.kind === 'ok') return { raw: config.data[section] };
    return this.readLegacy(section);
  }

  /** Заменяет разделы из patch (undefined убирает раздел), остальные берёт как прочитаны; негодный файл - исключение, ничего не пишется. */
  write(patch: Partial<Record<MachineSection, unknown>>): void {
    const current: Partial<Record<MachineSection, unknown>> = {};
    for (const section of SECTIONS) {
      const { raw, problem } = this.read(section);
      if (problem) throw new Error(`${problem}: исправьте его, кнопки записаны не были`);
      current[section] = raw;
    }
    const next = { ...current, ...patch };
    fs.mkdirSync(this.dir, { recursive: true });
    writeJsonAtomic(this.file, { version: 1, ...Object.fromEntries(SECTIONS.flatMap((s) => (next[s] === undefined ? [] : [[s, next[s]]]))) });
  }

  private readConfig(): ConfigRead {
    let raw: Buffer;
    try {
      raw = fs.readFileSync(this.file);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return { kind: 'absent' };
      return { kind: 'problem', problem: `Файл настроек ${this.file} не прочитан (${code ?? (error as Error).message})` };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch (error) {
      return { kind: 'problem', problem: `Файл настроек ${this.file} не разобран (${(error as Error).message})${this.keepCopy(this.file, raw)}` };
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { kind: 'problem', problem: `Файл настроек ${this.file}: нужен объект { "version": 1, ... }${this.keepCopy(this.file, raw)}` };
    }
    const data = parsed as Record<string, unknown>;
    if (data.version !== 1) return { kind: 'problem', problem: `Файл настроек ${this.file}: версия ${JSON.stringify(data.version)} не поддерживается, нужна 1` };
    return { kind: 'ok', data };
  }

  private readLegacy(section: MachineSection): SectionRead {
    const file = path.join(this.dir, LEGACY_FILES[section]);
    let raw: Buffer;
    try {
      raw = fs.readFileSync(file);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return { raw: undefined };
      return { raw: undefined, problem: `${WHAT[section]} ${file} не прочитан (${code ?? (error as Error).message})` };
    }
    try {
      return { raw: JSON.parse(raw.toString('utf8')) };
    } catch (error) {
      return { raw: undefined, problem: `${WHAT[section]} ${file} не разобран (${(error as Error).message})${section === 'actions' ? this.keepCopy(file, raw) : ''}` };
    }
  }

  // Те же байты - прежняя копия; сбой копии чтению не мешает.
  private keepCopy(file: string, raw: Buffer): string {
    const text = raw.toString('latin1');
    const known = this.copied.get(file);
    if (known !== undefined && known.startsWith(text + '\n')) return `; копия: ${known.slice(text.length + 1)}`;
    try {
      const copy = keepCorruptCopy(file, raw, this.now());
      this.copied.set(file, `${text}\n${copy}`);
      return `; копия: ${copy}`;
    } catch {
      return '';
    }
  }
}
