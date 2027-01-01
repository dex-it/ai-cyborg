import { randomInt } from 'node:crypto';

// Без похожих знаков: код переписывают с экрана на телефон.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
export const CODE_TTL_MS = 10 * 60_000;
export const MAX_ATTEMPTS = 5;

/** Одноразовый код привязки: живёт в памяти, его видит только тот, кто сидит за Cyborg. */
export class BindingCode {
  private code: { value: string; issued: number; attempts: number } | null = null;

  constructor(private readonly now: () => number = () => Date.now()) {}

  issue(): void {
    this.code = { value: Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join(''), issued: this.now(), attempts: 0 };
  }

  clear(): void {
    this.code = null;
  }

  view(): { value: string; until: number } | null {
    if (this.code && this.now() - this.code.issued >= CODE_TTL_MS) this.code = null;
    return this.code && { value: this.code.value, until: this.code.issued + CODE_TTL_MS };
  }

  /** ageMs - возраст сообщения: написанное до выдачи кода попыткой не считается. */
  try(text: string, ageMs: number): boolean {
    const word = text.trim().replace(/^\/start(?:@\w+)?\s*/i, '');
    if (!this.view() || !this.code || !word || this.now() - ageMs < this.code.issued - 1000) return false;
    if (word.toUpperCase() === this.code.value) {
      this.code = null;
      return true;
    }
    if (++this.code.attempts >= MAX_ATTEMPTS) this.code = null;
    return false;
  }
}
