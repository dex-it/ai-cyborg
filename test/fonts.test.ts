import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BUNDLED_FONT, groupFamilies, isMonospace, loadFamily, panelStack, saveFamily, terminalStack } from '../src/renderer/fonts';
import { parseFamily } from '../src/shared/font-family';

describe('шрифты окна (FR-10015)', () => {
  it('сохранённое имя берётся как есть, пустое, длинное, с управляющими знаками и не строка - шрифт по умолчанию', () => {
    assert.equal(parseFamily(' Fira Code '), 'Fira Code');
    for (const raw of [null, '', '  ', 'a'.repeat(201), 'Fira\nCode', 7, {}]) assert.equal(parseFamily(raw), '');
  });

  it('выбранный шрифт первый, запасные остаются; кавычка и обратная черта в имени стек не ломают', () => {
    assert.match(terminalStack('Fira Code'), /^"Fira Code", 'JetBrains Mono', .*monospace$/);
    assert.match(terminalStack(''), /^'JetBrains Mono', /);
    assert.equal(panelStack('A"; color: red \\'), '"A\\"; color: red \\\\", system-ui, sans-serif');
    assert.equal(panelStack(''), '', 'без выбора панель наследует шрифт окна');
  });

  it('моноширинный - когда все знаки одной ширины', () => {
    assert.equal(isMonospace(() => 19.2), true);
    assert.equal(isMonospace((text) => (text === 'i' ? 8 : 19.2)), false);
    assert.equal(isMonospace(() => 0), false);
  });

  it('семейства без повторов и служебных, вложенный JetBrains Mono есть всегда', () => {
    const groups = groupFamilies(['Ubuntu', 'Hack', '.SF NS', 'Hack', BUNDLED_FONT, 'Arial', ''], (family) => family === 'Hack');
    assert.deepEqual(groups, { mono: ['Hack', BUNDLED_FONT], other: ['Arial', 'Ubuntu'] });
    assert.deepEqual(groupFamilies([], () => false), { mono: [BUNDLED_FONT], other: [] });
  });

  it('хранилище окна недоступно: выбор действует до закрытия окна', () => {
    assert.equal(loadFamily('tree'), '');
    saveFamily('tree', 'Hack');
    assert.equal(loadFamily('tree'), 'Hack');
    assert.equal(loadFamily('sessions'), '', 'места независимы');
  });
});
