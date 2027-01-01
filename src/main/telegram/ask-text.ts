import { QUESTION_TOOL, type Ask } from '../asks.ts';

export const ESSENCE_MAX = 1500;
const QUESTION_MAX = 1500;
const OPTION_MAX = 300;
const LABEL_MAX = 60;
/** Сообщение Telegram - 4096 знаков: вопрос с подсказкой должен в него поместиться. */
const OPTIONS_TOTAL_MAX = 2200;

export interface Question {
  question: string;
  header: string;
  multi: boolean;
  options: { label: string; description: string }[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : text);
export const keyLabel = (text: string): string => clip(text.replace(/\s+/g, ' ').trim(), LABEL_MAX);

// Невидимый знак в команде показал бы не то, что исполнится.
const HIDDEN = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff0-\ufffb]|[\u{e0000}-\u{e0fff}]/gu;
export const visible = (text: string): string => text.replace(HIDDEN, (c) => `\\u{${c.codePointAt(0)?.toString(16)}}`);

/** null - состав вопроса незнаком: отвечать на него кнопками нельзя. */
export function parseQuestions(ask: Ask): Question[] | null {
  if (!Array.isArray(ask.input.questions)) return null;
  const questions = ask.input.questions.map((q): Question | null => {
    if (!isObject(q) || !str(q.question) || !Array.isArray(q.options) || !q.options.length) return null;
    const options = q.options.map((o) => ({ label: isObject(o) ? str(o.label) : '', description: isObject(o) ? str(o.description) : '' }));
    if (options.some((o) => !o.label)) return null;
    return { question: q.question as string, header: str(q.header), multi: q.multiSelect === true, options };
  });
  const texts = new Set(questions.map((q) => q?.question));
  return questions.length && texts.size === questions.length && questions.every((q): q is Question => q !== null) ? questions : null;
}

export const isQuestion = (ask: Ask): boolean => ask.tool === QUESTION_TOOL;

export function questionText(q: Question): string {
  const max = Math.min(OPTION_MAX, Math.floor(OPTIONS_TOTAL_MAX / q.options.length / 2) - 4);
  const options = q.options.map((o, i) => `${i + 1}. ${clip(o.label, max)}${o.description ? ` - ${clip(o.description, max)}` : ''}`);
  return `${clip(q.question, QUESTION_MAX)}\n\n${options.join('\n')}`;
}

interface Section {
  title: string;
  lang: string;
  text: string;
}

const lines = (text: string, mark: string): string => text.split('\n').map((line) => mark + line).join('\n');

function change(edit: Record<string, unknown>): Section {
  return { title: 'Изменение', lang: 'diff', text: `${lines(str(edit.old_string), '- ')}\n${lines(str(edit.new_string), '+ ')}` };
}

const isPlainEdit = (e: unknown): e is Record<string, unknown> => isObject(e) && Object.keys(e).sort().join() === 'new_string,old_string';

/** Все аргументы вызова: что не названо отдельно, идёт перечнем. */
function sectionsOf({ tool, input, cwd }: Ask): Section[] {
  const rest = { ...input };
  const out: Section[] = [];
  const take = (key: string, title: string, lang = ''): void => {
    if (typeof rest[key] !== 'string') return;
    out.push({ title, lang, text: rest[key] as string });
    delete rest[key];
  };
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (mcp) out.push({ title: 'Сервер', lang: '', text: mcp[1] });
  else if (tool === 'Bash' || tool === 'PowerShell') {
    take('command', 'Команда', 'sh');
    out.push({ title: 'Каталог', lang: '', text: cwd || 'неизвестен' });
  } else {
    take('file_path', 'Файл');
    take('notebook_path', 'Файл');
    take('url', 'Адрес');
    if (tool === 'Edit' && typeof rest.old_string === 'string' && typeof rest.new_string === 'string') {
      out.push(change(rest));
      delete rest.old_string;
      delete rest.new_string;
    } else if (tool === 'MultiEdit' && Array.isArray(rest.edits) && rest.edits.every(isPlainEdit)) {
      out.push(...rest.edits.map(change));
      delete rest.edits;
    } else if (tool === 'Write') take('content', 'Содержимое файла');
  }
  if (Object.keys(rest).length) out.push({ title: out.length ? 'Остальное' : 'Аргументы', lang: 'json', text: JSON.stringify(rest, null, 2) });
  return out;
}

const FENCE_RUN_MAX = 40;

// Ограда растёт вместе с рядом обратных апострофов и заняла бы всё сообщение.
const unfence = (text: string): string => text.replace(new RegExp(`\`{${FENCE_RUN_MAX},}`, 'g'), (run) => `\\u{60}×${run.length}`);

function fenced({ title, lang, text }: Section): string {
  const marks = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${title}:\n${marks}${lang}\n${text}\n${marks}`;
}

/** Суть запроса; cut - показана не вся. */
export function essenceOf(ask: Ask, max = Infinity): { text: string; cut: boolean } {
  let room = max;
  let cut = false;
  const shown: string[] = [];
  for (const section of sectionsOf(ask).map((s) => ({ ...s, text: unfence(visible(s.text)) }))) {
    const space = room - fenced({ ...section, text: '' }).length - 1;
    if (section.text.length > space) cut = true;
    if (space <= 0) break;
    const block = fenced({ ...section, text: clip(section.text, space) });
    shown.push(block);
    room -= block.length + 1;
  }
  return { text: shown.join('\n'), cut };
}

/** Имя инструмента для заголовка: сервер MCP назван в сути. */
export const toolName = (tool: string): string => clip(visible(/^mcp__.+?__(.+)$/.exec(tool)?.[1] ?? tool), 80);
