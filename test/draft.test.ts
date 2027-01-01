import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DraftTracker } from '../src/main/draft';

const dirty = (...keys: string[]): boolean => {
  const draft = new DraftTracker();
  for (const key of keys) draft.feed(key);
  return draft.dirty;
};

describe('черновик в терминале по клавишам (FR-23006)', () => {
  it('набранный и вставленный текст - черновик, отправленный и стёртый - нет', () => {
    assert.equal(dirty('привет'), true);
    assert.equal(dirty('\x1b[200~вставка\x1b[201~'), true);
    assert.equal(dirty('привет', '\r'), false);
    assert.equal(dirty('да', '\x7f', '\x7f'), false);
    assert.equal(dirty('да', '\x7f'), true);
    assert.equal(dirty('текст', '\x03'), false);
  });

  it('перенос строки вместо отправки черновик сохраняет', () => {
    assert.equal(dirty('строка\\', '\r'), true);
    assert.equal(dirty('строка', '\x1b\r'), true);
    assert.equal(dirty('@src', '\r'), true);
  });

  it('ответы терминала, фокус, мышь и переходы без текста - не черновик', () => {
    assert.equal(dirty('\x1b[I', '\x1b[O', '\x1b[<0;10;5M', '\x1b[?1;2c', '\x1b]11;rgb:0/0/0\x07'), false);
    assert.equal(dirty('\x1b', '\x1b[Z', '\x1b[C', '\x1b[D'), false);
  });

  it('история ввода - черновик неизвестного содержания, снимает его отправка запроса', () => {
    const draft = new DraftTracker();
    draft.feed('\x1b[A');
    assert.equal(draft.dirty, true);
    draft.clear();
    assert.equal(draft.dirty, false);
  });
});
