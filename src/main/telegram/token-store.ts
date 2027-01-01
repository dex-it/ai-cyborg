import fs from 'node:fs';
import type { TokenCrypt } from '../remote/claude-token.ts';

const TOKEN = /^\d{3,20}:[A-Za-z0-9_-]{20,200}$/;

export const NO_STORAGE = 'в системе нет надёжного хранилища секретов: токен бота Cyborg открытым текстом не хранит';

/** Токен бота: в отличие от токена входа Claude, без шифрования системы не держится даже в памяти. */
export class TelegramTokenStore {
  constructor(
    private readonly file: string,
    private readonly crypt: TokenCrypt,
  ) {}

  problem(): string | null {
    try {
      return this.crypt.available() ? null : NO_STORAGE;
    } catch {
      return NO_STORAGE;
    }
  }

  get(): string | null {
    if (this.problem()) return null;
    try {
      const token = this.crypt.decrypt(fs.readFileSync(this.file));
      return TOKEN.test(token) ? token : null;
    } catch {
      return null;
    }
  }

  static parse(value: unknown): string {
    const token = typeof value === 'string' ? value.trim() : '';
    if (!TOKEN.test(token)) throw new Error('Это не токен бота: BotFather выдаёт строку вида 123456789:ABC…');
    return token;
  }

  set(token: string): void {
    const problem = this.problem();
    if (problem) throw new Error(problem);
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, this.crypt.encrypt(token), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  clear(): void {
    fs.rmSync(this.file, { force: true });
  }
}
