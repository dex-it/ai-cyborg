// Хранилище слоёв действий фичи 22: свой файл слоя рядом с файлом воркспейса и userData/actions.json, запись пары файлов с откатом, сверка с диском.
import fs from 'node:fs';
import path from 'node:path';
import type { CommandStore } from './command-store';
import { canonicalJson, type ActionsConfig, type CommandEntry, type FileLayer } from './commands';
import { keepCorruptCopy } from './jsonfile';

/** Свой файл слоя воркспейса: «foo.cyborg.json» -> «foo.cyborg.actions.json»; прежняя сборка a23b7ca его не читает и не переписывает (ADR-1). */
export function actionsFileOf(workspaceFile: string): string {
  return workspaceFile.endsWith('.json') ? `${workspaceFile.slice(0, -'.json'.length)}.actions.json` : `${workspaceFile}.actions.json`;
}

export const GLOBAL_ACTIONS_FILE = 'actions.json';

/** Тексты обоих файлов слоя, как их прочитало окно: commands - канонический JSON массива кнопок слоя, actions - текст своего файла. */
export interface LayerSnapshot {
  commands: string;
  actions: string;
}

export interface ActionStoreDeps {
  userData: string;
  /** Файл открытого воркспейса либо userData/projects.json; null - воркспейс не открыт. */
  workspaceFile(): string | null;
  commands: CommandStore;
  projects: { loadCommands(): unknown; saveCommands(v: unknown): void };
  /** Шов теста. read: нет файла - null, прочие сбои - throw. */
  fs?: { read(f: string): string | null; writeAtomic(f: string, text: string): void; remove(f: string): void };
}

const CHANGED = 'Кнопки изменились на диске после открытия окна';

const realFs = {
  read(f: string): string | null {
    try {
      return fs.readFileSync(f, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  },
  writeAtomic(f: string, text: string): void {
    // pid в имени: два инстанса пишут общий userData/actions.json и не делят временный.
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, f);
  },
  remove(f: string): void {
    fs.rmSync(f, { force: true });
  },
};

const textOf = (value: unknown): string => (value === undefined ? '' : canonicalJson(value));

export class ActionStore {
  private readonly fs: NonNullable<ActionStoreDeps['fs']>;
  /** Текст испорченного файла, копия которого уже сделана: повторное чтение копий не плодит. */
  private readonly copied = new Map<string, string>();

  constructor(private readonly deps: ActionStoreDeps) {
    this.fs = deps.fs ?? realFs;
  }

  load(): ActionsConfig {
    const { raw, problem } = this.deps.commands.read();
    const global = this.readActions(this.globalFile());
    const own = this.workspaceActionsFile();
    const workspace = own === null ? { raw: undefined } : this.readActions(own);
    return {
      global: raw,
      ...(problem ? { globalProblem: problem } : {}),
      workspace: own === null ? undefined : this.deps.projects.loadCommands(),
      globalActions: global.raw,
      ...(global.problem ? { globalActionsProblem: global.problem } : {}),
      workspaceActions: workspace.raw,
      ...(workspace.problem ? { workspaceActionsProblem: workspace.problem } : {}),
    };
  }

  snapshot(layer: FileLayer): LayerSnapshot {
    const file = this.layerFile(layer);
    return { commands: textOf(this.layerCommands(layer)), actions: file === null ? '' : (this.readText(file) ?? '') };
  }

  /** Свой файл раньше commands: сбой второго возвращает свой к прежнему тексту (либо удаляет), и слой не остаётся наполовину новым. */
  saveLayer(layer: FileLayer, files: { commands: CommandEntry[]; actions: unknown }, base?: LayerSnapshot): void {
    const file = this.layerFile(layer);
    if (file === null) throw new Error('Воркспейс не открыт');
    if (layer === 'global') {
      const { problem } = this.deps.commands.read();
      if (problem) throw new Error(`${problem}: исправьте его, кнопки записаны не были`);
    }
    const before = this.readText(file);
    const { problem } = this.parseActions(file, before);
    if (problem) throw new Error(`${problem}: исправьте его, кнопки записаны не были`);
    if (base !== undefined) {
      const now = this.snapshot(layer);
      if (now.commands !== base.commands || now.actions !== base.actions) throw new Error(CHANGED);
    }
    const entries = (files.actions as { entries?: unknown } | null)?.entries;
    const empty = !Array.isArray(entries) || entries.length === 0;
    const writeOwn = !(empty && before === null);
    if (writeOwn) this.fs.writeAtomic(file, JSON.stringify(empty ? { version: 1, entries: [] } : files.actions, null, 2));
    try {
      if (layer === 'global') this.deps.commands.saveCommands(files.commands);
      else this.deps.projects.saveCommands(files.commands);
    } catch (error) {
      if (writeOwn) {
        try {
          if (before === null) this.fs.remove(file);
          else this.fs.writeAtomic(file, before);
        } catch (undo) {
          throw new Error(`${(error as Error).message}; файл ${file} не возвращён к прежнему (${(undo as Error).message})`);
        }
      }
      throw error;
    }
  }

  private globalFile(): string {
    return path.join(this.deps.userData, GLOBAL_ACTIONS_FILE);
  }

  private workspaceActionsFile(): string | null {
    const ws = this.deps.workspaceFile();
    return ws === null ? null : actionsFileOf(ws);
  }

  private layerFile(layer: FileLayer): string | null {
    return layer === 'global' ? this.globalFile() : this.workspaceActionsFile();
  }

  private layerCommands(layer: FileLayer): unknown {
    if (layer === 'global') return this.deps.commands.read().raw;
    return this.deps.workspaceFile() === null ? undefined : this.deps.projects.loadCommands();
  }

  /** Сбой чтения - метка с ведущим NUL: снимок с ней не совпадёт ни с одним прочитанным текстом. */
  private readText(file: string): string | null {
    try {
      return this.fs.read(file);
    } catch (error) {
      return `\u0000${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`;
    }
  }

  private readActions(file: string): { raw: unknown; problem?: string } {
    return this.parseActions(file, this.readText(file));
  }

  private parseActions(file: string, text: string | null): { raw: unknown; problem?: string } {
    if (text === null) return { raw: undefined };
    if (text.startsWith('\u0000')) return { raw: undefined, problem: `Файл действий ${file} не прочитан (${text.slice(1)})` };
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      return { raw: undefined, problem: `Файл действий ${file} не разобран (${(error as Error).message})${this.keepCopy(file, text)}` };
    }
    const shape = parsed as { version?: unknown; entries?: unknown } | null;
    if (typeof parsed !== 'object' || shape === null || Array.isArray(parsed) || !Array.isArray(shape.entries)) {
      return { raw: undefined, problem: `Файл действий ${file}: нужен { "version": 1, "entries": [ ... ] }${this.keepCopy(file, text)}` };
    }
    if (shape.version !== 1) return { raw: undefined, problem: `Файл действий ${file}: версия ${JSON.stringify(shape.version)} не поддерживается, нужна 1` };
    return { raw: parsed };
  }

  /** Копия испорченного файла рядом с ним, как у файла проектов; сбой копии чтению не мешает. */
  private keepCopy(file: string, text: string): string {
    const known = this.copied.get(file);
    if (known !== undefined && known.startsWith(text + '\n')) return `; копия: ${known.slice(text.length + 1)}`;
    try {
      const copy = keepCorruptCopy(file, Buffer.from(text, 'utf8'), new Date());
      this.copied.set(file, `${text}\n${copy}`);
      return `; копия: ${copy}`;
    } catch {
      return '';
    }
  }
}
