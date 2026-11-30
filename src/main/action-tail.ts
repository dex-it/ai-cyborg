import { StringDecoder } from 'node:string_decoder';

// Хвост вывода фоновой команды: последние строки и их итог (FR-22013, D-53).
export const NO_OUTPUT = 'вывода нет';

const ELLIPSIS = '…';

export type JobEnd = { code: number | null; signal: string | null; stopped: boolean; spawnError?: string };

type State = 'normal' | 'esc' | 'escInt' | 'csi' | 'osc' | 'oscEsc';

// Последние байты строки по границе знака: обрезка не делит знак UTF-8.
function lastBytes(text: string, limit: number): string {
  const chars = Array.from(text);
  let bytes = 0;
  let start = chars.length;
  while (start > 0) {
    const size = Buffer.byteLength(chars[start - 1], 'utf8');
    if (bytes + size > limit) break;
    bytes += size;
    start--;
  }
  return chars.slice(start).join('');
}

function formatLine(text: string, dropped: boolean, limit: number): string {
  if (!dropped && Buffer.byteLength(text, 'utf8') <= limit) return text;
  return ELLIPSIS + lastBytes(text, limit);
}

export class OutputTail {
  private readonly decoder = new StringDecoder('utf8');
  private readonly lines: string[] = [];
  private line = '';
  private dropped = false;
  private touched = false;
  private cr = false;
  private state: State = 'normal';

  constructor(
    private readonly maxLines = 20,
    private readonly maxLineBytes = 4096,
  ) {}

  push(chunk: Buffer): void {
    this.consume(this.decoder.write(chunk));
  }

  // Пустой результат - пустой массив; подпись «вывода нет» ставит вызывающий (NO_OUTPUT).
  finish(): string[] {
    this.consume(this.decoder.end());
    if (this.touched) this.commit();
    return this.lines.slice();
  }

  private consume(text: string): void {
    for (const ch of text) this.feed(ch);
    // Строка в памяти не растёт без предела: держим хвост, из которого итог берёт последние байты.
    if (Buffer.byteLength(this.line, 'utf8') > 2 * this.maxLineBytes) {
      this.line = lastBytes(this.line, this.maxLineBytes);
      this.dropped = true;
    }
  }

  private feed(ch: string): void {
    const c = ch.codePointAt(0) as number;
    switch (this.state) {
      case 'esc':
        if (ch === '[') this.state = 'csi';
        else if (ch === ']') this.state = 'osc';
        else if (c >= 0x20 && c <= 0x2f) this.state = 'escInt';
        else {
          this.state = 'normal';
          if (c < 0x30 || c > 0x7e) this.feed(ch);
        }
        return;
      case 'escInt':
        if (c >= 0x20 && c <= 0x2f) return;
        this.state = 'normal';
        if (c < 0x30 || c > 0x7e) this.feed(ch);
        return;
      case 'csi':
        if (c >= 0x40 && c <= 0x7e) this.state = 'normal';
        else if (c < 0x20 || c > 0x3f) {
          this.state = 'normal';
          this.feed(ch);
        }
        return;
      case 'osc':
        if (c === 0x07 || c === 0x9c) this.state = 'normal';
        else if (c === 0x1b) this.state = 'oscEsc';
        return;
      case 'oscEsc':
        if (ch === '\\') this.state = 'normal';
        else {
          this.state = 'esc';
          this.feed(ch);
        }
        return;
      case 'normal':
        this.feedNormal(ch, c);
    }
  }

  private feedNormal(ch: string, c: number): void {
    if (c === 0x1b) this.state = 'esc';
    else if (c === 0x9b) this.state = 'csi';
    else if (c === 0x9d) this.state = 'osc';
    else if (c === 0x0d) this.cr = true;
    else if (c === 0x0a) this.commit();
    else if (c === 0x09) this.append(ch);
    else if (c < 0x20 || (c >= 0x7f && c <= 0x9f)) return;
    else this.append(ch);
  }

  // Возврат каретки без перевода строки начинает строку заново; перед переводом строки - нет.
  private append(ch: string): void {
    if (this.cr) {
      this.cr = false;
      this.line = '';
      this.dropped = false;
    }
    this.line += ch;
    this.touched = true;
  }

  private commit(): void {
    this.cr = false;
    this.lines.push(formatLine(this.line, this.dropped, this.maxLineBytes));
    if (this.lines.length > this.maxLines) this.lines.shift();
    this.line = '';
    this.dropped = false;
    this.touched = false;
  }
}

export function resultTitle(label: string, end: JobEnd): string {
  if (end.stopped) return `${label}: остановлено`;
  if (end.spawnError !== undefined) return `${label}: не запущено: ${end.spawnError}`;
  if (end.code !== null) return `${label}: код выхода ${end.code}`;
  if (end.signal !== null) return `${label}: завершено сигналом ${end.signal}`;
  return `${label}: завершено`;
}
