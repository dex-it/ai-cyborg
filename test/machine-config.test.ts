import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { CommandStore } from '../src/main/command-store';
import { MachineConfig } from '../src/main/machine-config';
import { PromptStore } from '../src/main/prompt-store';

let dir: string;
beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-mcfg-'))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const button = { label: 'A', text: 'a' };
const entries = { version: 1, entries: [{ place: 'tree', label: 'Т', text: 'т' }] };
const prompts = { 'mr.ci': { text: 'свой' } };
const put = (name: string, value: unknown): string => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
};
const legacy = (): Record<string, string | null> =>
  Object.fromEntries(['commands.json', 'actions.json', 'prompts.json'].map((n) => [n, fs.existsSync(path.join(dir, n)) ? fs.readFileSync(path.join(dir, n), 'utf8') : null]));

describe('config.json настроек машины', () => {
  it('config.json нет: разделы читаются из прежних файлов', () => {
    put('commands.json', [button]);
    put('actions.json', entries);
    put('prompts.json', prompts);
    const config = new MachineConfig(dir);
    assert.deepEqual(config.read('commands'), { raw: [button] });
    assert.deepEqual(config.read('actions'), { raw: entries });
    assert.deepEqual(config.read('prompts'), { raw: prompts });
    assert.equal(fs.existsSync(config.file), false);
  });

  it('нет ни одного файла: разделы undefined без замечаний', () => {
    const config = new MachineConfig(dir);
    for (const s of ['commands', 'actions', 'prompts'] as const) assert.deepEqual(config.read(s), { raw: undefined });
  });

  it('первая запись раздела создаёт config.json с остальными разделами из прежних файлов и не трогает прежние', () => {
    put('commands.json', [button]);
    put('actions.json', entries);
    put('prompts.json', prompts);
    const before = legacy();
    const config = new MachineConfig(dir);
    config.write({ commands: [{ label: 'B', text: 'b' }] });
    assert.deepEqual(JSON.parse(fs.readFileSync(config.file, 'utf8')), { version: 1, commands: [{ label: 'B', text: 'b' }], actions: entries, prompts });
    assert.deepEqual(legacy(), before);
    assert.deepEqual(config.read('commands'), { raw: [{ label: 'B', text: 'b' }] });
  });

  it('после появления config.json прежние файлы больше не читаются', () => {
    put('commands.json', [button]);
    const config = new MachineConfig(dir);
    config.write({ prompts });
    put('commands.json', [{ label: 'Позже', text: 'п' }]);
    assert.deepEqual(config.read('commands'), { raw: [button] });
    assert.deepEqual(config.read('prompts'), { raw: prompts });
    assert.deepEqual(config.read('actions'), { raw: undefined });
  });

  it('виды CommandStore и PromptStore пишут свои разделы и не теряют чужие', () => {
    const config = new MachineConfig(dir);
    new CommandStore(config).saveCommands([button]);
    new PromptStore(config).savePrompts(prompts);
    config.write({ actions: entries });
    assert.deepEqual(JSON.parse(fs.readFileSync(config.file, 'utf8')), { version: 1, commands: [button], actions: entries, prompts });
    assert.deepEqual(legacy(), { 'commands.json': null, 'actions.json': null, 'prompts.json': null });
  });

  it('повреждённый config.json: замечание с путём и копией у всех разделов, запись отказывает, файл не затёрт', () => {
    const file = put('config.json', '{ oops');
    put('commands.json', [button]);
    const config = new MachineConfig(dir);
    for (const s of ['commands', 'actions', 'prompts'] as const) {
      const read = config.read(s);
      assert.equal(read.raw, undefined);
      assert.match(read.problem ?? '', /config\.json.*не разобран.*копия: /s);
    }
    assert.throws(() => config.write({ prompts }), /кнопки записаны не были/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{ oops');
    const copies = fs.readdirSync(dir).filter((f) => f.startsWith('config.json.corrupt-'));
    assert.equal(copies.length, 1, 'повторное чтение копий не плодит');
    assert.equal(fs.readFileSync(path.join(dir, copies[0]), 'utf8'), '{ oops');
  });

  it('config.json не объект или версия не 1: замечание, запись отказывает', () => {
    const file = put('config.json', '[1]');
    const config = new MachineConfig(dir);
    assert.match(config.read('commands').problem ?? '', /нужен объект/);
    assert.throws(() => config.write({ prompts }));
    fs.writeFileSync(file, JSON.stringify({ version: 2 }));
    assert.match(config.read('commands').problem ?? '', /версия 2 не поддерживается/);
    assert.throws(() => config.write({ prompts }));
    assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify({ version: 2 }));
  });

  it('повреждённый прежний файл без config.json: замечание, запись отказывает и config.json не создаётся', () => {
    put('prompts.json', '{ не json');
    const config = new MachineConfig(dir);
    assert.match(config.read('prompts').problem ?? '', /Файл промптов.*не разобран/);
    assert.throws(() => config.write({ commands: [button] }), /кнопки записаны не были/);
    assert.equal(fs.existsSync(config.file), false);
    assert.equal(fs.readFileSync(path.join(dir, 'prompts.json'), 'utf8'), '{ не json');
  });
});
