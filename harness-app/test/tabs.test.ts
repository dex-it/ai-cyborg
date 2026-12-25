import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Tabs } from '../src/renderer/tabs.ts';

interface FakeNode {
  dataset: { key?: string };
  textContent: string;
  tabIndex: number;
  readonly attributes: Map<string, string>;
}

// Без DOM: кнопкам и полосе хватает того, что трогает `Tabs`.
function strip(t: { after(fn: () => void): void }) {
  let focused: string | undefined;
  const nodes: FakeNode[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const globals = globalThis as { document?: unknown };
  globals.document = {
    createElement: () => {
      const node = {
        dataset: {} as { key?: string },
        textContent: '',
        tabIndex: -1,
        nextElementSibling: null,
        attributes: new Map<string, string>(),
        setAttribute: (name: string, value: string) => void node.attributes.set(name, value),
        focus: () => void (focused = node.dataset.key),
        remove: () => undefined,
      };
      return node;
    },
  };
  t.after(() => void delete globals.document);
  const root = {
    firstElementChild: null,
    addEventListener: (type: string, listener: (event: unknown) => void) => void listeners.set(type, listener),
    insertBefore: (node: FakeNode) => void (nodes.includes(node) || nodes.push(node)),
  };
  const selected: string[] = [];
  const tabs = new Tabs(root as unknown as HTMLElement, (key) => selected.push(key));
  tabs.sync([{ key: 'a', title: 'A' }, { key: 'b', title: 'B' }, { key: 'c', title: 'C' }], 'a');
  const press = (from: string, key: string) => {
    let prevented = false;
    listeners.get('keydown')?.({ key, target: { dataset: { key: from } }, preventDefault: () => (prevented = true) });
    return prevented;
  };
  return { nodes, selected, press, focused: () => focused };
}

test('стрелки и Home/End двигают только фокус, вкладку не выбирают', (t) => {
  const s = strip(t);
  for (const [from, key, to] of [['a', 'ArrowRight', 'b'], ['a', 'ArrowLeft', 'c'], ['c', 'ArrowRight', 'a'], ['b', 'Home', 'a'], ['a', 'End', 'c']] as const) {
    assert.equal(s.press(from, key), true, key);
    assert.equal(s.focused(), to, `${from} ${key}`);
  }
  assert.deepEqual(s.selected, []);
  assert.deepEqual(s.nodes.map((n) => [n.tabIndex, n.attributes.get('aria-selected')]), [[0, 'true'], [-1, 'false'], [-1, 'false']]);
});

test('Enter и пробел не перехвачены: выбирает клик кнопки', (t) => {
  const s = strip(t);
  for (const key of ['Enter', ' ', 'Tab']) assert.equal(s.press('b', key), false, key);
  assert.deepEqual(s.selected, []);
});
