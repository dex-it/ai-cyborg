import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { ActionApprovals } from '../src/main/action-approvals';
import { resolveActions } from '../src/main/action-layers';
import { MODE_REFUSAL } from '../src/main/commands';
import { ButtonsService, type ButtonsNotice } from '../src/main/buttons-service';
import { layerRig } from './layer-rig';

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function rig(opts: { approvalsFile?: (userData: string) => string } = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-actions-service-'));
  dirs.push(userData);
  const { ws, projects, commands, store, writeOwn, readOwn } = layerRig(userData);
  const approvals = new ActionApprovals(opts.approvalsFile?.(userData) ?? path.join(userData, 'run-approvals.json'));
  let prompts: unknown;
  const notices: ButtonsNotice[] = [];
  const service = new ButtonsService({
    commands,
    prompts: { read: () => ({ raw: prompts }), savePrompts: (p) => { prompts = p; } },
    workspace: () => ({ open: true, name: 'WS', load: () => projects.loadCommands(), save: (c) => projects.saveCommands(c) }),
    mac: false,
    announce: (_caller, notice) => notices.push(notice),
    actions: store,
    approvals,
  });
  const record = (place: string, label: string) => resolveActions(store.load(), false).records.find((r) => r.place === place && r.label === label);
  const save = (layer: 'global' | 'workspace', actions?: unknown[]) =>
    service.save({ scope: layer, commands: layer === 'global' ? (commands.read().raw as unknown[] ?? []) : ((projects.loadCommands() as unknown[]) ?? []), ...(actions ? { actions } : {}), base: { commands: layer === 'global' ? commands.read().raw : projects.loadCommands(), actions: store.snapshot(layer) } });
  return { userData, ws, store, approvals, service, notices, writeOwn, readOwn, record, save, prompts: () => prompts };
}

const TESTS = { place: 'bar', label: 'Тесты', kind: 'console', mode: 'background', text: 'npm test' };
const LINT = { place: 'tree', label: 'Линт', kind: 'console', mode: 'terminal', text: 'eslint {path}', applies: 'file' };

describe('писатель слоёв: «Сохранить» одобряет консольные команды слоя', () => {
  it('ST-22006 AC-10 цель п.6.2: частичная запись воркспейса (только жест) над общей консольной - сохранение воркспейса одобряет её действующий текст; команда только общего слоя - нет', () => {
    const r = rig();
    r.writeOwn('global', [LINT, { ...TESTS, place: 'bar', label: 'Сборка', text: 'npm run build' }]);
    assert.deepEqual(r.save('workspace', [{ place: 'tree', label: 'Линт', gesture: 'alt+left' }]), {});
    assert.equal(r.record('tree', 'Линт')?.gesture, 'alt+left');
    assert.equal(r.approvals.has('eslint {path}'), true);
    assert.equal(r.approvals.has('npm run build'), false);
  });

  it('ST-22006 AC-16: консольная запись только воркспейса не одобряется сохранением общего слоя', () => {
    const r = rig();
    r.writeOwn('workspace', [TESTS]);
    assert.deepEqual(r.save('global', []), {});
    assert.equal(r.approvals.has('npm test'), false);
    assert.deepEqual(r.save('workspace', [TESTS]), {});
    assert.equal(r.approvals.has('npm test'), false);
  });

  it('FR-22017: сохранение слоя проекта одобряет только команды, добавленные или изменённые в этом сохранении; пришедшие с диска (из репозитория) - нет', () => {
    const r = rig();
    r.writeOwn('workspace', [TESTS]);
    assert.deepEqual(r.save('workspace', [{ ...TESTS, mode: 'terminal' }, LINT]), {});
    assert.equal(r.approvals.has('npm test'), false);
    assert.equal(r.approvals.has('eslint {path}'), true);
    assert.deepEqual(r.save('workspace', [{ ...TESTS, text: 'npm test -- --bail' }, LINT]), {});
    assert.equal(r.approvals.has('npm test -- --bail'), true);
  });

  it('ST-22006 AC-17: выключенная консольная запись тоже одобряется сохранением', () => {
    const r = rig();
    assert.deepEqual(r.save('workspace', [{ ...TESTS, disabled: true }]), {});
    assert.equal(r.record('bar', 'Тесты'), undefined);
    assert.equal(r.approvals.has('npm test'), true);
  });

  it('ST-22006 AC-11: правка общего файла снаружи после одобрения - новый текст снова не одобрен', () => {
    const r = rig();
    r.writeOwn('global', [LINT]);
    assert.deepEqual(r.save('global'), {});
    assert.equal(r.approvals.has(r.record('tree', 'Линт')?.text ?? ''), true);
    r.writeOwn('global', [{ ...LINT, text: 'eslint --fix {path}' }]);
    assert.equal(r.record('tree', 'Линт')?.text, 'eslint --fix {path}');
    assert.equal(r.approvals.has('eslint --fix {path}'), false);
  });

  it('ST-22006 AC-11: сбой записи одобрений - слой записан, ответ approvalsFailed, команда не одобрена', () => {
    const r = rig({ approvalsFile: (u) => path.join(u, 'commands-as-dir', 'run-approvals.json') });
    fs.writeFileSync(path.join(r.userData, 'commands-as-dir'), 'файл, а не каталог');
    assert.deepEqual(r.save('workspace', [TESTS]), { approvalsFailed: true });
    assert.equal(r.record('bar', 'Тесты')?.kind, 'console');
    assert.equal(r.approvals.has('npm test'), false);
  });

  it('цель п.5b: файл действий изменили на диске после открытия окна - отказ, файлы не затёрты', () => {
    const r = rig();
    const base = { commands: undefined, actions: r.store.snapshot('workspace') };
    r.writeOwn('workspace', [LINT]);
    const reply = r.service.save({ scope: 'workspace', commands: [], actions: [TESTS], base });
    assert.equal(reply.error, 'Кнопки изменились на диске после открытия окна');
    assert.deepEqual(r.readOwn('workspace').map((e) => e.label), ['Линт']);
    const commandsChanged = r.store.snapshot('workspace');
    r.store.saveLayer('workspace', { commands: [{ label: 'Внешняя', text: 'в' }], actions: { version: 1, entries: [LINT] } });
    assert.equal(r.service.save({ scope: 'workspace', commands: [], actions: [LINT], base: { commands: undefined, actions: commandsChanged } }).error, 'Кнопки изменились на диске после открытия окна');
  });

  it('FR-22017: commands:save не одобряет', () => {
    const r = rig();
    r.writeOwn('workspace', [TESTS]);
    assert.deepEqual(r.service.saveText(JSON.stringify([{ label: 'Деплой', text: 'д' }]), 'workspace'), {});
    assert.equal(r.record('bar', 'Деплой')?.text, 'д');
    assert.equal(r.record('bar', 'Тесты')?.kind, 'console');
    assert.equal(r.approvals.has('npm test'), false);
  });

  it('знак режима: текст агенту с «!» или «#» из слоя действий проекта не сохраняется; общий и консольная команда - как раньше', () => {
    const r = rig();
    const agent = { place: 'tree', label: 'К', text: '!id' };
    for (const entry of [agent, { ...agent, text: '#запомни' }, { ...agent, place: 'bar', disabled: true }]) {
      const reply = r.save('workspace', [entry]) as { error?: string };
      assert.ok(reply.error?.includes(MODE_REFUSAL), JSON.stringify([entry, reply]));
    }
    assert.deepEqual(r.readOwn('workspace'), []);
    assert.deepEqual(r.save('global', [agent]), {});
    // Частичная запись проекта над общим пунктом сохраняется: текста в ней нет.
    assert.deepEqual(r.save('workspace', [{ place: 'tree', label: 'К', gesture: 'alt+left' }, { ...TESTS, text: '!make' }]), {});
    assert.equal(r.record('tree', 'К')?.projectRun, true);
  });

  it('запрос с actions без снимка файлов - некорректный, ничего не пишется', () => {
    const r = rig();
    assert.match(r.service.save({ scope: 'workspace', commands: [], actions: [TESTS], base: {} }).error ?? '', /Некорректный запрос/);
    assert.deepEqual(r.readOwn('workspace'), []);
  });
});

describe('писатель слоёв: инструменты сессии над действиями', () => {
  it('ST-22007 AC-1: add_button tree + console принят, уведомление с отменой, list_buttons - «одобрена: нет», ответ называет неодобренность; отмена снимает запись', () => {
    const r = rig();
    const reply = r.service.add(3, { place: 'tree', label: 'Линт', kind: 'console', mode: 'terminal', text: 'eslint {path}', applies: 'file', mask: '*.ts' });
    assert.match(reply, /Пункт дерева «Линт» добавлен в этом проекте/);
    assert.match(reply, /команда не одобрена до согласия при первом запуске либо до сохранения слоя в окне «Кнопки»/);
    assert.deepEqual([r.notices[0].verb, r.notices[0].place, r.notices[0].label, typeof r.notices[0].undo], ['added', 'tree', 'Линт', 'number']);
    const listed = JSON.parse(r.service.list(3)).tree.find((x: { label: string }) => x.label === 'Линт');
    assert.deepEqual([listed.kind, listed.mode, listed.applies, listed.mask, listed.одобрена], ['console', 'terminal', 'file', '*.ts', 'нет']);
    assert.equal(r.approvals.has('eslint {path}'), false);
    assert.deepEqual(r.service.undo(r.notices[0].undo), {});
    assert.equal(r.record('tree', 'Линт'), undefined);
  });

  it('ST-22007 AC-3: сочетание и жест, названные человеком, записываются как даны', () => {
    const r = rig();
    r.service.add(1, { place: 'tree', label: 'Объясни', text: 'объясни {rel}', hotkey: 'Alt+E', gesture: 'alt+left' });
    const rec = r.record('tree', 'Объясни');
    assert.deepEqual([rec?.hotkey, rec?.gesture, rec?.kind], ['Alt+E', 'alt+left', 'agent']);
  });

  it('ST-22007 AC-4 цель п.6.6: текст агенту «!rm» - отказ; консольная «!rm» принята и не одобрена; «/review {rel}» в дереве записан без Enter', () => {
    const r = rig();
    assert.throws(() => r.service.add(1, { place: 'tree', label: 'Удали', text: '!rm {path}' }), /«!»/);
    assert.equal(r.record('tree', 'Удали'), undefined);
    assert.match(r.service.add(1, { place: 'tree', label: 'Удали', kind: 'console', mode: 'background', text: '!rm {path}' }), /не одобрена/);
    assert.equal(r.record('tree', 'Удали')?.text, '!rm {path}');
    r.service.add(1, { place: 'tree', label: 'Ревью', text: '/review {rel}', submit: true });
    assert.equal(r.record('tree', 'Ревью')?.submit, false);
  });

  it('ST-22007 AC-5: вид builtin - отказ; новый текст одобренной команды не одобрен; смена одного mode одобрение сохраняет', () => {
    const r = rig();
    assert.throws(() => r.service.add(1, { place: 'tree', label: 'Х', kind: 'builtin', text: 'x' }), /kind/);
    r.service.add(1, { ...TESTS });
    r.approvals.approve(['npm test']);
    assert.match(r.service.update(1, { place: 'bar', label: 'Тесты', mode: 'terminal' }), /команда одобрена/);
    assert.deepEqual([r.record('bar', 'Тесты')?.mode, r.record('bar', 'Тесты')?.kind], ['terminal', 'console']);
    assert.match(r.service.update(1, { place: 'bar', label: 'Тесты', text: 'npm test -- --watch' }), /не одобрена/);
    const rec = r.record('bar', 'Тесты');
    assert.deepEqual([rec?.kind, rec?.mode, rec?.text], ['console', 'terminal', 'npm test -- --watch']);
    assert.equal(r.approvals.has('npm test -- --watch'), false);
  });

  it('ST-22007 AC-7: list_buttons показывает встроенные пункты дерева и флаг одобрения у консольных', () => {
    const r = rig();
    r.writeOwn('workspace', [TESTS, LINT]);
    r.approvals.approve(['npm test']);
    const list = JSON.parse(r.service.list(1));
    assert.ok(list.tree.filter((x: { kind: string }) => x.kind === 'builtin').length >= 5);
    assert.equal(list.bar.find((x: { label: string }) => x.label === 'Тесты').одобрена, 'да');
    assert.equal(list.tree.find((x: { label: string }) => x.label === 'Линт').одобрена, 'нет');
    assert.equal('одобрена' in list.tree.find((x: { kind: string }) => x.kind === 'builtin'), false);
  });

  it('ST-22007 AC-8: удалённая сессия пишет консольную запись тем же портом (без признака места вызова)', () => {
    const r = rig();
    r.service.add(42, { place: 'bar', label: 'Сборка', kind: 'console', mode: 'background', text: 'make' });
    assert.equal(r.record('bar', 'Сборка')?.kind, 'console');
  });

  it('цель п.7.11: add_button с подписью встроенного пункта дерева - «подпись занята встроенным пунктом»', () => {
    const r = rig();
    const builtin = resolveActions(r.store.load(), false).tree.find((t) => t.record.kind === 'builtin')?.record.label ?? '';
    assert.throws(() => r.service.add(1, { place: 'tree', label: builtin, text: 'x' }), /подпись занята встроенным пунктом/);
    assert.throws(() => r.service.add(1, { place: 'tree', label: builtin.toUpperCase(), text: 'x' }), /подпись занята встроенным пунктом/);
  });

  it('ST-22007 AC-11: место mr с console - «у кнопок запуска сессий вида действия нет»; console без mode - «режим консольной команды не задан»', () => {
    const r = rig();
    assert.throws(() => r.service.add(1, { place: 'mr', label: 'Х', kind: 'console', text: 'x', layer: 'all' }), /у кнопок запуска сессий вида действия нет/);
    assert.throws(() => r.service.add(1, { place: 'bar', label: 'Х', kind: 'console', text: 'x' }), /режим консольной команды не задан/);
    assert.equal(r.record('bar', 'Х'), undefined);
  });

  it('ST-22008 AC-2: кнопки запуска у MR - как прежде, промпт в prompts.json', () => {
    const r = rig();
    assert.match(r.service.add(1, { place: 'mr', label: 'Объясни MR', text: 'объясни {mr_url}', layer: 'all' }), /Объясни MR/);
    assert.deepEqual((r.prompts() as { buttons: unknown[] }).buttons, [{ place: 'mr', label: 'Объясни MR', text: 'объясни {mr_url}' }]);
    assert.deepEqual(r.readOwn('global'), []);
  });
});
