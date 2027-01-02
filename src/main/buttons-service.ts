// Единственный писатель кнопок (фича 12): запись из окна, меню полосы и инструменты сессии идут через те же проверки и сжатие слоя.

import { checkLayer, canonicalJson, compactLayer, layerOrder, MAX_COMMANDS_TEXT, resolveBar, sameEntry, sameLabel, type ActionsConfig, type BarRow, type ButtonIssue, type FileLayer } from './commands';
import { checkActionsLayer, mergeLayer, resolveActions, splitLayer } from './action-layers';
import type { ActionApprovals } from './action-approvals';
import type { ActionStore, LayerSnapshot } from './action-store';
import type { ActionEntry, ActionPlace } from '../shared/actions';
import { BUILTIN_LAUNCH, compactPrompts, DEFAULT_PROMPTS, MAX_PROMPTS_TEXT, parseLaunchButtons, type LaunchPlace, type PromptId } from './prompts';
import { modelText } from './suggestions';
import {
  addButton,
  addLaunchButton,
  buttonsView,
  layerCtx,
  promptsProblem,
  renameButton,
  resetField,
  setBuiltinPrompt,
  setDisabled,
  setFields,
  updateLaunchButton,
  validateButtonCall,
  CONSOLE_NO_MODE,
  actionCtx,
  actionRows,
  addAction,
  approvalTexts,
  renameAction,
  resetActionField,
  setActionDisabled,
  setActionFields,
  type ActionCtx,
  type ActionOp,
  type ActionPatch,
  type BarPatch,
  type ButtonCall,
  type ButtonsState,
  type OpResult,
} from '../shared/buttons';

export const UNDO_LOG_MAX = 50;

export interface ButtonsNotice {
  verb: 'added' | 'changed' | 'disabled' | 'enabled';
  place: ButtonCall['place'];
  label: string;
  hotkey?: string;
  took?: string[];
  undo: number;
  layer: 'workspace' | 'all';
  /** Запись ушла в проект, которого в главном окне сейчас нет. */
  project?: string;
}

export interface ButtonsSaveRequest {
  scope: FileLayer;
  commands: unknown[];
  /** Записи своего файла слоя (фича 22); нет - свой файл остаётся как на диске. */
  actions?: (ActionEntry & { after?: string | null })[];
  prompts?: Record<string, unknown>;
  /** actions - снимок обоих файлов слоя при открытии окна: расхождение любого из них - отказ. */
  base: { commands: unknown; prompts?: unknown; actions?: LayerSnapshot };
}

export interface ButtonsSaveReply {
  error?: string;
  issues?: ButtonIssue[];
  /** Слой записан, а одобрения - нет: консольные команды слоя остались неодобренными. */
  approvalsFailed?: true;
  /** Подстановки дерева у кнопки полосы: запись идёт, текст уйдёт как есть (D-32). */
  warnings?: ButtonIssue[];
}

export interface ButtonsDeps {
  commands: { read(): { raw: unknown; problem?: string }; saveCommands(commands: unknown[]): void };
  prompts: { read(): { raw: unknown; problem?: string }; savePrompts(prompts: Record<string, unknown>): void };
  /** Текущий проект: проектов нет - слой проекта недоступен. */
  workspace(): { open: boolean; id?: string; name: string | null; load(): unknown; save(commands: unknown[]): void };
  mac: boolean;
  announce?(notice: ButtonsNotice): void;
  /** Исполняет fn так, будто текущий проект - названный; проекта нет - исключение. */
  inProject?<T>(id: string, fn: () => T): T;
  /** Фича 22: оба файла слоя (commands и свой файл действий); нет - прежняя запись только кнопок полосы. */
  actions?: Pick<ActionStore, 'load' | 'snapshot' | 'saveLayer'>;
  /** Одобрения консольных команд: «Сохранить» одобряет, list_buttons показывает. */
  approvals?: Pick<ActionApprovals, 'has' | 'approve'>;
}

type Planned = Pick<ButtonCall, 'kind' | 'mode' | 'submit'>;

interface Done {
  message: string;
  notice: ButtonsNotice;
}

interface JournalEntry {
  file: 'bar' | 'prompts' | 'actions';
  layer: FileLayer;
  /** Проект вызова: отмена правит его слой, даже если в окне уже другой. */
  project?: string;
  /** Ключ записи: подпись кнопки полосы, id встроенного промпта или «место:подпись» своей кнопки запуска. */
  key: string;
  oldKey?: string;
  before: unknown;
  after: unknown;
  beforeIndex: number;
  done: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const norm = (value: unknown): string => canonicalJson(value ?? null) ?? 'null';
const messageOf = (issues: ButtonIssue[]): string => issues.map((i) => i.message).join('\n');
const labelAt = (entries: readonly unknown[], label: string): number => entries.findIndex((e) => isRecord(e) && typeof e.label === 'string' && sameLabel(e.label, label));
const NOT_OPEN = 'Проект не выбран';
const ORIGIN = { builtin: 'builtin', global: 'all', workspace: 'workspace' } as const;

// Кнопка от инструмента остаётся надолго: ведущий «#» судится строже предложений модели, по образцу validateSend.
function toolText(text: string, submit: boolean): { refuse: string } | { submit: boolean; note?: string } {
  const filtered = modelText(text, submit);
  if ('refuse' in filtered || !text.trim().startsWith('#')) return filtered;
  return { submit: false, note: 'текст начинается с «#»: кнопка только вставляет, Enter нажмите сами' };
}

function effectiveSubmit(call: ButtonCall, current: string | undefined): boolean | undefined {
  if (call.text === undefined && call.submit === undefined) return undefined;
  const filtered = toolText(call.text ?? current ?? '', call.submit ?? false);
  return 'submit' in filtered && filtered.submit;
}

const CHANGED = 'Кнопки изменились на диске после открытия окна';
export const NOT_APPROVED = 'команда не одобрена до согласия при первом запуске либо до сохранения слоя в окне «Кнопки»';
const isSnapshot = (v: unknown): v is LayerSnapshot => isRecord(v) && typeof v.commands === 'string' && typeof v.actions === 'string';
const keyOf = (place: ActionPlace, label: string): string => `${place}:${label}`;
const splitKey = (key: string): { place: ActionPlace; label: string } => {
  const [place, ...rest] = key.split(':');
  return { place: place as ActionPlace, label: rest.join(':') };
};
const findAction = (entries: readonly ActionEntry[], place: ActionPlace, label: string): number => entries.findIndex((e) => e.place === place && sameLabel(e.label, label));

/** Сжатие слоя как у прежней полосы: запись кнопки полосы вида agent - к полям, отличным от нижних; ссылка без полей уходит, если порядок места не меняется. Консольные и записи дерева не сжимаются. */
function compactActions(entries: ActionEntry[], belowBar: readonly BarRow[], mac: boolean): ActionEntry[] {
  const base = (label: string): BarRow | undefined => belowBar.find((b) => sameLabel(b.label, label));
  let kept = entries.map((e): ActionEntry => {
    const below = base(e.label);
    if (e.place !== 'bar' || e.kind === 'console' || e.mode !== undefined || !below || below.kind === 'console') return e;
    const plain = { label: e.label, ...(e.text !== undefined ? { text: e.text } : {}), ...(e.submit !== undefined ? { submit: e.submit } : {}), ...(e.hotkey !== undefined ? { hotkey: e.hotkey } : {}), ...(e.description !== undefined ? { description: e.description } : {}), ...(e.disabled !== undefined ? { disabled: e.disabled } : {}) };
    const [compact] = compactLayer([plain], belowBar, mac);
    return { place: 'bar', ...(compact ?? { label: e.label }) };
  });
  const order = (list: ActionEntry[]): string => layerOrder(list.filter((e) => e.place === 'bar'), belowBar).join('\n');
  const wanted = order(kept);
  for (const item of [...kept]) {
    if (item.place !== 'bar' || Object.keys(item).length !== 2 || !base(item.label)) continue;
    const without = kept.filter((other) => other !== item);
    if (order(without) === wanted) kept = without;
  }
  return kept;
}

export class ButtonsService {
  private readonly journal = new Map<number, JournalEntry>();
  private nextUndo = 1;
  /** Проект, названный вызовом инструмента. */
  private named: string | undefined;

  constructor(private readonly deps: ButtonsDeps) {}

  // ---------- состояние ----------

  /** problem - сбой commands.json (мешает кнопкам полосы), promptsProblem - сбой prompts.json (мешает кнопкам запуска): полоса файла промптов не касается. */
  private state(): { state: ButtonsState; problem?: string; promptsProblem?: string } {
    const global = this.deps.commands.read();
    const prompts = this.deps.prompts.read();
    const ws = this.deps.workspace();
    return {
      state: { commands: { global: global.raw, workspace: ws.open ? ws.load() : undefined }, prompts: prompts.raw, hasWorkspace: ws.open, mac: this.deps.mac },
      ...(global.problem ? { problem: global.problem } : {}),
      ...(prompts.problem ? { promptsProblem: prompts.problem } : {}),
    };
  }

  private rawLayer(layer: FileLayer): unknown {
    return layer === 'global' ? this.deps.commands.read().raw : this.deps.workspace().load();
  }

  // ---------- запись слоя ----------

  /** Проверка и сжатие слоя до записи: отказ - issues, файлы не меняются. */
  private prepare(layer: FileLayer, raw: unknown): { entries: unknown[] } | { error: string; issues?: ButtonIssue[] } {
    const { state, problem } = this.state();
    if (layer === 'workspace' && !state.hasWorkspace) return { error: NOT_OPEN };
    if (problem) return { error: problem };
    if (JSON.stringify(raw ?? null).length > MAX_COMMANDS_TEXT) return { error: 'Некорректный текст кнопок' };
    const checked = checkLayer(layer, raw, state.commands, state.mac);
    return checked.ok ? { entries: checked.entries } : { error: messageOf(checked.issues), issues: checked.issues };
  }

  private writeBar(layer: FileLayer, entries: unknown[]): void {
    if (layer === 'global') this.deps.commands.saveCommands(entries);
    else this.deps.workspace().save(entries);
  }

  private guard<T>(fn: () => T): T | { error: string } {
    try {
      return fn();
    } catch (error) {
      return { error: (error as Error).message };
    }
  }

  // ---------- окно ----------

  /** Запись из окна: слой и, в общем слое, файл промптов. base - файлы, как их прочитало окно: расхождение - отказ. */
  save(request: unknown): ButtonsSaveReply {
    if (!isRecord(request) || !Array.isArray(request.commands) || !isRecord(request.base)) return { error: 'Некорректный запрос кнопок' };
    const { scope, commands, prompts, base } = request;
    if (scope !== 'global' && scope !== 'workspace') return { error: 'Неизвестный набор кнопок' };
    if (scope === 'workspace' && prompts !== undefined) return { error: 'Кнопки запуска сессий правятся только во всех проектах' };
    if (prompts !== undefined && !isRecord(prompts)) return { error: 'Некорректный текст промптов' };
    if (this.deps.actions) {
      const own = request.actions;
      const snap = base.actions;
      if (own !== undefined && (!Array.isArray(own) || !isSnapshot(snap))) return { error: 'Некорректный запрос кнопок' };
      return this.saveActions(this.deps.actions, scope, commands, own as unknown[] | undefined, own !== undefined ? { actions: snap as LayerSnapshot } : { commands: base.commands }, prompts as Record<string, unknown> | undefined, base.prompts, true);
    }
    if (norm(this.rawLayer(scope)) !== norm(base.commands)) return { error: 'Кнопки изменились на диске после открытия окна' };
    const wantPrompts = prompts !== undefined ? compactPrompts(prompts) : undefined;
    const current = this.deps.prompts.read();
    if (wantPrompts !== undefined) {
      if (norm(current.raw) !== norm(base.prompts)) return { error: 'Кнопки изменились на диске после открытия окна' };
      if (JSON.stringify(wantPrompts).length > MAX_PROMPTS_TEXT) return { error: 'Некорректный текст промптов' };
    }
    const prepared = this.prepare(scope, commands);
    if ('error' in prepared) return prepared;
    const promptsChanged = wantPrompts !== undefined && norm(wantPrompts) !== norm(compactPrompts(isRecord(current.raw) ? current.raw : {}));
    if (promptsChanged) {
      if (current.problem) return { error: current.problem };
      const problem = promptsProblem(wantPrompts);
      if (problem) return { error: problem, issues: parseLaunchButtons(wantPrompts).issues };
    }
    const failed = this.guard(() => {
      this.writeBar(scope, prepared.entries);
      if (promptsChanged) this.deps.prompts.savePrompts(wantPrompts as Record<string, unknown>);
    });
    return failed && 'error' in failed ? failed : {};
  }

  /** commands:save прежнего вида: текст JSON одного слоя. */
  saveText(text: unknown, scope: unknown): { error?: string; issues?: ButtonIssue[] } {
    if (typeof text !== 'string' || text.length > MAX_COMMANDS_TEXT) return { error: 'Некорректный текст кнопок' };
    if (scope !== 'global' && scope !== 'workspace') return { error: 'Неизвестный набор кнопок' };
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      return { error: `Не JSON: ${(error as Error).message}` };
    }
    if (this.deps.actions) {
      // FR-22017 (D-59): одобряет только «Сохранить» окна «Кнопки», не commands:save.
      const reply = this.saveActions(this.deps.actions, scope, raw, undefined, null, undefined, undefined, false);
      return reply.error ? { error: reply.error, ...(reply.issues ? { issues: reply.issues } : {}) } : {};
    }
    const prepared = this.prepare(scope, raw);
    if ('error' in prepared) return prepared;
    const failed = this.guard(() => this.writeBar(scope, prepared.entries));
    return failed && 'error' in failed ? failed : {};
  }

  /** Выключение из меню полосы: та же операция, что у инструмента, без фильтров и уведомления. */
  apply(request: unknown): { error?: string } {
    if (!isRecord(request) || request.op !== 'disable') return { error: 'Некорректный запрос кнопок' };
    const call = validateButtonCall('disable_button', { place: request.place, label: request.label, layer: request.layer === 'global' ? 'all' : request.layer, disabled: request.disabled });
    if (typeof call === 'string') return { error: call };
    const result = this.guard(() => this.run('disable_button', call));
    return 'error' in result ? result : {};
  }

  // ---------- инструменты ----------

  list(project?: string): string {
    return this.within(project, () => this.listed());
  }

  private listed(): string {
    if (this.deps.actions) return this.listActions(this.deps.actions);
    const { state } = this.state();
    const layer: FileLayer = state.hasWorkspace ? 'workspace' : 'global';
    const view = buttonsView(state, layer);
    const entryLayers = (label: string): ('all' | 'workspace')[] =>
      (['global', 'workspace'] as const).filter((l) => Array.isArray(state.commands[l]) && (state.commands[l] as unknown[]).some((e) => isRecord(e) && typeof e.label === 'string' && sameLabel(e.label, label))).map((l) => (l === 'global' ? 'all' : 'workspace'));
    const out: Record<string, unknown> = { workspace: this.deps.workspace().name, layer: state.hasWorkspace ? 'workspace' : 'all' };
    for (const group of view.groups) {
      out[group.place] = group.rows.map((r) => {
        const changed = r.kind === 'bar' ? entryLayers(r.label) : r.from.text === 'global' && r.builtinId ? ['all'] : [];
        return {
          label: r.label,
          [r.kind === 'bar' ? 'text' : 'prompt']: r.text,
          ...(r.kind === 'bar' ? { submit: r.submit } : {}),
          ...(r.hotkey ? { hotkey: r.hotkey } : {}),
          ...(r.description ? { description: r.description } : {}),
          origin: ORIGIN[r.origin],
          ...(r.disabled ? { disabled: true } : {}),
          ...(changed.length ? { changed_in: changed } : {}),
          ...(r.hotkeyLostTo ? { hotkey_given_to: r.hotkeyLostTo } : {}),
          ...(r.issue ? { problem: r.issue } : {}),
        };
      });
    }
    return JSON.stringify(out, null, 1);
  }

  add(args: unknown, project?: string): string {
    return this.tool('add_button', args, project);
  }

  update(args: unknown, project?: string): string {
    return this.tool('update_button', args, project);
  }

  disable(args: unknown, project?: string): string {
    return this.tool('disable_button', args, project);
  }

  /** Все проверки вызова без записи; в ответе вид, режим и отправка - какими станут. Отказ - исключение. */
  check(name: string, args: unknown, project?: string): ButtonCall {
    const call = this.parse(name, args);
    return { ...call, ...this.within(project, () => this.run(name, call, true)) };
  }

  tool(name: string, args: unknown, project?: string): string {
    const call = this.parse(name, args);
    const { message, notice } = this.within(project, () => this.run(name, call));
    const elsewhere = notice.layer === 'workspace' && project !== undefined && project !== this.deps.workspace().id;
    this.deps.announce?.(elsewhere ? { ...notice, project: this.within(project, () => this.deps.workspace().name ?? '') } : notice);
    return message;
  }

  private parse(name: string, args: unknown): ButtonCall {
    const call = validateButtonCall(name, args);
    if (typeof call === 'string') throw new Error(`${name}: ${call}`);
    return call;
  }

  private within<T>(project: string | undefined, fn: () => T): T {
    if (project === undefined || !this.deps.inProject) return fn();
    this.named = project;
    try {
      return this.deps.inProject(project, fn);
    } finally {
      this.named = undefined;
    }
  }

  private where(layer: FileLayer): string {
    if (layer === 'global') return 'во всех проектах';
    return this.named === undefined ? 'в этом проекте' : `в проекте «${this.deps.workspace().name}»`;
  }

  /** Одна операция над одной записью одного слоя; отказ - исключение с названием кнопки и поля. */
  private run(name: string, call: ButtonCall): Done;
  private run(name: string, call: ButtonCall, dry: true): Planned;
  private run(name: string, call: ButtonCall, dry = false): Done | Planned {
    if (call.place === 'bar' || call.place === 'tree') {
      if (this.deps.actions) return this.runAction(name, call, this.deps.actions, dry);
      if (call.place === 'tree' || call.kind !== undefined || call.mode !== undefined) throw new Error(`«${call.label}», place: действий дерева и консольных команд здесь нет: нет файла действий`);
    }
    const { state, problem, promptsProblem } = this.state();
    const { place, label } = call;
    if (place === 'bar' ? problem : promptsProblem) throw new Error((place === 'bar' ? problem : promptsProblem) as string);
    const refuse = (field: string, reason: string): never => {
      throw new Error(`«${label}», ${field}: ${reason}`);
    };
    if (place !== 'bar') return this.runLaunch(name, call, state, dry);
    const layer: FileLayer = call.layer === 'all' ? 'global' : 'workspace';
    if (layer === 'workspace' && !state.hasWorkspace) refuse('layer', NOT_OPEN);
    const own = this.rawLayer(layer);
    const ownCheck = checkLayer(layer, own ?? [], state.commands, state.mac);
    if (!ownCheck.ok) refuse('слой', `в слое есть негодные записи, поправьте их в окне «Кнопки…»: ${messageOf(ownCheck.issues)}`);
    const ctx = layerCtx(state, layer);
    const all = resolveBar(state.commands, state.mac).rows;
    const existing = all.find((r) => sameLabel(r.label, label));
    let notes: string[] = [];
    let result: OpResult;
    let verb: ButtonsNotice['verb'] = 'changed';
    let finalLabel = existing?.label ?? label;
    const text = call.text;
    if (text !== undefined) {
      const filtered = toolText(text, call.submit ?? false);
      if ('refuse' in filtered) refuse('text', filtered.refuse);
    }
    if (name === 'add_button') {
      if (existing) refuse('label', `кнопка «${existing.label}» уже есть (${ORIGIN[existing.origin]}): поменять её - update_button, включить - disable_button с disabled: false`);
      if (text === undefined) refuse('text', 'нужен text');
      const filtered = toolText(text as string, call.submit ?? false) as { submit: boolean; note?: string };
      if (filtered.note) notes.push(filtered.note);
      result = addButton(ctx, { label, text: text as string, submit: filtered.submit, ...(call.hotkey ? { hotkey: call.hotkey } : {}), ...(call.description ? { description: call.description } : {}) });
      verb = 'added';
    } else if (name === 'update_button') {
      if (!existing) return refuse('label', `кнопки нет: завести её - add_button`);
      let entries: unknown[] = ctx.entries;
      let at = ctx;
      const step = (op: OpResult): void => {
        if (!op.ok) refuse(op.field ?? 'label', op.error);
        entries = (op as { entries: unknown[] }).entries;
        at = { ...ctx, entries };
      };
      if (call.newLabel !== undefined) {
        const renamed = renameButton(at, label, call.newLabel);
        if (!renamed.ok) refuse('new_label', 'подпись унаследованной кнопки не меняется: заведите новую - add_button, а эту выключите - disable_button');
        step(renamed);
        finalLabel = call.newLabel;
      }
      // У кнопки полосы проверка вызова пускает в reset только прежние поля.
      for (const field of call.reset ?? []) step(resetField(at, finalLabel, field as 'text' | 'submit' | 'hotkey' | 'description'));
      const patch: BarPatch = {};
      if (text !== undefined) {
        const filtered = toolText(text, call.submit ?? false) as { submit: boolean; note?: string };
        patch.text = text;
        patch.submit = filtered.submit || undefined;
        if (filtered.note) notes.push(filtered.note);
        else if (!filtered.submit) notes.push('кнопка только вставляет текст: Enter нажмите сами (submit: true отправляет с Enter)');
      } else if (call.submit !== undefined) {
        const effective = call.text ?? existing.text;
        const filtered = toolText(effective, call.submit) as { submit: boolean; note?: string };
        patch.submit = filtered.submit;
        if (filtered.note) notes.push(filtered.note);
      }
      if (call.hotkey !== undefined) patch.hotkey = call.hotkey;
      if (call.description !== undefined) patch.description = call.description;
      if (Object.keys(patch).length) step(setFields(at, finalLabel, patch));
      result = { ok: true, entries };
    } else {
      if (!existing) return refuse('label', 'кнопки нет');
      const off = call.disabled ?? true;
      result = setDisabled(ctx, label, off);
      verb = off ? 'disabled' : 'enabled';
    }
    if (!result.ok) return refuse(result.field ?? 'label', result.error);
    const prepared = this.prepare(layer, result.entries);
    if ('error' in prepared) {
      const first = 'issues' in prepared && prepared.issues?.[0];
      if (first) refuse(first.field ?? 'запись', first.message);
      throw new Error(prepared.error);
    }
    const before = ctx.entries.findIndex((e) => isRecord(e) && typeof e.label === 'string' && sameLabel(e.label, label));
    const afterIndex = labelAt(prepared.entries, finalLabel);
    if (dry) return { kind: 'agent', submit: effectiveSubmit(call, existing?.text) };
    const written = this.guard(() => this.writeBar(layer, prepared.entries));
    if (written && 'error' in written) throw new Error(written.error);
    const entry: JournalEntry = { file: 'bar', layer, key: finalLabel, ...(finalLabel !== label ? { oldKey: label } : {}), before: before >= 0 ? ctx.entries[before] : undefined, after: afterIndex >= 0 ? prepared.entries[afterIndex] : undefined, beforeIndex: before >= 0 ? before : ctx.entries.length, done: false };
    const undo = this.remember(entry);
    const after = resolveBar({ global: layer === 'global' ? prepared.entries : state.commands.global, workspace: layer === 'workspace' ? prepared.entries : state.commands.workspace }, state.mac).rows;
    const row = after.find((r) => sameLabel(r.label, finalLabel));
    const lostBefore = new Set(all.filter((r) => r.hotkeyLostTo).map((r) => r.label));
    const took = row && !row.disabled ? (row.hotkeyTakenFrom ?? []).filter((l) => !lostBefore.has(l)) : [];
    const hotkey = row && !row.disabled && !row.hotkeyLostTo ? row.hotkey : undefined;
    const where = this.where(layer);
    const verbText = { added: 'добавлена', changed: 'изменена', disabled: 'выключена', enabled: 'включена' }[verb];
    if (took.length) notes = [...notes, `сочетание ${hotkey} забрано у ${took.map((l) => `«${l}»`).join(', ')}`];
    return {
      message: [`Кнопка «${finalLabel}» ${verbText} ${where}.`, ...notes].join(' '),
      notice: { verb, place, label: finalLabel, ...(hotkey ? { hotkey } : {}), ...(took.length ? { took } : {}), undo, layer: call.layer },
    };
  }

  private runLaunch(name: string, call: ButtonCall, state: ButtonsState, dry: boolean): Done | Planned {
    const { place, label } = call;
    const refuse = (field: string, reason: string): never => {
      throw new Error(`«${label}», ${field}: ${reason}`);
    };
    const resetOf = (field: string): ('text' | 'description')[] => {
      const fields = call.reset ?? [];
      if (fields.some((f) => f !== 'text' && f !== 'description')) refuse(field, 'у кнопок запуска сбрасываются text и description');
      return fields as ('text' | 'description')[];
    };
    if (call.layer !== 'all') refuse('layer', 'кнопки MR, задачи и Jira бывают только во всех проектах: скажи это человеку и повтори с layer: "all"');
    for (const f of ['submit', 'hotkey'] as const) if (call[f] !== undefined) refuse(f, 'у кнопок запуска сессий этого поля нет');
    const lp = place as LaunchPlace;
    const builtin = BUILTIN_LAUNCH[lp].find((b) => sameLabel(b.label, label));
    const prompts = this.deps.prompts.read();
    const view = buttonsView(state, 'global').groups.find((g) => g.place === place)?.rows ?? [];
    const existing = view.find((r) => sameLabel(r.label, label));
    if (call.text !== undefined) {
      const filtered = modelText(call.text, false);
      if ('refuse' in filtered) refuse('text', filtered.refuse);
      if (call.text.trim().startsWith('#')) refuse('text', 'промпт не может начинаться с «#»: это команда Claude Code, а не задание сессии');
    }
    let next: Record<string, unknown> | null;
    let verb: ButtonsNotice['verb'] = 'changed';
    let key: string;
    let finalLabel = label;
    if (name === 'add_button') {
      if (existing) refuse('label', `кнопка «${existing.label}» уже есть (${ORIGIN[existing.origin]}): поменять её - update_button, включить - disable_button с disabled: false`);
      if (call.text === undefined) refuse('text', 'нужен text');
      next = addLaunchButton(prompts.raw, { place: lp, label, text: call.text as string, ...(call.description ? { description: call.description } : {}) });
      verb = 'added';
      key = `${place}:${label}`;
    } else if (builtin) {
      if (name === 'disable_button') return refuse('disabled', 'встроенные кнопки запуска не выключаются');
      if (call.newLabel !== undefined) refuse('new_label', 'подпись встроенной кнопки не меняется');
      key = builtin.id;
      const patch: { text?: string; description?: string } = {};
      for (const f of resetOf('reset')) patch[f] = DEFAULT_PROMPTS[builtin.id][f];
      if (call.text !== undefined) patch.text = call.text;
      if (call.description !== undefined) patch.description = call.description;
      next = setBuiltinPrompt(prompts.raw, builtin.id as PromptId, patch);
    } else {
      if (!existing) return refuse('label', 'кнопки нет: завести её - add_button');
      key = `${place}:${existing.label}`;
      if (name === 'disable_button') {
        const off = call.disabled ?? true;
        next = updateLaunchButton(prompts.raw, lp, existing.label, { disabled: off });
        verb = off ? 'disabled' : 'enabled';
      } else {
        const reset = resetOf('reset');
        if (reset.includes('text')) refuse('reset', 'у своей кнопки запуска нет нижнего слоя: text не сбрасывается, его задают или кнопку удаляют');
        next = updateLaunchButton(prompts.raw, lp, existing.label, { ...(reset.includes('description') ? { description: undefined } : {}), ...(call.text !== undefined ? { text: call.text } : {}), ...(call.description !== undefined ? { description: call.description } : {}), ...(call.newLabel !== undefined ? { label: call.newLabel } : {}) });
        if (call.newLabel !== undefined) finalLabel = call.newLabel;
      }
    }
    if (next === null) return refuse('label', 'кнопки нет');
    const wanted = compactPrompts(next);
    const problem = promptsProblem(wanted);
    if (problem) throw new Error(`«${label}»: ${problem}`);
    const read = (root: unknown, k: string): unknown => {
      if (!isRecord(root)) return undefined;
      if (!k.includes(':')) return root[k];
      const list = Array.isArray(root.buttons) ? root.buttons : [];
      const [p, ...l] = k.split(':');
      return list.find((item) => isRecord(item) && item.place === p && typeof item.label === 'string' && sameLabel(item.label, l.join(':')));
    };
    if (dry) return {};
    const written = this.guard(() => this.deps.prompts.savePrompts(wanted));
    if ('error' in (written ?? {})) throw new Error((written as { error: string }).error);
    const finalKey = key.includes(':') ? `${place}:${finalLabel}` : key;
    const undo = this.remember({ file: 'prompts', layer: 'global', key: finalKey, ...(finalKey !== key ? { oldKey: key } : {}), before: read(prompts.raw, key), after: read(wanted, finalKey), beforeIndex: key.includes(':') ? Math.max(0, (isRecord(prompts.raw) && Array.isArray(prompts.raw.buttons) ? prompts.raw.buttons : []).findIndex((item) => isRecord(item) && item.place === key.split(':')[0] && typeof item.label === 'string' && sameLabel(item.label, key.split(':').slice(1).join(':')))) : 0, done: false });
    const verbText = { added: 'добавлена', changed: 'изменена', disabled: 'выключена', enabled: 'включена' }[verb];
    return { message: `Кнопка запуска «${finalLabel}» ${verbText} во всех проектах.`, notice: { verb, place, label: finalLabel, undo, layer: 'all' } };
  }


  // ---------- действия фичи 22: слой из двух файлов ----------

  private actionsState(config: ActionsConfig): ButtonsState {
    return {
      commands: { global: config.global, workspace: config.workspace },
      actions: { global: config.globalActions, workspace: config.workspaceActions },
      prompts: this.deps.prompts.read().raw,
      hasWorkspace: this.deps.workspace().open,
      mac: this.deps.mac,
    };
  }

  /** Набор для записи слоя: нечитаемый файл слоя останавливает запись, а не затирается. */
  private loadActions(store: NonNullable<ButtonsDeps['actions']>, layer: FileLayer): { config: ActionsConfig; state: ButtonsState } | { error: string } {
    if (layer === 'workspace' && !this.deps.workspace().open) return { error: NOT_OPEN };
    const config = store.load();
    if (config.globalProblem) return { error: config.globalProblem };
    const own = layer === 'global' ? config.globalActionsProblem : config.workspaceActionsProblem;
    if (own) return { error: own };
    return { config, state: this.actionsState(config) };
  }

  /** Сжатие, раскладка по двум файлам и запись пары с откатом (ActionStore.saveLayer); base - сверка обоих файлов с диском. */
  private writeActions(store: NonNullable<ButtonsDeps['actions']>, layer: FileLayer, entries: ActionEntry[], config: ActionsConfig, base?: LayerSnapshot): void {
    const ctx = actionCtx(this.actionsState(config), layer);
    store.saveLayer(layer, splitLayer(compactActions(entries, ctx.belowBar, this.deps.mac), ctx.below), base);
  }

  /** «Сохранить» одобряет действующие шаблоны консольных записей сохранённого слоя (FR-22017); слой проекта приходит из репозитория, поэтому в нём - только тексты, которых до сохранения не было. Сбой записи одобрений - false. */
  private approveLayer(store: NonNullable<ButtonsDeps['actions']>, layer: FileLayer, before: ReadonlySet<string>): boolean {
    if (!this.deps.approvals) return true;
    const texts = approvalTexts(this.actionsState(store.load()), layer);
    return this.deps.approvals.approve(layer === 'workspace' ? texts.filter((t) => !before.has(t)) : texts);
  }

  /** base: { actions } - снимок обоих файлов из окна; { commands } - прежний запрос без своего файла; null - сверки нет (текст из редактора). */
  private saveActions(
    store: NonNullable<ButtonsDeps['actions']>,
    scope: FileLayer,
    commands: unknown,
    own: unknown[] | undefined,
    base: { actions: LayerSnapshot } | { commands: unknown } | null,
    prompts: Record<string, unknown> | undefined,
    basePrompts: unknown,
    approve: boolean,
  ): ButtonsSaveReply {
    if (JSON.stringify([commands ?? null, own ?? null]).length > MAX_COMMANDS_TEXT) return { error: 'Некорректный текст кнопок' };
    const loaded = this.loadActions(store, scope);
    if ('error' in loaded) return loaded;
    const { config } = loaded;
    const before = new Set(approvalTexts(loaded.state, scope));
    if (base !== null && 'commands' in base && norm(config[scope]) !== norm(base.commands)) return { error: CHANGED };
    const wantPrompts = prompts !== undefined ? compactPrompts(prompts) : undefined;
    const current = this.deps.prompts.read();
    if (wantPrompts !== undefined) {
      if (norm(current.raw) !== norm(basePrompts)) return { error: CHANGED };
      if (JSON.stringify(wantPrompts).length > MAX_PROMPTS_TEXT) return { error: 'Некорректный текст промптов' };
    }
    const ownFile = own !== undefined ? { version: 1, entries: own } : scope === 'global' ? config.globalActions : config.workspaceActions;
    const merged = mergeLayer(commands, ownFile, scope, this.deps.mac);
    if (merged.issues.length) return { error: messageOf(merged.issues), issues: merged.issues };
    const checked = checkActionsLayer(scope, merged.entries, config, this.deps.mac);
    if (!checked.ok) return { error: messageOf(checked.issues), issues: checked.issues };
    const promptsChanged = wantPrompts !== undefined && norm(wantPrompts) !== norm(compactPrompts(isRecord(current.raw) ? current.raw : {}));
    if (promptsChanged) {
      if (current.problem) return { error: current.problem };
      const problem = promptsProblem(wantPrompts);
      if (problem) return { error: problem, issues: parseLaunchButtons(wantPrompts).issues };
    }
    const failed = this.guard(() => {
      this.writeActions(store, scope, merged.entries, config, base !== null && 'actions' in base ? base.actions : undefined);
      if (promptsChanged) this.deps.prompts.savePrompts(wantPrompts as Record<string, unknown>);
    });
    if (failed && 'error' in failed) return failed;
    const approved = approve ? this.approveLayer(store, scope, before) : true;
    return { ...(approved ? {} : { approvalsFailed: true as const }), ...(checked.warnings.length ? { warnings: checked.warnings } : {}) };
  }

  private listActions(store: NonNullable<ButtonsDeps['actions']>): string {
    const config = store.load();
    const state = this.actionsState(config);
    const layer: FileLayer = state.hasWorkspace ? 'workspace' : 'global';
    const view = buttonsView(state, layer);
    const layers = (['global', 'workspace'] as const).map((l) => ({ l, entries: mergeLayer(config[l], l === 'global' ? config.globalActions : config.workspaceActions, l, state.mac).entries }));
    const out: Record<string, unknown> = { workspace: this.deps.workspace().name, layer: state.hasWorkspace ? 'workspace' : 'all' };
    for (const group of view.groups) {
      out[group.place] = group.rows.map((r) => {
        const action = r.kind === 'launch' ? undefined : r.action;
        const kind = action?.kind ?? (r.kind === 'launch' ? undefined : 'agent');
        const changed = r.kind === 'launch' ? (r.from.text === 'global' && r.builtinId ? ['all'] : []) : layers.filter(({ entries }) => findAction(entries, r.place as ActionPlace, r.label) >= 0).map(({ l }) => (l === 'global' ? 'all' : 'workspace'));
        return {
          label: r.label,
          ...(kind ? { kind } : {}),
          ...(kind === 'builtin' ? {} : { [r.kind === 'launch' ? 'prompt' : 'text']: r.text }),
          ...(kind === 'agent' ? { submit: r.submit } : {}),
          ...(action?.mode ? { mode: action.mode } : {}),
          ...(action?.applies && action.applies !== 'any' ? { applies: action.applies } : {}),
          ...(action?.mask ? { mask: action.mask } : {}),
          ...(action?.gesture ? { gesture: action.gesture } : {}),
          ...(r.hotkey ? { hotkey: r.hotkey } : {}),
          ...(r.description ? { description: r.description } : {}),
          origin: ORIGIN[r.origin],
          ...(r.disabled ? { disabled: true } : {}),
          ...(changed.length ? { changed_in: changed } : {}),
          ...(r.hotkeyLostTo ? { hotkey_given_to: r.hotkeyLostTo } : {}),
          ...(action?.gestureLostTo ? { gesture_given_to: action.gestureLostTo } : {}),
          ...(kind === 'console' ? { одобрена: this.deps.approvals?.has(r.text) ? 'да' : 'нет' } : {}),
          ...(r.issue ? { problem: r.issue } : {}),
        };
      });
    }
    return JSON.stringify(out, null, 1);
  }

  /** Инструмент над записью места полосы либо дерева: тот же писатель, что окно, - склейка, проверка слоя, раскладка по двум файлам. */
  private runAction(name: string, call: ButtonCall, store: NonNullable<ButtonsDeps['actions']>, dry: boolean): Done | Planned {
    const place = call.place as ActionPlace;
    const { label } = call;
    const refuse = (field: string, reason: string): never => {
      throw new Error(`«${label}», ${field}: ${reason}`);
    };
    const layer: FileLayer = call.layer === 'all' ? 'global' : 'workspace';
    const loaded = this.loadActions(store, layer);
    if ('error' in loaded) return loaded.error === NOT_OPEN ? refuse('layer', NOT_OPEN) : (() => { throw new Error(loaded.error); })();
    const { config, state } = loaded;
    const ctx = actionCtx(state, layer);
    const pre = checkActionsLayer(layer, ctx.entries, config, state.mac);
    if (ctx.issues.length || !pre.ok) refuse('слой', `в слое есть негодные записи, поправьте их в окне «Кнопки…»: ${messageOf([...ctx.issues, ...pre.issues])}`);
    const existing = ctx.rows.find((r) => r.place === place && sameLabel(r.label, label));
    const thing = place === 'bar' ? 'кнопки' : 'пункта';
    let notes: string[] = [];
    let op: ActionOp;
    let verb: ButtonsNotice['verb'] = 'changed';
    let finalLabel = existing?.label ?? label;
    const text = call.text?.trim();
    // Вид меняет только полная запись: без text остаётся вид действующей записи.
    const kind = text !== undefined ? (call.kind ?? (existing?.kind === 'console' ? 'console' : 'agent')) : (existing?.kind ?? 'agent');
    // Фильтр первого знака судит шаблон текста агенту, консольную команду - нет (D-49, цель п.6.6).
    const agentText = (t: string, submit: boolean): boolean => {
      const filtered = toolText(t, submit);
      if ('refuse' in filtered) return refuse('text', filtered.refuse);
      if (filtered.note) notes.push(filtered.note);
      return filtered.submit;
    };
    const actionFields = (): ActionPatch => ({
      ...(call.hotkey !== undefined ? { hotkey: call.hotkey } : {}),
      ...(call.description !== undefined ? { description: call.description } : {}),
      ...(call.applies !== undefined ? { applies: call.applies } : {}),
      ...(call.mask !== undefined ? { mask: call.mask } : {}),
      ...(call.gesture !== undefined ? { gesture: call.gesture } : {}),
    });
    if (name === 'add_button') {
      if (existing?.kind === 'builtin') refuse('label', 'подпись занята встроенным пунктом');
      if (existing) refuse('label', `${place === 'bar' ? 'кнопка' : 'пункт'} «${existing.label}» уже есть (${ORIGIN[existing.from]}): поменять - update_button, включить - disable_button с disabled: false`);
      if (text === undefined) return refuse('text', 'нужен text');
      const submit = kind === 'agent' ? agentText(text, call.submit ?? false) : false;
      const entry = { place, label, text, ...(submit ? { submit: true } : {}), ...(kind === 'console' ? { kind, mode: call.mode } : {}), ...actionFields() } as ActionEntry;
      op = addAction(ctx, entry);
      verb = 'added';
    } else if (name === 'update_button') {
      if (!existing) return refuse('label', `${thing} нет: завести - add_button`);
      let at: ActionCtx = ctx;
      const step = (next: ActionOp): void => {
        if (!next.ok) refuse(next.field ?? 'label', next.error);
        at = { ...ctx, entries: (next as { entries: ActionEntry[] }).entries };
      };
      if (call.newLabel !== undefined) {
        const renamed = renameAction(at, place, label, call.newLabel);
        if (!renamed.ok) refuse('new_label', renamed.error.startsWith('подпись унаследованной') ? 'подпись унаследованной записи не меняется: заведите новую - add_button, а эту выключите - disable_button' : renamed.error);
        step(renamed);
        finalLabel = call.newLabel;
      }
      for (const field of call.reset ?? []) step(resetActionField(at, place, finalLabel, field));
      const patch: ActionPatch = actionFields();
      if (text !== undefined) {
        patch.text = text;
        if (kind === 'console') {
          const mode = call.mode ?? existing.mode;
          if (!mode) refuse('mode', CONSOLE_NO_MODE);
          Object.assign(patch, { kind: 'console', mode, submit: undefined });
        } else {
          if (call.mode !== undefined) refuse('mode', 'поле не применимо у текста агенту');
          const submit = agentText(text, call.submit ?? false);
          Object.assign(patch, { kind: undefined, mode: undefined, submit: submit || undefined });
          if (!submit && !notes.length) notes.push('кнопка только вставляет текст: Enter нажмите сами (submit: true отправляет с Enter)');
        }
      } else {
        if (call.mode !== undefined) {
          if (existing.kind !== 'console') refuse('mode', 'поле не применимо: вид меняется только полной записью с text');
          patch.mode = call.mode;
        }
        if (call.submit !== undefined) patch.submit = existing.kind === 'agent' ? agentText(existing.text, call.submit) : call.submit;
      }
      if (Object.keys(patch).length) step(setActionFields(at, place, finalLabel, patch));
      op = { ok: true, entries: at.entries };
    } else {
      if (!existing) return refuse('label', `${thing} нет`);
      const off = call.disabled ?? true;
      op = setActionDisabled(ctx, place, label, off);
      verb = off ? 'disabled' : 'enabled';
    }
    if (!op.ok) return refuse(op.field ?? 'label', op.error);
    const checked = checkActionsLayer(layer, op.entries, config, state.mac);
    if (!checked.ok) {
      const first = checked.issues[0];
      refuse(first.field ?? 'запись', first.message);
    }
    const beforeIndex = findAction(ctx.entries, place, label);
    if (dry) return kind === 'console' ? { kind, mode: call.mode ?? existing?.mode } : { kind: 'agent', submit: effectiveSubmit(call, existing?.text) };
    const written = this.guard(() => this.writeActions(store, layer, op.entries, config));
    if (written && 'error' in written) throw new Error(written.error);
    const afterConfig = store.load();
    const reread = actionCtx(this.actionsState(afterConfig), layer).entries;
    const afterIndex = findAction(reread, place, finalLabel);
    const key = keyOf(place, finalLabel);
    const undo = this.remember({ file: 'actions', layer, key, ...(finalLabel !== label ? { oldKey: keyOf(place, label) } : {}), before: beforeIndex >= 0 ? ctx.entries[beforeIndex] : undefined, after: afterIndex >= 0 ? reread[afterIndex] : undefined, beforeIndex: beforeIndex >= 0 ? beforeIndex : ctx.entries.length, done: false });
    const lost = (v: ReturnType<typeof resolveActions>): { label: string; to: string }[] => [
      ...v.bar.filter((r) => r.hotkeyLostTo).map((r) => ({ label: r.label, to: r.hotkeyLostTo as string })),
      ...v.tree.filter((t) => t.hotkeyLostTo).map((t) => ({ label: t.record.label, to: t.hotkeyLostTo as string })),
    ];
    const lostBefore = new Set(lost(resolveActions(config, state.mac)).map((l) => l.label));
    const afterView = resolveActions(afterConfig, state.mac);
    const record = afterView.records.find((r) => r.place === place && sameLabel(r.label, finalLabel));
    const took = record ? lost(afterView).filter((l) => sameLabel(l.to, finalLabel) && !lostBefore.has(l.label)).map((l) => l.label) : [];
    const hotkey = record?.hotkey;
    if (took.length) notes = [...notes, `сочетание ${hotkey} забрано у ${took.map((l) => `«${l}»`).join(', ')}`];
    const now = actionRows(afterView).find((r) => r.place === place && sameLabel(r.label, finalLabel));
    if (now?.kind === 'console' && name !== 'disable_button') notes.push(this.deps.approvals?.has(now.text) ? 'команда одобрена: запуск пойдёт без вопроса' : NOT_APPROVED);
    const where = this.where(layer);
    const verbText = place === 'bar' ? { added: 'добавлена', changed: 'изменена', disabled: 'выключена', enabled: 'включена' }[verb] : { added: 'добавлен', changed: 'изменён', disabled: 'выключен', enabled: 'включен' }[verb];
    return {
      message: [`${place === 'bar' ? 'Кнопка' : 'Пункт дерева'} «${finalLabel}» ${verbText} ${where}.`, ...notes].join(' '),
      notice: { verb, place, label: finalLabel, ...(hotkey ? { hotkey } : {}), ...(took.length ? { took } : {}), undo, layer: call.layer },
    };
  }

  private undoAction(rec: JournalEntry, changed: (label: string) => { error: string }): { error: string } | null {
    const store = this.deps.actions;
    if (!store) return { error: 'Отменять нечего: журнал вызова не сохранился' };
    const loaded = this.loadActions(store, rec.layer);
    if ('error' in loaded) return loaded;
    const { place, label } = splitKey(rec.key);
    const list = actionCtx(loaded.state, rec.layer).entries;
    const at = findAction(list, place, label);
    if (!sameEntry(at >= 0 ? list[at] : undefined, rec.after)) return changed(label);
    if (rec.oldKey !== undefined) {
      const old = splitKey(rec.oldKey);
      if (findAction(list, old.place, old.label) >= 0) return changed(old.label);
    }
    const rest = at >= 0 ? list.filter((_e, i) => i !== at) : [...list];
    const slot = Math.min(rec.beforeIndex, rest.length);
    const restored = rec.before === undefined ? rest : [...rest.slice(0, slot), rec.before as ActionEntry, ...rest.slice(slot)];
    const checked = checkActionsLayer(rec.layer, restored, loaded.config, this.deps.mac);
    if (!checked.ok) return { error: messageOf(checked.issues) };
    const failed = this.guard(() => this.writeActions(store, rec.layer, restored, loaded.config));
    return failed && 'error' in failed ? failed : null;
  }

  // ---------- отмена ----------

  private remember(entry: JournalEntry): number {
    const id = this.nextUndo++;
    this.journal.set(id, this.named === undefined ? entry : { ...entry, project: this.named });
    for (const old of [...this.journal.keys()]) if (this.journal.size > UNDO_LOG_MAX) this.journal.delete(old);
    return id;
  }

  /** Снимает только запись этого вызова: если запись с тех пор менялась, отмена отказывает, а не затирает чужую правку. */
  undo(id: unknown): { error?: string } {
    const rec = typeof id === 'number' ? this.journal.get(id) : undefined;
    if (!rec) return { error: 'Отменять нечего: журнал вызова не сохранился' };
    if (rec.done) return { error: 'Уже отменено' };
    try {
      return this.within(rec.project, () => this.revert(rec));
    } catch (error) {
      return { error: (error as Error).message };
    }
  }

  private revert(rec: JournalEntry): { error?: string } {
    const changed = (label: string): { error: string } => ({ error: `Кнопку «${label}» изменили после вызова: отмена сняла бы ту правку, поправьте её в окне «Кнопки…»` });
    if (rec.file === 'actions') {
      const failed = this.undoAction(rec, changed);
      if (failed) return failed;
    } else if (rec.file === 'bar') {
      const current = this.rawLayer(rec.layer);
      const list = Array.isArray(current) ? current : [];
      const at = labelAt(list, rec.key);
      if (!sameEntry(at >= 0 ? list[at] : undefined, rec.after)) return changed(rec.key);
      if (rec.oldKey !== undefined && labelAt(list, rec.oldKey) >= 0) return changed(rec.oldKey);
      const rest = at >= 0 ? list.filter((_e, i) => i !== at) : [...list];
      const slot = Math.min(rec.beforeIndex, rest.length);
      const restored = rec.before === undefined ? rest : [...rest.slice(0, slot), rec.before, ...rest.slice(slot)];
      const prepared = this.prepare(rec.layer, restored);
      if ('error' in prepared) return { error: prepared.error };
      const failed = this.guard(() => this.writeBar(rec.layer, prepared.entries));
      if (failed && 'error' in failed) return failed;
    } else {
      const { raw, problem } = this.deps.prompts.read();
      if (problem) return { error: problem };
      const root: Record<string, unknown> = isRecord(raw) ? { ...raw } : {};
      const isButton = rec.key.includes(':');
      const match = (item: unknown, key: string): boolean => {
        const [p, ...l] = key.split(':');
        return isRecord(item) && item.place === p && typeof item.label === 'string' && sameLabel(item.label, l.join(':'));
      };
      if (isButton) {
        const list = Array.isArray(root.buttons) ? [...(root.buttons as unknown[])] : [];
        const at = list.findIndex((item) => match(item, rec.key));
        if (!sameEntry(at >= 0 ? list[at] : undefined, rec.after)) return changed(rec.key.split(':').slice(1).join(':'));
        if (at >= 0) list.splice(at, 1);
        if (rec.before !== undefined) {
          list.splice(Math.min(rec.beforeIndex, list.length), 0, rec.before);
        }
        root.buttons = list;
      } else {
        if (!sameEntry(root[rec.key], rec.after)) return changed(rec.key);
        if (rec.before === undefined) delete root[rec.key];
        else root[rec.key] = rec.before;
      }
      const failed = this.guard(() => this.deps.prompts.savePrompts(compactPrompts(root)));
      if (failed && 'error' in failed) return failed;
    }
    rec.done = true;
    return {};
  }
}
