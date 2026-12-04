import fs from 'node:fs';
import path from 'node:path';
import { ActionStore } from '../src/main/action-store';
import { CommandStore } from '../src/main/command-store';
import { MachineConfig } from '../src/main/machine-config';
import { projectFileOf } from '../src/main/project-config';
import { ProjectStore } from '../src/main/projects';

type Layer = 'global' | 'workspace';

/** Стенд хранилищ слоёв: настройки машины в userData, воркспейс с одним проектом и его главным репозиторием рядом. */
export function layerRig(userData: string) {
  const ws = path.join(userData, 'team.cyborg.json');
  const repo = path.join(userData, 'main-repo');
  fs.mkdirSync(repo, { recursive: true });
  const real = fs.realpathSync(repo);
  if (!fs.existsSync(ws)) fs.writeFileSync(ws, JSON.stringify({ projects: [{ id: 'p', name: 'P', description: '', repos: [real], trackers: { github: false, gitlab: false } }], lastProjectId: 'p' }));
  const machine = new MachineConfig(userData);
  const projects = new ProjectStore(ws);
  const commands = new CommandStore(machine);
  const store = new ActionStore({ machine, workspaceFile: () => ws, commands, projects });
  const sectionFile = (layer: Layer): string => (layer === 'global' ? machine.file : projectFileOf(real));
  const writeOwn = (layer: Layer, entries: unknown[]): void => {
    const actions = { version: 1, entries };
    if (layer === 'global') machine.write({ actions });
    else projects.saveLayer({ actions });
  };
  const readOwn = (layer: Layer): any[] => {
    const raw = (layer === 'global' ? machine.read('actions').raw : projects.layer()?.actions) as { entries?: any[] } | undefined;
    return raw?.entries ?? [];
  };
  return { ws, repo: real, machine, projects, commands, store, sectionFile, writeOwn, readOwn };
}
