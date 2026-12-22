import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { childSlot, moveItem } from '../src/renderer/reorder';

describe('moveItem', () => {
  it('вниз и вверх: элемент встаёт на место цели, остальные сдвигаются', () => {
    assert.deepEqual(moveItem(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a']);
    assert.deepEqual(moveItem(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b']);
    assert.deepEqual(moveItem(['a', 'b'], 0, 1), ['b', 'a']);
  });

  it('на себя и за границы - тот же порядок, исходный список не меняется', () => {
    const list = ['a', 'b'];
    assert.deepEqual(moveItem(list, 1, 1), ['a', 'b']);
    assert.deepEqual(moveItem(list, -1, 0), ['a', 'b']);
    assert.deepEqual(moveItem(list, 0, 2), ['a', 'b']);
    assert.deepEqual(list, ['a', 'b']);
  });
});

describe('childSlot', () => {
  const tree: Record<string, string | undefined> = { p: undefined, c1: 'p', g1: 'c1', c2: 'p', x: undefined };
  const under = (ancestor: string) => (item: string): boolean => {
    for (let up = tree[item]; up; up = tree[up]) if (up === ancestor) return true;
    return false;
  };

  const cases: [name: string, tabs: string[], want: number][] = [
    ['первый ребёнок встаёт сразу справа от родителя, а не в конец', ['p', 'x', 'y'], 1],
    ['следующий ребёнок - за уже открытыми детьми и их потомками, но перед чужой вкладкой', ['p', 'c1', 'g1', 'c2', 'x'], 4],
    ['родителя в списке нет - в конец', ['x', 'y'], 2],
  ];
  for (const [name, tabs, want] of cases) it(name, () => assert.equal(childSlot(tabs, 'p', under('p')), want));
});
