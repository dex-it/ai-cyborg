// Кнопки, которые предлагает модель (фича 12): инструкция сессии и разбор хвоста ответа.
// Чистый файл без Node: разбор вызывает главный процесс (событие Stop), инструкцию - сборка аргументов claude.

import { LABEL_MAX, parseCommands, type CommandButton } from './commands.ts';

export const SUGGEST_MAX = 2;
/** Хвост длиннее разбирать не стоит: две кнопки по пределам commands.ts умещаются с запасом. */
const SUGGEST_BLOCK_MAX = 20_000;
const MARKER = '<!-- cyborg-buttons:';
const END = '-->';
/** Точки и пробелы по краям комментария: модель по привычке закрывает точкой и `]`, и `-->`, а инструкция её не просит. Цикл, не регэксп `[\s.]+$`: на длинной серии точек он квадратичен, а ответ модели недоверенный. */
function stripEdge(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === '.' || /\s/.test(text[end - 1]))) end--;
  return text.slice(0, end);
}
const SHELL_PREFIX = '!';
const SLASH_PREFIX = '/';
const ELLIPSIS = '…';

/** Подпись длиннее LABEL_MAX кодовых единиц режется по границе кодовой точки (пара суррогатов целиком) и получает «…». Снимаются только пробелы U+0020: trim() снял бы перевод строки и прочие управляющие символы до проверки CONTROL. */
function fitLabel(label: unknown): unknown {
  if (typeof label !== 'string') return label;
  const spaced = label.replace(/^ +| +$/g, '');
  if (spaced.length <= LABEL_MAX) return label;
  let cut = '';
  for (const ch of spaced) {
    if (cut.length + ch.length + ELLIPSIS.length > LABEL_MAX) break;
    cut += ch;
  }
  return cut.replace(/ +$/, '') + ELLIPSIS;
}

/** Инструкция сессии: когда и в каком виде предлагать кнопки (дописывается к системному промту, как инструкция об изоляции). */
export const SUGGEST_PROMPT =
  `Если после ответа человеку понятны 1-${SUGGEST_MAX} следующих шага, допиши в самом конце ответа, отдельной строкой, комментарий. ` +
  `Строка точно такая: пробел перед ${END}, ни точки, ни других знаков между «]» и ${END} и после него: ` +
  `${MARKER} [{"label":"подпись до ${LABEL_MAX} знаков","text":"реплика человека к тебе, одной строкой"}] ${END}\n` +
  '"submit":true добавляй, только если реплику можно отправить без правки; иначе поле не пиши, и человек допишет реплику сам. ' +
  'Реплика не начинается с «!». ' +
  'Не очевидно, что делать дальше, - не пиши ничего. В тексте ответа комментарий не упоминай.';

/** Кнопки из хвоста ответа: комментарий должен стоять в самом конце сообщения (процитированный из файла в середине ответа не в счёт). Ответ модели недоверенный: поля проверяются как у кнопок файла, кроме длины подписи (модель промахивается в счёте знаков, длинная обрезается с «…»), лишние поля отбрасываются. `submit` принимается (нажимает по-прежнему человек), сочетание клавиш и отключение - нет. Claude Code выполняет ввод с «!» как команду оболочки без запроса разрешения (режим shell), а с «/» как свою команду: такая реплика от модели отбрасывается («!») либо только вставляется без Enter («/»). */
export function parseSuggestions(message: unknown): CommandButton[] {
  if (typeof message !== 'string') return [];
  const trimmed = stripEdge(message);
  if (!trimmed.endsWith(END)) return [];
  const start = trimmed.lastIndexOf(MARKER);
  if (start < 0) return [];
  const body = stripEdge(trimmed.slice(start + MARKER.length, trimmed.length - END.length)).trim();
  if (!body || body.length > SUGGEST_BLOCK_MAX) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  // Только известные поля: сочетание клавиш и disabled от модели не принимаются.
  const plain = raw.map((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return item;
    const { label, text, submit, description } = item as Record<string, unknown>;
    return { label: fitLabel(label), text, ...(submit === undefined ? {} : { submit }), ...(description === undefined ? {} : { description }) };
  });
  const seen = new Set<string>();
  const buttons: CommandButton[] = [];
  for (const button of parseCommands(plain, false).commands) {
    const key = button.label.toLowerCase();
    if (seen.has(key)) continue;
    const filtered = modelText(button.text, button.submit);
    if ('refuse' in filtered) continue;
    seen.add(key);
    buttons.push({ label: button.label, text: button.text, submit: filtered.submit, ...(button.description ? { description: button.description } : {}) });
    if (buttons.length === SUGGEST_MAX) break;
  }
  return buttons;
}

/** Фильтры реплики от модели: «!» - команда оболочки без запроса разрешения, отказ; «/» - команда Claude Code, только вставка без Enter. */
export function modelText(text: string, submit: boolean): { refuse: string } | { submit: boolean; note?: string } {
  const trimmed = text.trim();
  if (trimmed.startsWith(SHELL_PREFIX)) return { refuse: 'реплика не может начинаться с «!»: Claude Code выполнил бы её как команду оболочки без запроса разрешения' };
  if (trimmed.startsWith(SLASH_PREFIX)) return { submit: false, note: 'текст начинается с «/»: кнопка только вставляет, Enter нажмите сами' };
  return { submit };
}

// Claude Code печатает управляющие символы displayContent знаками (␛[2m), а markdown рендерит: отсюда курсив и экранирование.
const escapeMarkdown = (text: string): string => text.replace(/[\\`*_[\]<>~]/g, '\\$&');

/** Ответ без комментария с кнопками в конце: он служебный и читателю ответа не нужен. */
/** Комментарий, из которого не прошла ни одна кнопка, остаётся на экране как есть: видно, что модель предлагала. */
export function displaySuggestions(delta: string): string | null {
  let changed = false;
  const lines = delta.split(/(?<=\n)/).map((line) => {
    const body = line.replace(/\r?\n$/, '');
    if (!body.trimStart().startsWith(MARKER)) return line;
    const buttons = parseSuggestions(body);
    if (!buttons.length) return line;
    changed = true;
    return `*✦ Кнопки на полосе: ${buttons.map((b) => `«${escapeMarkdown(b.label)}»`).join(', ')}*${line.slice(body.length)}`;
  });
  return changed ? lines.join('') : null;
}

export function withoutSuggestions(message: string): string {
  const trimmed = stripEdge(message);
  const start = trimmed.endsWith(END) ? trimmed.lastIndexOf(MARKER) : -1;
  return start < 0 ? message : trimmed.slice(0, start).trimEnd();
}
