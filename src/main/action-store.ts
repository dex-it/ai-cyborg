// Хранилище слоёв действий фичи 22: раздел actions настроек машины и файла проекта, прежние файлы действий как запасные, сверка с диском.
import fs from 'node:fs';
import { canonicalJson, type ActionsConfig, type CommandEntry, type FileLayer } from './commands';
import type { CommandStore } from './command-store';
import { keepCorruptCopy } from './jsonfile';
import type { MachineConfig } from './machine-config';
import type { ProjectLayer, ProjectLayerPatch } from './projects';

/** Прежний файл слоя воркспейса: «foo.cyborg.json» -> «foo.cyborg.actions.json»; читается, пока в файле проекта нет раздела actions (ADR-1). */
export function actionsFileOf(workspaceFile: string): string {
  return workspaceFile.endsWith('.json') ? `${workspaceFile.slice(0, -'.json'.length)}.actions.json` : `${workspaceFile}.actions.json`;
}

export const GLOBAL_ACTIONS_FILE = 'actions.json';

/** Что окно прочитало у слоя: канонический JSON раздела commands и раздела actions (прежний файл действий - его текст). */
export interface LayerSnapshot {
  commands: string;
  actions: string;
}

export interface ActionStoreDeps {
  machine: MachineConfig;
  commands: Pick<CommandStore, 'read'>;
  /** Файл открытого воркспейса: от него считается прежний файл действий слоя проекта. */
  workspaceFile(): string | null;
  /** Слой текущего проекта; проектов нет - layer() даёт null. */
  projects: { layer(): ProjectLayer | null; saveLayer(patch: ProjectLayerPatch): void };
  /** Шов теста: чтение прежнего файла действий; нет файла - null, прочие сбои - throw. */
  fs?: { read(f: string): string | null };
}

const CHANGED = 'Кнопки изменились на диске после открытия окна';
export const NOT_OPEN = 'Проект не выбран';

const realFs = {
  read(f: string): string | null {
    try {
      return fs.readFileSync(f, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  },
};

const textOf = (value: unknown): string => (value === undefined ? '' : canonicalJson(value));

export class ActionStore {
  private readonly fs: NonNullable<ActionStoreDeps['fs']>;
  private readonly copied = new Map<string, string>();

  constructor(private readonly deps: ActionStoreDeps) {
    this.fs = deps.fs ?? realFs;
  }

  load(): ActionsConfig {
    const { raw, problem } = this.deps.commands.read();
    const global = this.checkActions(this.deps.machine.read('actions'));
    const layer = this.deps.projects.layer();
    const workspace = layer === null ? { raw: undefined } : this.layerActions(layer);
    return {
      global: raw,
      ...(problem ? { globalProblem: problem } : {}),
      workspace: layer === null ? undefined : layer.commands,
      globalActions: global.raw,
      ...(global.problem ? { globalActionsProblem: global.problem } : {}),
      workspaceActions: workspace.raw,
      ...(workspace.problem ? { workspaceActionsProblem: workspace.problem } : {}),
    };
  }

  snapshot(layer: FileLayer): LayerSnapshot {
    if (layer === 'global') {
      const actions = this.deps.machine.read('actions');
      return { commands: textOf(this.deps.commands.read().raw), actions: actions.problem ? `\u0000${actions.problem}` : textOf(actions.raw) };
    }
    const own = this.deps.projects.layer();
    if (own === null) return { commands: '', actions: '' };
    return { commands: textOf(own.commands), actions: own.actions !== undefined ? textOf(own.actions) : this.legacyText() ?? '' };
  }

  /** Оба раздела слоя пишутся одним атомарным файлом: машины либо проекта. */
  saveLayer(layer: FileLayer, files: { commands: CommandEntry[]; actions: unknown }, base?: LayerSnapshot): void {
    const own = layer === 'global' ? undefined : this.deps.projects.layer();
    if (layer === 'workspace') {
      if (own === null || own === undefined) throw new Error(NOT_OPEN);
      if (own.problem) throw new Error(`${own.problem}: исправьте его, кнопки записаны не были`);
    }
    const before = layer === 'global' ? this.checkActions(this.deps.machine.read('actions')) : this.layerActions(own as ProjectLayer);
    if (before.problem) throw new Error(`${before.problem}: исправьте его, кнопки записаны не были`);
    if (base !== undefined) {
      const now = this.snapshot(layer);
      if (now.commands !== base.commands || now.actions !== base.actions) throw new Error(CHANGED);
    }
    const entries = (files.actions as { entries?: unknown } | null)?.entries;
    const empty = !Array.isArray(entries) || entries.length === 0;
    const actions = empty ? (before.raw === undefined ? undefined : { version: 1, entries: [] }) : files.actions;
    if (layer === 'global') this.deps.machine.write({ commands: files.commands, actions });
    else this.deps.projects.saveLayer({ commands: files.commands, actions });
  }

  // Раздел actions файла проекта; без него - прежний файл рядом с файлом воркспейса.
  private layerActions(layer: ProjectLayer): { raw: unknown; problem?: string } {
    if (layer.problem) return { raw: undefined, problem: layer.problem };
    if (layer.actions !== undefined) return this.checkActions({ raw: layer.actions });
    const file = this.legacyFile();
    return file === null ? { raw: undefined } : this.parseActions(file, this.legacyText());
  }

  private legacyFile(): string | null {
    const ws = this.deps.workspaceFile();
    return ws === null ? null : actionsFileOf(ws);
  }

  // Сбой чтения - метка с ведущим NUL: снимок с ней не совпадёт ни с одним прочитанным текстом.
  private legacyText(): string | null {
    const file = this.legacyFile();
    if (file === null) return null;
    try {
      return this.fs.read(file);
    } catch (error) {
      return `\u0000${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`;
    }
  }

  private checkActions(read: { raw: unknown; problem?: string }): { raw: unknown; problem?: string } {
    if (read.problem || read.raw === undefined) return read;
    const shape = read.raw as { version?: unknown; entries?: unknown } | null;
    if (typeof read.raw !== 'object' || shape === null || Array.isArray(read.raw) || !Array.isArray(shape.entries)) {
      return { raw: undefined, problem: 'Раздел действий: нужен { "version": 1, "entries": [ ... ] }' };
    }
    if (shape.version !== 1) return { raw: undefined, problem: `Раздел действий: версия ${JSON.stringify(shape.version)} не поддерживается, нужна 1` };
    return { raw: read.raw };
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

  // Копия испорченного файла рядом с ним, как у файла проектов; сбой копии чтению не мешает.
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
