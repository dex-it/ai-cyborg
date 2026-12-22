import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { neighborAfterClose } from '../src/renderer/neighbor';

describe('neighborAfterClose', () => {
  const cases: [name: string, tabs: string[], closed: string, want: string | undefined][] = [
    ['закрытая вкладка из середины: выбирается сосед справа', ['a', 'b', 'c', 'd'], 'b', 'c'],
    ['закрыта первая: следующая, а не «первая в списке» из-за совпадения', ['a', 'b', 'c'], 'a', 'b'],
    ['закрыта последняя: сосед слева, а не первая вкладка', ['a', 'b', 'c', 'd'], 'd', 'c'],
    ['закрыта единственная: выбирать нечего', ['a'], 'a', undefined],
    ['список пуст: выбирать нечего', [], 'a', undefined],
    ['закрытого нет в списке: первый элемент (запасной путь)', ['a', 'b'], 'z', 'a'],
  ];
  for (const [name, tabs, closed, want] of cases) it(name, () => assert.equal(neighborAfterClose(tabs, closed), want));
});
