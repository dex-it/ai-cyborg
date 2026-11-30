import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { ActionApprovals } from '../src/main/action-approvals';

let base: string;
let file: string;
beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-approvals-')));
  file = path.join(base, 'action-approvals.json');
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('ActionApprovals', () => {
  it('ST-22006 AC-4: одобрение переживает перезапуск - новый экземпляр на том же файле видит текст без вопроса', () => {
    assert.equal(new ActionApprovals(file).approve(['npm test']), true);
    assert.equal(new ActionApprovals(file).has('npm test'), true);
  });

  it('ST-22006 AC-5: сессия поменяла текст - ключ новый, вопрос; текст вернули - снова одобрен', () => {
    const approvals = new ActionApprovals(file);
    approvals.approve(['./build.sh --fast']);
    assert.equal(approvals.has('./build.sh --fast'), true);
    assert.equal(approvals.has('./build.sh --fast '), false);
    assert.equal(approvals.has('./build.sh --slow'), false);
    assert.equal(approvals.has('./build.sh --fast'), true);
  });

  it('ST-22006 AC-12: 1001-е одобрение вытесняет самое раннее, остальные 1000 действуют', () => {
    const approvals = new ActionApprovals(file);
    const texts = Array.from({ length: 1001 }, (_, i) => `echo ${i}`);
    approvals.approve(texts.slice(0, 1000));
    assert.equal(approvals.has('echo 0'), true);
    approvals.approve([texts[1000]]);
    assert.equal(approvals.has('echo 0'), false);
    for (let i = 1; i <= 1000; i++) assert.equal(approvals.has(`echo ${i}`), true, `echo ${i}`);
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).approved).length, 1000);
  });

  it('ST-22006 AC-13: повреждённый файл читается пустым - команда спрашивает; после согласия запись заменяет повреждение', () => {
    fs.writeFileSync(file, '{не json');
    const approvals = new ActionApprovals(file);
    assert.equal(approvals.has('npm test'), false);
    assert.equal(approvals.approve(['npm test']), true);
    assert.equal(approvals.has('npm test'), true);
  });

  it('ST-22006 AC-13: запись одобрения не удалась - запуск не запоминается, следующий запуск спросит снова', () => {
    const approvals = new ActionApprovals(path.join(base, 'missing-dir', 'approvals.json'));
    assert.equal(approvals.approve(['npm test']), false);
    assert.equal(approvals.has('npm test'), false);
  });

  it('цель п.6.1: одобрение только по тексту - правка файла, на который ссылается текст, не сбрасывает одобрение', () => {
    const script = path.join(base, 'x.sh');
    fs.writeFileSync(script, 'echo one\n');
    const approvals = new ActionApprovals(file);
    approvals.approve(['./x.sh']);
    fs.writeFileSync(script, 'rm -rf /\n');
    assert.equal(approvals.has('./x.sh'), true);
  });

  it('цель п.6.1: в файле одобрений нет текста команды и значений - только sha256 текста', () => {
    new ActionApprovals(file).approve(['deploy --token secret-value']);
    const raw = fs.readFileSync(file, 'utf8');
    assert.equal(raw.includes('secret-value'), false);
    assert.equal(raw.includes('deploy'), false);
    assert.ok(raw.includes(sha('deploy --token secret-value')));
  });

  it('цель п.7.7: повторное одобрение освежает место ключа - при вытеснении уходит самое давнее, не освежённое', () => {
    const approvals = new ActionApprovals(file, 3);
    approvals.approve(['a', 'b', 'c']);
    approvals.approve(['a']);
    approvals.approve(['d']);
    assert.equal(approvals.has('b'), false);
    assert.equal(approvals.has('a'), true);
    assert.equal(approvals.has('c'), true);
    assert.equal(approvals.has('d'), true);
  });

  it('цель п.7.7: нечитаемый файл одобрений читается пустым - и файлы не нужной формы тоже', () => {
    for (const body of ['', '[]', 'null', '{"version":2,"approved":{}}', '{"version":1,"approved":[]}']) {
      fs.writeFileSync(file, body);
      assert.equal(new ActionApprovals(file).has('npm test'), false, body);
    }
  });
});
