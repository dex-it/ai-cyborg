import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { staticReason, type ValuePorts } from '../src/main/action-values';
import { CYBORG_TOOLS } from '../src/main/cyborg-session/tools';
import { sessionTools } from '../src/main/session-tools';
import { parseSuggestions } from '../src/main/suggestions';
import { validateButtonCall } from '../src/shared/buttons';
import type { ActionRecord } from '../src/shared/actions';

type Schema = { properties: Record<string, { enum?: unknown[]; description?: string; items?: { enum?: unknown[] } }> };
const tools = CYBORG_TOOLS.filter((t) => /button/.test(t.name));
const tool = (name: string) => tools.find((t) => t.name === name) as unknown as { name: string; description: string; inputSchema: Schema };

describe('инструменты действий: схемы и описания', () => {
  it('ST-22007 AC-6: инструмента запуска нет; описания объясняют виды, места, подстановки, применимость и маску', () => {
    assert.deepEqual(tools.map((t) => t.name), ['list_buttons', 'add_button', 'update_button', 'disable_button']);
    assert.ok(!tools.some((t) => /run|exec|launch/.test(t.name)));
    for (const name of ['add_button', 'update_button']) {
      const { description, inputSchema } = tool(name);
      for (const word of ['kind agent', 'kind console', 'mode', '{path}', '{rel}', '{branch}', 'applies', 'mask', 'инструмента запуска нет', 'не одобрена']) assert.ok(description.includes(word), `${name}: ${word}`);
      assert.deepEqual(inputSchema.properties.place.enum, ['bar', 'tree', 'mr', 'task', 'jira']);
      assert.deepEqual(inputSchema.properties.kind.enum, ['agent', 'console']);
      assert.deepEqual(inputSchema.properties.mode.enum, ['terminal', 'background']);
      assert.deepEqual(inputSchema.properties.applies.enum, ['file', 'dir', 'root', 'any']);
    }
    assert.deepEqual(tool('update_button').inputSchema.properties.reset.items?.enum, ['text', 'submit', 'hotkey', 'description', 'applies', 'mask', 'gesture']);
  });

  it('ST-22007 AC-3: описания сочетания и жеста велят не выбирать их самой модели', () => {
    for (const name of ['add_button', 'update_button']) {
      const p = tool(name).inputSchema.properties;
      assert.match(p.hotkey.description ?? '', /только если человек сам назвал сочетание; сам не выбирай/);
      assert.match(p.gesture.description ?? '', /только если человек сам назвал жест; сам не выбирай/);
    }
  });

  it('ST-22007 AC-8: рабочей сессии, локальной и удалённой, инструменты кнопок не отдаются', () => {
    for (const kind of ['local', 'remote'] as const) {
      const names = sessionTools(['/repo'], { kind, hosts: ['h'], child: true, passport: true, passportFix: true }).map((t) => t.name);
      assert.deepEqual(names.filter((n) => /button/.test(n)), [], kind);
    }
  });
});

describe('инструменты действий: проверка вызова', () => {
  it('ST-22007 AC-11: место запуска сессий с полями действия - «у кнопок запуска сессий вида действия нет»; console без mode - «режим консольной команды не задан»', () => {
    for (const place of ['mr', 'task', 'jira']) {
      assert.match(validateButtonCall('add_button', { place, label: 'Х', text: 'x', kind: 'console', layer: 'all' }) as string, /у кнопок запуска сессий вида действия нет/);
      assert.match(validateButtonCall('update_button', { place, label: 'Х', mode: 'terminal', layer: 'all' }) as string, /у кнопок запуска сессий вида действия нет/);
    }
    assert.match(validateButtonCall('add_button', { place: 'tree', label: 'Х', text: 'x', kind: 'console' }) as string, /режим консольной команды не задан/);
  });

  it('ST-22007 AC-5: kind builtin - отказ; смена вида без text - отказ; mode у текста агенту - отказ', () => {
    assert.match(validateButtonCall('add_button', { place: 'tree', label: 'Х', text: 'x', kind: 'builtin' }) as string, /^kind/);
    assert.match(validateButtonCall('update_button', { place: 'bar', label: 'Х', kind: 'console' }) as string, /вид меняется только полной записью/);
    assert.match(validateButtonCall('add_button', { place: 'bar', label: 'Х', text: 'x', mode: 'terminal' }) as string, /mode: поле не применимо/);
  });

  it('поля дерева у кнопки полосы не применимы; поля даны - лежат в вызове, не даны - их нет', () => {
    assert.match(validateButtonCall('add_button', { place: 'bar', label: 'Х', text: 'x', gesture: 'alt+left' }) as string, /gesture: поле не применимо/);
    assert.deepEqual(validateButtonCall('add_button', { place: 'tree', label: 'Линт', text: 'eslint {path}', kind: 'console', mode: 'terminal', applies: 'file', mask: '*.ts', gesture: 'alt+left' }), {
      place: 'tree', label: 'Линт', layer: 'workspace', text: 'eslint {path}', kind: 'console', mode: 'terminal', applies: 'file', mask: '*.ts', gesture: 'alt+left',
    });
    assert.deepEqual(validateButtonCall('add_button', { label: 'Деплой', text: 'д' }), { place: 'bar', label: 'Деплой', layer: 'workspace', text: 'д' });
    assert.equal((validateButtonCall('update_button', { place: 'tree', label: 'Линт', gesture: null }) as { gesture: unknown }).gesture, null);
  });
});

describe('инструменты действий: кнопки модели и удалённая сессия', () => {
  it('ST-22007 AC-10: кнопка модели с kind console остаётся текстом агенту - поле вида отбрасывается', () => {
    const got = parseSuggestions('<!-- cyborg-buttons:[{"label":"Тесты","text":"npm test","kind":"console","mode":"background"}]-->');
    assert.deepEqual(got, [{ label: 'Тесты', text: 'npm test', submit: false }]);
  });

  it('ST-22007 AC-8: запуск консольной записи в удалённой сессии отказывает - «в удалённой сессии консольных команд нет»', async () => {
    const rec: ActionRecord = { place: 'bar', label: 'Сборка', kind: 'console', mode: 'background', text: 'make', submit: false, applies: 'any', from: 'workspace', disabled: false };
    const ports: ValuePorts = { branch: async () => 'main', prs: async () => ({ items: [] }) as never, allows: async () => true, exists: async () => true };
    const session = { id: 1, remote: true, exited: false, cwd: '/repo', task: null, mr: null };
    assert.equal(await staticReason(rec, { projectId: 'p', place: 'bar', roots: ['/repo'], session }, ports), 'в удалённой сессии консольных команд нет');
    assert.equal(await staticReason(rec, { projectId: 'p', place: 'bar', roots: ['/repo'], session: { ...session, remote: false } }, ports), null);
  });
});
