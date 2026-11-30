import { shQuote } from '../shared/shell-quote';

export type ShellRefusal = { refuse: string };

// Контексты, где разбор не берётся судить подстановку: отказ, а не догадка (NFR-22001, цель п.7.20).
type Frame =
  | { t: 'top' | 'cmd'; depth: number; word: boolean }
  | { t: 'param'; depth: number }
  | { t: 'arith'; depth: number; close: ')' | ']' }
  | { t: 'sq' | 'dq' | 'bq' | 'ansi' | 'comment' };

const WHERE = {
  sq: 'одинарных кавычек',
  bq: 'обратных кавычек',
  param: '${...}',
  ansi: "$'...'",
  arith: '$((...))',
  comment: 'комментария',
} as const;

type Piece = { text: string } | { name: string; quote: 'top' | 'dq' | null; issue: string | null; glued: boolean };

const SEPARATOR = /[\s;&|()<>]/;
const NAME = /^\{([A-Za-z_][A-Za-z0-9_]*)\}/;
const BT = '`';

/** Разбор шаблона на куски текста и подстановки с контекстом кавычек каждой. */
function scan(template: string, names: readonly string[]): Piece[] {
  const pieces: Piece[] = [];
  const stack: Frame[] = [{ t: 'top', depth: 0, word: true }];
  let text = '';
  let bqDoubt = false;
  const flush = () => { if (text) pieces.push({ text }); text = ''; };
  const push = (f: Frame) => stack.push(f);
  const issueOf = (): string | null => {
    for (let k = stack.length - 1; k >= 0; k--) {
      const t = stack[k].t;
      if (t in WHERE) return 'подстановка внутри ' + WHERE[t as keyof typeof WHERE];
    }
    return bqDoubt ? 'подстановка внутри ' + WHERE.bq : null;
  };
  // $-конструкции: в коде и внутри "..." (там нет $'...' и $"...").
  const dollar = (i: number, code: boolean): number => {
    const a = template[i + 1], b = template[i + 2];
    if (a === '(' && b === '(') { push({ t: 'arith', depth: 0, close: ')' }); return 3; }
    if (a === '(') { push({ t: 'cmd', depth: 0, word: true }); return 2; }
    if (a === '{') { push({ t: 'param', depth: 0 }); return 2; }
    if (a === '[') { push({ t: 'arith', depth: 0, close: ']' }); return 2; }
    if (code && a === "'") { push({ t: 'ansi' }); return 2; }
    if (code && a === '"') { push({ t: 'dq' }); return 2; }
    return 1;
  };

  let i = 0;
  while (i < template.length) {
    const f = stack[stack.length - 1];
    const c = template[i];
    const m = NAME.exec(template.slice(i));
    if (m && names.includes(m[1])) {
      const issue = issueOf();
      flush();
      pieces.push({ name: m[1], quote: issue ? null : f.t === 'dq' ? 'dq' : 'top', issue, glued: /[A-Za-z0-9_[:]/.test(template[i + m[0].length] ?? '') });
      i += m[0].length;
      if ('word' in f) f.word = false;
      continue;
    }
    let n = 1;
    switch (f.t) {
      case 'sq':
        if (c === "'") stack.pop();
        break;
      case 'comment':
        if (c === '\n') stack.pop();
        break;
      case 'ansi':
        if (c === '\\') n = 2;
        else if (c === "'") stack.pop();
        break;
      case 'bq':
        if (c === '\\') n = 2;
        else if (c === BT) stack.pop();
        else if (c === "'" || c === '"') bqDoubt = true;   // кавычки в теле обратных кавычек оболочки понимают по-разному: всё после - под сомнением
        break;
      case 'dq':
        if (c === '\\') n = 2;
        else if (c === '"') stack.pop();
        else if (c === BT) push({ t: 'bq' });
        else if (c === '$') n = dollar(i, false);
        break;
      default: {
        // код: верх, тело $(...), <(...), ${...}, $((...)), ((...)), $[...]
        const code = f.t === 'top' || f.t === 'cmd';
        const wordStart = 'word' in f && f.word;
        if (c === '\\') n = 2;
        else if (c === "'") push({ t: 'sq' });
        else if (c === '"') push({ t: 'dq' });
        else if (c === BT) push({ t: 'bq' });
        else if (c === '$') n = dollar(i, true);
        else if (code && wordStart && c === '#') push({ t: 'comment' });
        else if (code && wordStart && c === '(' && template[i + 1] === '(') { push({ t: 'arith', depth: 0, close: ')' }); n = 2; }
        else if (code && (c === '<' || c === '>') && template[i + 1] === '(') { push({ t: 'cmd', depth: 0, word: true }); n = 2; }
        else if (f.t === 'param') {
          if (c === '{') f.depth++;
          else if (c === '}') { if (f.depth === 0) stack.pop(); else f.depth--; }
        } else if (f.t === 'arith') {
          // конец - только парный: одиночная «)» оставляет контекст открытым, подстановка дальше - отказ
          const open = f.close === ']' ? '[' : '(';
          if (c === open) f.depth++;
          else if (c === f.close && f.depth > 0) f.depth--;
          else if (f.close === ']' && c === ']') stack.pop();
          else if (c === ')' && template[i + 1] === ')') { stack.pop(); n = 2; }
        } else if (f.t === 'cmd') {
          if (c === '(') f.depth++;
          else if (c === ')') { if (f.depth === 0) stack.pop(); else f.depth--; }
        }
        if ('word' in f) f.word = SEPARATOR.test(c);
      }
    }
    text += template.slice(i, i + n);
    i += n;
  }
  flush();
  return pieces;
}

/** Замечания шаблона консольной команды: подстановки там, где оболочка не возьмёт значение данными (D-51). */
export function shellTemplateIssues(template: string, names: readonly string[]): string[] {
  return [...new Set(scan(template, names).flatMap((p) => ('issue' in p && p.issue ? [p.issue] : [])))];
}

/** Шаблон в скрипт для [shell, '-lc', script, 'cyborg-action', ...args]: подстановка - ссылка на позиционный параметр (ADR-7). */
export function toShellScript(template: string, values: Readonly<Record<string, string>>, names: readonly string[]): { script: string; args: string[] } | ShellRefusal {
  const pieces = scan(template, names);
  for (const p of pieces) if ('issue' in p && p.issue) return { refuse: p.issue };
  const order: string[] = [];
  let script = '';
  for (const p of pieces) {
    if ('text' in p) { script += p.text; continue; }
    if (typeof values[p.name] !== 'string') return { refuse: 'нет значения {' + p.name + '}' };
    const n = order.includes(p.name) ? order.indexOf(p.name) + 1 : order.push(p.name);
    // в "..." за ссылкой буква, цифра или [ продолжили бы имя параметра (zsh: $11, $1[2])
    const ref = n > 9 || (p.quote === 'dq' && p.glued) ? '${' + n + '}' : '$' + n;
    script += p.quote === 'dq' ? ref : '"' + ref + '"';
  }
  return { script, args: order.map((name) => values[name]) };
}

/** Текст «Будет выполнено»: значения в кавычках только для показа (D-36), к исполнению он не идёт. */
export function shownCommand(template: string, values: Readonly<Record<string, string>>, names: readonly string[]): string {
  return scan(template, names).map((p) => {
    if ('text' in p) return p.text;
    const value = values[p.name];
    if (typeof value !== 'string') return '{' + p.name + '}';
    return p.quote === 'dq' ? '"' + shQuote(value) + '"' : shQuote(value);
  }).join('');
}
