export const MESSAGE_MAX = 4096;
export const TAIL_MAX = 600;
export const MAX_PARTS = 5;
const FENCE_MAX = 200;

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

export const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Разметка внутри строки: код вырезается первым, в нём остальные знаки - просто текст.
function inline(text: string): string {
  return text
    .split(/(`+[^`]+`+)/)
    .map((part, i) => {
      if (i % 2) return `<code>${escapeHtml(part.replace(/^`+|`+$/g, ''))}</code>`;
      return escapeHtml(part)
        .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>')
        .replace(/\*\*(?=\S)([^\n]+?\S|\S)\*\*/g, '<b>$1</b>')
        .replace(/(^|[\s(])__(?=\S)([^\n]+?)__(?=$|[\s).,:;!?])/g, '$1<b>$2</b>')
        .replace(/(^|[\s(])\*(?=[^\s*])([^*\n]+?)\*(?=$|[\s).,:;!?])/g, '$1<i>$2</i>')
        .replace(/(^|[\s(])_(?=[^\s_])([^_\n]+?)_(?=$|[\s).,:;!?])/g, '$1<i>$2</i>')
        .replace(/~~(?=\S)([^\n]+?)~~/g, '<s>$1</s>');
    })
    .join('');
}

/** Markdown ответа в HTML Telegram: заголовков, списков и таблиц у него нет, их заменяют жирный текст, маркеры и моноширинный блок. */
export function toHtml(markdown: string): string {
  const lines = markdown.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const fence = FENCE.exec(lines[i]);
    if (fence) {
      const body: string[] = [];
      while (++i < lines.length && !isClosing(lines[i], fence[1])) body.push(lines[i]);
      const lang = /^[\w+#.-]{1,30}/.exec(fence[2].trim())?.[0];
      const code = escapeHtml(body.join('\n'));
      out.push(lang ? `<pre><code class="language-${lang}">${code}</code></pre>` : `<pre>${code}</pre>`);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(lines[i]) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? '')) {
      const rows: string[] = [];
      for (; i < lines.length && /^\s*\|/.test(lines[i]); i++) rows.push(lines[i].trim());
      i--;
      out.push(`<pre>${escapeHtml(rows.join('\n'))}</pre>`);
      continue;
    }
    if (/^\s*>/.test(lines[i])) {
      const quote: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quote.push(inline(lines[i].replace(/^\s*>\s?/, '')));
      i--;
      out.push(`<blockquote>${quote.join('\n')}</blockquote>`);
      continue;
    }
    const heading = /^ {0,3}#{1,6}\s+(.*?)\s*#*$/.exec(lines[i]);
    if (heading) out.push(`<b>${inline(heading[1]).replace(/<\/?b>/g, '')}</b>`);
    else if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(lines[i])) out.push('———');
    else out.push(inline(lines[i]).replace(/^(\s*)[-*+] /, '$1• '));
  }
  return out.join('\n');
}

const isClosing = (line: string, open: string): boolean => {
  const close = FENCE.exec(line);
  return !!close && close[1][0] === open[0] && close[1].length >= open.length && !close[2].trim();
};

interface Block {
  lines: string[];
  fence?: string;
}

function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  let current: Block = { lines: [] };
  const flush = (): void => {
    if (current.lines.length) blocks.push(current);
    current = { lines: [] };
  };
  let open: string | null = null;
  for (const line of text.split('\n')) {
    const fence = FENCE.exec(line);
    if (open) {
      current.lines.push(line);
      if (isClosing(line, open)) {
        open = null;
        flush();
      }
    } else if (fence) {
      flush();
      open = fence[1];
      current = { lines: [line], fence: line };
    } else if (!line.trim()) flush();
    else current.lines.push(line);
  }
  flush();
  return blocks;
}

// Суррогатную пару резать нельзя: половина символа уходит знаком замены.
function hardCut(line: string, limit: number): string[] {
  const parts: string[] = [];
  while (line.length > limit) {
    const space = line.lastIndexOf(' ', limit);
    let at = space > limit / 2 ? space : limit;
    if (/[\uD800-\uDBFF]/.test(line[at - 1])) at--;
    parts.push(line.slice(0, at));
    line = line.slice(at).replace(/^ /, '');
  }
  parts.push(line);
  return parts;
}

function splitBlock(block: Block, limit: number): string[] {
  const whole = block.lines.join('\n');
  if (whole.length <= limit) return [whole];
  // Ограда длиннее части не оставила бы места тексту: такой блок идёт обычными строками.
  const fence = block.fence && block.fence.length <= FENCE_MAX ? block.fence : undefined;
  const marks = fence ? (FENCE.exec(fence) as RegExpExecArray)[1] : '';
  const wrap = (body: string): string => (fence ? `${fence}\n${body}\n${marks}` : body);
  const room = limit - (wrap('').length);
  const closed = fence !== undefined && isClosing(block.lines[block.lines.length - 1], marks);
  const body = fence ? block.lines.slice(1, closed ? -1 : undefined) : block.lines;
  const parts: string[] = [];
  let part = '';
  for (const line of body.flatMap((l) => hardCut(l, room))) {
    if (part && part.length + 1 + line.length > room) {
      parts.push(wrap(part));
      part = line;
    } else part = part ? `${part}\n${line}` : line;
  }
  if (part) parts.push(wrap(part));
  return parts;
}

/** Части Markdown не длиннее limit: по абзацам, блок кода целиком, если он помещается. */
export function splitText(text: string, limit = MESSAGE_MAX): string[] {
  const parts: string[] = [];
  let part = '';
  for (const piece of blocksOf(text.trim()).flatMap((block) => splitBlock(block, limit))) {
    if (part && part.length + 2 + piece.length > limit) {
      parts.push(part);
      part = piece;
    } else part = part ? `${part}\n\n${piece}` : piece;
  }
  if (part) parts.push(part);
  return parts;
}

/** Части текста без разметки: ни один знак, кроме перевода строки на стыке, не теряется. */
export function splitPlain(text: string, limit = MESSAGE_MAX): string[] {
  const parts: string[] = [];
  while (text.length > limit) {
    const newline = text.lastIndexOf('\n', limit);
    let at = newline > limit / 2 ? newline : limit;
    if (/[\uD800-\uDBFF]/.test(text[at - 1])) at--;
    parts.push(text.slice(0, at));
    text = text.slice(at === newline ? at + 1 : at);
  }
  if (text) parts.push(text);
  return parts;
}

/** Конец ответа: не длиннее max, с начала слова; cut - начало отброшено. */
export function tailOf(text: string, max = TAIL_MAX): { text: string; cut: boolean } {
  const clean = text.trim();
  if (clean.length <= max) return { text: clean, cut: false };
  let from = clean.length - max;
  const near = clean.slice(from, from + 80).search(/\s/);
  if (near >= 0) from += near + 1;
  else if (/[\uDC00-\uDFFF]/.test(clean[from])) from++;
  const open = blocksOf(clean.slice(0, from)).at(-1);
  const marks = open?.fence ? (FENCE.exec(open.fence) as RegExpExecArray)[1] : '';
  const inFence = marks && !(open!.lines.length > 1 && isClosing(open!.lines.at(-1) ?? '', marks));
  const rest = clean.slice(from).trim();
  return { text: inFence ? `…\n${marks}\n${rest}` : `…${rest}`, cut: true };
}
