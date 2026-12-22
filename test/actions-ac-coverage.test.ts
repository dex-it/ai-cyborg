import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

// Корень репозитория: `npm test` запускается из корня (как в static-guards.test.ts).
const root = process.cwd();

/** Исключения: критерий, который проверяется вручную. Заполняет оркестратор. */
const MANUAL: Record<string, string> = {};

/** Критерии приёмки историй ST-22001..ST-22008: id вида «ST-22003 AC-1» -> номер в файле истории. */
function criteria(): string[] {
  const dir = path.join(root, 'docs/01-product/22-actions/stories');
  const files = fs.readdirSync(dir).filter((name) => /^ST-2200[1-8]/.test(name)).sort();
  return files.flatMap((name) => {
    const story = /^ST-(2200\d)/.exec(name)![1];
    const lines = fs.readFileSync(path.join(dir, name), 'utf8').split('\n');
    return lines.flatMap((line) => {
      const m = /^- \*\*AC-(\d+)\.\*\*/.exec(line);
      return m ? [`ST-${story} AC-${m[1]}`] : [];
    });
  });
}

/** Имена тестов test('...') и it('...') из test/ и src/ (файлы *.test.ts). */
function testNames(): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.test.ts')) files.push(full);
    }
  };
  walk(path.join(root, 'test'));
  walk(path.join(root, 'src'));
  return files.flatMap((file) => {
    const text = fs.readFileSync(file, 'utf8');
    return [...text.matchAll(/\b(?:it|test)\(\s*(['"`])((?:(?!\1)[^\n])*)\1/g)].map((m) => m[2]);
  });
}

describe('покрытие критериев приёмки историй ST-22001..ST-22008 тестами', () => {
  it('в историях 102 критерия', () => {
    assert.equal(criteria().length, 102);
  });

  it('каждый критерий назван в имени теста как «ST-2200K AC-N» (точное совпадение номера)', () => {
    const names = testNames();
    const missing = criteria().filter((id) => {
      if (MANUAL[id]) return false;
      const exact = new RegExp(`${id}(?!\\d)`);
      return !names.some((name) => exact.test(name));
    });
    assert.deepEqual(missing, [], `нет теста с id критерия: ${missing.join(', ')}`);
  });
});
