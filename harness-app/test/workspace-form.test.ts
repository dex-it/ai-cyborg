import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canCreateWorkspace, defaultWorkspaceFile, fileAfterDir, fileAfterEdit, fileAfterName, initialFileField, withDirectory } from '../src/renderer/workspace-form.ts';

describe('путь файла нового воркспейса (FR-1030)', () => {
  it('имя файла из имени воркспейса без запрещённых знаков; из одних запрещённых - пусто', () => {
    assert.equal(defaultWorkspaceFile('команда 1', '/home/u', '/'), '/home/u/команда 1.cyws');
    assert.equal(defaultWorkspaceFile('a/b:c*?"<>|\\d', '/home/u', '/'), '/home/u/abcd.cyws');
    assert.equal(defaultWorkspaceFile(' // ', '/home/u', '/'), '');
  });

  it('следует за именем, пока файл не правили', () => {
    let field = fileAfterName(initialFileField('/home/u'), 'one', '/');
    assert.equal(field.value, '/home/u/one.cyws');
    field = fileAfterEdit(field, '/tmp/x.cyws');
    assert.equal(fileAfterName(field, 'two', '/').value, '/tmp/x.cyws');
  });

  it('«Папка…» меняет только папку и не считается правкой файла', () => {
    const named = fileAfterDir(initialFileField('/home/u'), 'one', '/work', '/');
    assert.deepEqual([named.value, named.edited], ['/work/one.cyws', false]);
    assert.equal(fileAfterName(named, 'two', '/').value, '/work/two.cyws');
    assert.equal(fileAfterDir(initialFileField('/home/u'), '', '/work', '/').value, '/work/workspace.cyws');
    assert.equal(fileAfterDir(fileAfterEdit(named, '/a/mine.cyws'), 'one', '/b/', '/').value, '/b/mine.cyws');
    assert.equal(withDirectory('C:\\a\\x.cyws', 'D:\\', '\\'), 'D:\\x.cyws');
  });

  it('«Создать» без имени или файла недоступна', () => {
    assert.equal(canCreateWorkspace('a', '/x.cyws'), true);
    assert.equal(canCreateWorkspace(' ', '/x.cyws'), false);
    assert.equal(canCreateWorkspace('a', ' '), false);
  });
});
