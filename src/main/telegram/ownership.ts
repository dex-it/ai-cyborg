import fs from 'node:fs';
import { writeJsonAtomic } from '../jsonfile.ts';
import { isAlive } from '../pid.ts';
import { lockPathOf, releaseLock, tryLock } from '../workspaces.ts';

/** Один экземпляр Cyborg на бота: второй опрос того же токена Telegram отвергает. */
export class BotOwnership {
  private held = false;

  constructor(
    private readonly base: string,
    private readonly alive: (pid: number) => boolean = isAlive,
    private readonly pid = process.pid,
    /** Замок старше загрузки системы ничей: номер его процесса мог достаться другой программе. */
    private readonly bootedAt: () => number = () => 0,
  ) {}

  /** null - бот наш; иначе имя воркспейса держащего окна. */
  take(workspace: string): { holder: string } | null {
    if (!this.owns()) {
      this.dropAncient();
      const lock = tryLock(this.base, this.pid, this.alive);
      // Свой номер в замке остался от прошлого процесса с тем же pid.
      if (lock.status !== 'locked' && !(lock.status === 'busy' && lock.pid === this.pid)) return { holder: this.holderName() };
      this.held = true;
      writeJsonAtomic(this.holderFile(), { workspace }, 0o600);
    }
    return null;
  }

  release(): void {
    if (!this.held) return;
    this.held = false;
    fs.rmSync(this.holderFile(), { force: true });
    releaseLock(this.base, this.pid);
  }

  private owns(): boolean {
    if (!this.held) return false;
    try {
      this.held = fs.readFileSync(lockPathOf(this.base), 'utf8').trim() === String(this.pid);
    } catch {
      this.held = false;
    }
    return this.held;
  }

  private dropAncient(): void {
    try {
      const lock = lockPathOf(this.base);
      if (fs.statSync(lock).mtimeMs < this.bootedAt()) fs.unlinkSync(lock);
    } catch {
      // Замка нет.
    }
  }

  private holderFile(): string {
    return `${this.base}.holder.json`;
  }

  private holderName(): string {
    try {
      const { workspace } = JSON.parse(fs.readFileSync(this.holderFile(), 'utf8')) as { workspace?: unknown };
      return typeof workspace === 'string' ? workspace.slice(0, 200) : '';
    } catch {
      return '';
    }
  }
}
