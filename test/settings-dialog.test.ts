import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { SETTINGS_SECTIONS, type SettingsSection } from '../src/shared/settings';
import type { CyborgTab } from '../src/shared/cyborg';

class FakeNode {
  hidden = true;
  open = false;
  checked = false;
  value = '';
  textContent = '';
  tabIndex = 0;
  scrollTop = 0;
  focused = 0;
  attrs: Record<string, string> = {};
  private listeners: [string, () => unknown][] = [];
  classList = { toggle: () => false };
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  addEventListener(type: string, fn: () => unknown): void { this.listeners.push([type, fn]); }
  fire(type: string): void { for (const [t, fn] of this.listeners) if (t === type) fn(); }
  append(): void {}
  focus(): void { this.focused++; }
  shown = 0;
  showModal(): void { this.open = true; this.shown++; }
  close(): void { this.open = false; }
}

const nodes = new Map<string, FakeNode>();
const node = (id: string): FakeNode => nodes.get(id) ?? nodes.set(id, new FakeNode()).get(id)!;
Object.assign(globalThis, { document: { getElementById: node }, Option: class {} });

async function rig() {
  nodes.clear();
  const { SettingsDialog } = await import('../src/renderer/settings-dialog');
  const calls: string[] = [];
  const page = (section: SettingsSection) => ({ show: () => void calls.push(`+${section}`), hide: () => void calls.push(`-${section}`) });
  const settings = new SettingsDialog(Object.fromEntries(SETTINGS_SECTIONS.map((s) => [s, page(s)])) as never);
  const visible = (): string[] => SETTINGS_SECTIONS.filter((s) => !node(`settings-${s}`).hidden);
  return { settings, calls, visible };
}

describe('окно «Настройки» (FR-10016)', () => {
  it('без раздела открывается на «Общих», с разделом - сразу на нём; показан один раздел, фокус на его имени', async () => {
    const { settings, visible } = await rig();
    settings.open();
    assert.deepEqual([settings.section, visible()], ['general', ['general']]);
    settings.open('env');
    assert.deepEqual([settings.section, visible()], ['env', ['env']]);
    assert.equal(node('settings-tab-env').focused, 1);
    assert.equal(node('settings-tab-env').attrs['aria-selected'], 'true');
    assert.equal(node('settings-tab-general').attrs['aria-selected'], 'false');
  });

  it('повторный вызов на открытом окне раздел не меняет и не перезапрашивает', async () => {
    const { settings, calls } = await rig();
    settings.open('telegram');
    settings.open();
    settings.open('telegram');
    assert.deepEqual(calls, ['+telegram']);
  });

  it('открытое окно поднимается поверх другого модального, раздел при этом не перезапускается', async () => {
    const { settings, calls } = await rig();
    settings.open('telegram');
    settings.open();
    node('settings-dialog').fire('close');
    assert.equal(node('settings-dialog').shown, 2);
    assert.deepEqual(calls, ['+telegram']);
  });

  it('раздел, который открывает сам Cyborg, спрашивает согласие, только если человек в другом разделе', async () => {
    const { settings } = await rig();
    const asked: string[] = [];
    Object.assign(globalThis, { confirm: (q: string) => (asked.push(q), false) });
    assert.equal(settings.mayOpen('hosts', 'мало места'), true);
    settings.open('hosts');
    assert.equal(settings.mayOpen('hosts', 'мало места'), true);
    settings.open('telegram');
    assert.equal(settings.mayOpen('hosts', 'мало места'), false);
    assert.deepEqual(asked, ['мало места']);
  });

  it('прежний раздел скрывается и при смене раздела, и при закрытии окна', async () => {
    const { settings, calls, visible } = await rig();
    settings.open('telegram');
    node('settings-tab-hosts').fire('click');
    node('settings-close').fire('click');
    assert.equal(settings.section, null);
    node('settings-dialog').fire('close');
    assert.deepEqual(calls, ['+telegram', '-telegram', '+hosts', '-hosts']);
    assert.deepEqual(visible(), []);
  });

  it('окно открыто снова раньше события close: раздел показан заново и событием не скрыт', async () => {
    const { settings, calls, visible } = await rig();
    settings.open('env');
    node('settings-dialog').close();
    settings.open('env');
    node('settings-dialog').fire('close');
    assert.deepEqual(calls, ['+env', '-env', '+env']);
    assert.deepEqual(visible(), ['env']);
  });

  it('у каждого раздела есть вкладка и страница, у каждого блока подписано, на что он действует', () => {
    const html = fs.readFileSync('src/renderer/index.html', 'utf8');
    const dialog = /<dialog id="settings-dialog"[\s\S]*?<\/dialog>/.exec(html)?.[0] ?? '';
    for (const section of SETTINGS_SECTIONS) {
      assert.match(dialog, new RegExp(`id="settings-tab-${section}"[^>]*aria-controls="settings-${section}"`));
      assert.match(dialog, new RegExp(`<section id="settings-${section}" role="tabpanel"`));
    }
    const blocks = dialog.match(/class="settings-block"/g)?.length;
    assert.ok(blocks);
    assert.equal(dialog.match(/class="settings-scope">(этот|все) /g)?.length, blocks);
    assert.doesNotMatch(dialog, /<form/, 'Enter в поле закрыл бы окно');
  });
});

describe('раздел «Сессия Cyborg» (FR-10016)', () => {
  const tab: CyborgTab = { level: 'ready', state: 'ждёт сообщения', cards: 0, enabled: true, model: 'opus' };
  const open = async (fail?: Error) => {
    nodes.clear();
    const { CyborgPage } = await import('../src/renderer/cyborg-page');
    const calls: unknown[] = [];
    const act = async (call: unknown): Promise<void> => {
      calls.push(call);
      if (fail) throw fail;
    };
    return { page: new CyborgPage({ cyborgEnable: act, cyborgModel: act, openCyborg: () => void calls.push('open') }), calls };
  };

  it('без воркспейса включать нечего, и это сказано', async () => {
    await open();
    assert.equal(node('cyborg-page-controls').hidden, true);
    assert.match(node('cyborg-page-state').textContent, /Воркспейс не открыт/);
  });

  it('показывает выбор, сделанный и в окне сессии, и передаёт свой', async () => {
    const { page, calls } = await open();
    page.update(tab);
    assert.deepEqual([node('cyborg-page-enabled').checked, node('cyborg-page-model').value], [true, 'opus']);
    page.update({ ...tab, enabled: false, model: 'haiku' });
    assert.deepEqual([node('cyborg-page-enabled').checked, node('cyborg-page-model').value], [false, 'haiku']);
    node('cyborg-page-enabled').checked = true;
    node('cyborg-page-enabled').fire('change');
    node('cyborg-page-model').value = 'sonnet';
    node('cyborg-page-model').fire('change');
    node('cyborg-page-open').fire('click');
    assert.deepEqual(calls, [true, 'sonnet', 'open']);
  });

  it('отказ назван, поля возвращаются к действующему выбору', async () => {
    const { page } = await open(new Error('Такой модели нет'));
    page.update(tab);
    node('cyborg-page-model').value = 'fable';
    node('cyborg-page-model').fire('change');
    await new Promise((r) => setImmediate(r));
    assert.equal(node('cyborg-page-model').value, 'opus');
    assert.equal(node('cyborg-page-error').textContent, 'Такой модели нет');
  });
});
