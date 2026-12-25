import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardDrops, refuseDrop, type DragLike } from '../src/main/drop-guard.ts';

function drag(type: string, types: readonly string[], prevented = false) {
  const event = { type, defaultPrevented: prevented, dataTransfer: { types, dropEffect: 'copy' }, preventDefault: () => void (event.defaultPrevented = true) };
  refuseDrop(event);
  return event;
}

test('файл вне зоны броска: курсор «нельзя», перехода по file:// нет', () => {
  for (const type of ['dragenter', 'dragover']) {
    const event = drag(type, ['Files']);
    assert.deepEqual([event.defaultPrevented, event.dataTransfer.dropEffect], [true, 'none'], type);
  }
  assert.equal(drag('drop', ['Files']).defaultPrevented, true);
});

test('зону броска, принявшую файл, и перетаскивание текста и вкладок сторож не трогает', () => {
  assert.equal(drag('dragover', ['Files'], true).dataTransfer.dropEffect, 'copy');
  for (const types of [['text/plain'], ['application/x-cyborg-tab'], []]) assert.equal(drag('dragover', types).defaultPrevented, false, String(types));
  const without = { type: 'dragover', defaultPrevented: false, dataTransfer: null, preventDefault: () => assert.fail('без dataTransfer') } satisfies DragLike;
  refuseDrop(without);
});

test('сторож слушает вход, движение и бросок', () => {
  const heard: string[] = [];
  guardDrops({ addEventListener: (type) => void heard.push(type) });
  assert.deepEqual(heard, ['dragenter', 'dragover', 'drop']);
});
