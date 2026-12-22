import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EnvVarView, EnvView } from '../src/shared/env-vars';

class FakeNode {
  className = '';
  textContent = '';
  hidden = false;
  disabled = false;
  open = false;
  value = '';
  type = '';
  spellcheck = false;
  autocomplete = '';
  placeholder = '';
  checked = false;
  name = '';
  title = '';
  id = '';
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: FakeNode[] = [];
  parentElement: FakeNode | null = null;
  private listeners: { type: string; fn: () => void }[] = [];
  constructor(readonly tag = '') {}
  classList = { add: (c: string) => { this.className = `${this.className} ${c}`.trim(); } };
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  removeAttribute(k: string): void { delete this.attrs[k]; }
  getBoundingClientRect() { return { left: 10, top: 500, bottom: 520, width: 300 }; }
  append(...nodes: FakeNode[]): void { for (const n of nodes) { n.parentElement = this; this.children.push(n); } }
  replaceChildren(...nodes: FakeNode[]): void { this.children = []; this.append(...nodes); }
  addEventListener(type: string, fn: () => void): void { this.listeners.push({ type, fn }); }
  fire(type: string): void {
    if (this.disabled && type === 'click') return;
    for (const l of this.listeners) if (l.type === type) l.fn();
  }
  showModal(): void { this.open = true; }
  close(): void { this.open = false; }
  remove(): void {}
  querySelector(): null { return null; }
  get lastElementChild(): FakeNode | null { return this.children[this.children.length - 1] ?? null; }
  all(): FakeNode[] { return [this, ...this.children.flatMap((c) => c.all())]; }
}

const ids = new Map<string, FakeNode>();
for (const id of ['env-dialog', 'env-body', 'env-error', 'env-close', 'env-add', 'env-unset-new', 'env-new-name', 'env-names', 'env-prelaunch', 'env-prelaunch-title', 'env-prelaunch-command', 'env-prelaunch-direnv']) ids.set(id, new FakeNode('div'));
Object.assign(globalThis, {
  window: { innerHeight: 900 },
  document: { createElement: (tag: string) => new FakeNode(tag), createElementNS: (_ns: string, tag: string) => new FakeNode(tag), getElementById: (id: string) => ids.get(id) },
  Option: class extends FakeNode {
    constructor(text: string, value: string) {
      super('option');
      this.textContent = text;
      this.value = value;
    }
  },
});

const expr = (id: string, command: string) => ({ id, kind: 'expr' as const, command });
const variable = (over: Partial<EnvVarView>): EnvVarView => ({
  name: 'TOKEN',
  candidates: [expr('aaaaaaaa', 'pass show a'), expr('bbbbbbbb', 'pass show b')],
  choice: { kind: 'selected', candidate: 'aaaaaaaa' },
  status: { kind: 'evaluating' } as EnvVarView['status'],
  unapplied: false,
  notes: [],
  ...over,
});

async function open(v: EnvVarView, failureOutput: string | null = null) {
  const { EnvDialog } = await import('../src/renderer/env-dialog');
  const view: EnvView = { vars: [v], problems: [], starting: true };
  const selected: [string, string][] = [];
  const api = {
    envView: async () => view,
    envSave: async () => view,
    envSelect: async (name: string, id: string) => { selected.push([name, id]); return { ok: true as const }; },
    envUnset: async () => {},
    envUntouch: async () => {},
    envRemove: async () => {},
    envCancel: async () => {},
    envReveal: async () => null,
    envFailureOutput: async () => failureOutput,
    envNames: async () => ['HOME', 'TOKEN', 'ZZ_KEY'],
    prelaunchView: async () => ({ command: '', direnv: '' }),
    prelaunchSave: async () => {},
  };
  ids.get('env-dialog')!.open = false;
  await new EnvDialog(api).open();
  const nodes = ids.get('env-body')!.all();
  return {
    selected,
    body: () => ids.get('env-body')!.all(),
    radios: nodes.filter((n) => n.type === 'radio'),
    again: () => nodes.filter((n) => n.attrs['aria-label'] === 'Вычислить заново'),
    reveal: () => nodes.filter((n) => n.attrs['aria-label'] === 'Показать значение'),
  };
}

describe('окно «Окружение»: выбор кандидата во время вычисления', () => {
  for (const [title, v] of [
    ['стартовое вычисление выбранного выражения', variable({})],
    ['вычисление, начатое выбором человека (кандидат ещё не выбран)', variable({ choice: { kind: 'untouched' } })],
  ] as const) {
    it(`${title}: отметки кандидатов доступны, выбор другого уходит в главный процесс`, async () => {
      const { radios, selected } = await open(v);
      assert.equal(radios.length, 2);
      assert.ok(radios.every((r) => !r.disabled));
      radios[1].fire('change');
      assert.deepEqual(selected, [['TOKEN', 'bbbbbbbb']]);
    });
  }
  it('вычисление, начатое выбором кандидата B: отмечен B, ↻ стоит у B и вычисляет его, а не прежний выбор', async () => {
    const { radios, again, selected } = await open(variable({ status: { kind: 'evaluating', candidate: 'bbbbbbbb' } }));
    assert.deepEqual(radios.map((r) => r.checked), [false, true]);
    assert.equal(again().length, 1);
    again()[0].fire('click');
    assert.deepEqual(selected, [['TOKEN', 'bbbbbbbb']], 'нажатие повторяет вычисление показанного B, не подменяет его прежним A');
  });

  it('вычисление выбором при непроставленном выборе: отмечен вычисляемый, не первый', async () => {
    const { radios } = await open(variable({ choice: { kind: 'untouched' }, status: { kind: 'evaluating', candidate: 'bbbbbbbb' } }));
    assert.deepEqual(radios.map((r) => r.checked), [false, true]);
  });
});

describe('окно «Окружение»: показ значения', () => {
  it('у выбранного вычисленного выражения - ↻ и показ значения; у выбранного литерала их нет', async () => {
    const expr = await open(variable({ status: { kind: 'idle' } }));
    assert.equal(expr.again().length, 1);
    assert.equal(expr.reveal().length, 1);
    const literal = await open(variable({ candidates: [{ id: 'cccccccc', kind: 'literal', value: 'v' }], choice: { kind: 'selected', candidate: 'cccccccc' }, status: { kind: 'idle' } }));
    assert.equal(literal.again().length, 0);
    assert.equal(literal.reveal().length, 0, 'литерал и так виден в поле');
  });
  it('пока выражение вычисляется или значения нет, показа нет', async () => {
    assert.equal((await open(variable({}))).reveal().length, 0);
    assert.equal((await open(variable({ status: { kind: 'idle' }, unapplied: true }))).reveal().length, 0);
  });
});

describe('окно «Окружение»: вывод ошибки и подсказка к команде', () => {
  it('вывод ошибки вычисления не показан, пока не нажата «Показать вывод команды»', async () => {
    const { body } = await open(variable({ choice: { kind: 'untouched' }, status: { kind: 'failed', reason: 'команда завершилась с ошибкой', output: true } }), '/bin/sh: 1: sk-secret: not found');
    assert.ok(!body().some((n) => n.textContent.includes('sk-secret')));
    const show = body().filter((n) => n.textContent === 'Показать вывод команды');
    assert.equal(show.length, 1);
    show[0].fire('click');
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(body().filter((n) => n.className === 'env-stderr').map((n) => n.textContent), ['/bin/sh: 1: sk-secret: not found']);
  });
  it('у неудачи без вывода кнопки нет', async () => {
    const { body } = await open(variable({ status: { kind: 'failed', reason: 'отменено', output: false } }));
    assert.equal(body().filter((n) => n.textContent === 'Показать вывод команды').length, 0);
  });
  it('команда, обёрнутая в "$(…)", получает подсказку под строкой; обычная - нет', async () => {
    const { body } = await open(variable({ candidates: [expr('aaaaaaaa', '"$(pass show a)"'), expr('bbbbbbbb', 'pass show b')], status: { kind: 'idle' } }));
    const hints = body().filter((n) => n.className === 'hint env-command-hint');
    assert.equal(hints.length, 1);
    assert.match(hints[0].textContent, /уберите обёртку/);
  });
});

describe('окно «Окружение»: подсказка имени', () => {
  it('поле нового имени подсказывает унаследованные имена, кроме заведённых; клик подставляет имя', async () => {
    await open(variable({}));
    const input = ids.get('env-new-name')!;
    const list = ids.get('env-names')!;
    input.fire('focus');
    assert.equal(list.hidden, true, 'список открылся без ввода');
    input.value = '';
    input.fire('input');
    assert.deepEqual(list.children.map((o) => o.textContent), ['HOME', 'ZZ_KEY']);
    assert.equal(list.hidden, false);
    input.value = 'key';
    input.fire('input');
    assert.deepEqual(list.children.map((o) => o.textContent), ['ZZ_KEY']);
    list.children[0].fire('click');
    assert.equal(input.value, 'ZZ_KEY');
    assert.equal(list.hidden, true);
  });
});

describe('окно «Окружение»: команда перед запуском Claude', () => {
  const node = (id: string) => ids.get(id)!;
  const openWith = async (project: { id: string; name: string } | null, stored: string | Error, saveError?: Error) => {
    const { EnvDialog } = await import('../src/renderer/env-dialog');
    const saved: [string, string][] = [];
    const view: EnvView = { vars: [], problems: [], starting: false };
    const api = {
      envView: async () => view,
      envSave: async () => view,
      envSelect: async () => ({ ok: true as const }),
      envUnset: async () => {},
      envUntouch: async () => {},
      envRemove: async () => {},
      envCancel: async () => {},
      envReveal: async () => null,
      envFailureOutput: async () => null,
      envNames: async () => [],
      prelaunchView: async () => {
        if (stored instanceof Error) throw stored;
        return { command: stored, direnv: 'загрузить envrc' };
      },
      prelaunchSave: async (id: string, command: string) => {
        saved.push([id, command]);
        if (saveError) throw saveError;
      },
    };
    for (const id of ['env-dialog', 'env-prelaunch-command', 'env-prelaunch-direnv']) ids.set(id, new FakeNode('div'));
    await new EnvDialog(api, () => project).open();
    return saved;
  };
  const type = (value: string) => {
    node('env-prelaunch-command').value = value;
    node('env-prelaunch-command').fire('input');
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('без выбранного проекта поля нет; у проекта - его имя и сохранённая команда', async () => {
    await openWith(null, 'x');
    assert.equal(node('env-prelaunch').hidden, true);
    await openWith({ id: 'p', name: 'Шлюз' }, '. ./env');
    assert.equal(node('env-prelaunch').hidden, false);
    assert.match(node('env-prelaunch-title').textContent, /Шлюз/);
    assert.equal(node('env-prelaunch-command').value, '. ./env');
  });

  it('кнопка direnv видна только у пустого поля, подставляет команду и сохраняет её', async () => {
    await openWith({ id: 'p', name: 'P' }, 'своя');
    assert.equal(node('env-prelaunch-direnv').hidden, true);
    const saved = await openWith({ id: 'p', name: 'P' }, '');
    assert.equal(node('env-prelaunch-direnv').hidden, false);
    node('env-prelaunch-direnv').fire('click');
    assert.deepEqual(saved, [['p', 'загрузить envrc']]);
    assert.equal(node('env-prelaunch-command').value, 'загрузить envrc');
    assert.equal(node('env-prelaunch-direnv').hidden, true);
  });

  it('правка сохраняется один раз - по уходу из поля или закрытию окна; без правки записи нет', async () => {
    const saved = await openWith({ id: 'p', name: 'P' }, 'a');
    node('env-prelaunch-command').fire('change');
    assert.deepEqual(saved, []);
    type('b');
    node('env-prelaunch-command').fire('change');
    node('env-dialog').open = false;
    node('env-dialog').fire('close');
    assert.deepEqual(saved, [['p', 'b']]);
    const closing = await openWith({ id: 'p', name: 'P' }, 'a');
    type('');
    node('env-dialog').open = false;
    node('env-dialog').fire('close');
    assert.deepEqual(closing, [['p', '']]);
  });

  it('отказ чтения и записи виден в окне', async () => {
    await openWith({ id: 'p', name: 'P' }, new Error("Error invoking remote method 'prelaunch:view': Error: Файл повреждён"));
    assert.equal(node('env-error').textContent, 'Файл повреждён');
    const saved = await openWith({ id: 'p', name: 'P' }, 'a', new Error('Команда содержит NUL'));
    type('b');
    node('env-prelaunch-command').fire('change');
    await settle();
    assert.equal(node('env-error').textContent, 'Команда содержит NUL');
    node('env-prelaunch-command').fire('change');
    assert.equal(saved.length, 2, 'после отказа правка не считается сохранённой');
  });
});
