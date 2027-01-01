const PASTE = /\x1b\[200~([\s\S]*?)(?:\x1b\[201~|$)/g;
// Ответы самого терминала: фокус, мышь, атрибуты устройства, положение курсора, режимы, цвета.
const REPORTS = /\x1b\[[IO]|\x1b\[<[\d;]+[Mm]|\x1b\[M[\s\S]{3}|\x1b\[[?>=]?[\d;]*c|\x1b\[\d+;\d+R|\x1b\[\?[\d;]*(?:\$y|u|n)|\x1b\][\s\S]*?(?:\x07|\x1b\\)|\x1b[P_][\s\S]*?\x1b\\/g;
const KEY = /\x1b\[[\d;:?]*[A-Za-z~]|\x1bO[A-Za-z]|\x1b[\s\S]|[\s\S]/gu;
// Без набранного текста эти клавиши поле ввода не заполняют: Esc, Shift+Tab, стрелки вбок, переходы и смена режимов.
const IDLE_KEYS = /^(?:\x1b|\x1b\x1b|\x1b\[Z|\x1b\[[\d;]*[CDFH]|\x1bO[CDFH]|\x1b\[[156]~|[\x00-\x09\x0b\x0c\x0e-\x11\x13-\x15\x17\x18\x1a-\x1f])$/;
const NEWLINES = new Set(['\x1b\r', '\n', '\x1b[13;2u', '\x1b[27;2;13~']);

/** Есть ли в поле ввода Claude Code недописанный текст человека: судит по клавишам, содержимого TUI не видно. */
export class DraftTracker {
  private typed = '';
  /** Правка, исход которой по клавишам не восстановить: история, переход по тексту, автодополнение. */
  private opaque = false;

  get dirty(): boolean {
    return this.opaque || this.typed !== '';
  }

  clear(): void {
    this.typed = '';
    this.opaque = false;
  }

  feed(data: string): void {
    const clean = data.replace(REPORTS, '');
    let from = 0;
    for (const paste of clean.matchAll(PASTE)) {
      this.keys(clean.slice(from, paste.index));
      this.typed += paste[1];
      from = paste.index + paste[0].length;
    }
    this.keys(clean.slice(from));
  }

  private keys(data: string): void {
    for (const [key] of data.matchAll(KEY)) this.key(key);
  }

  private key(key: string): void {
    if (key === '\r') return this.enter();
    if (key === '\x03') return this.clear();
    if (NEWLINES.has(key)) this.typed += '\n';
    else if (key === '\x7f' || key === '\b') this.typed = [...this.typed].slice(0, -1).join('');
    else if (key >= ' ' && !key.startsWith('\x1b')) this.typed += key;
    else if (this.dirty || !IDLE_KEYS.test(key)) this.opaque = true;
  }

  // Enter после «@» выбирает файл из подсказки, после «\» переносит строку: поле остаётся заполненным.
  private enter(): void {
    if (this.typed.endsWith('\\')) this.typed = this.typed.slice(0, -1) + '\n';
    else if (!this.opaque && !this.typed.includes('@')) this.clear();
  }
}
