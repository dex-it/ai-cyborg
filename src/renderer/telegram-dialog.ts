import { speechText, stateText, type SpeechAction, type TelegramSettings, type TelegramView } from '../shared/telegram';
import { byId } from './dom';
import { ipcErrorText } from './ipc-error';

export interface TelegramApi {
  telegramView(): Promise<TelegramView>;
  telegramSetToken(token: string): Promise<TelegramView>;
  telegramClearToken(): Promise<TelegramView>;
  telegramEnable(on: boolean): Promise<TelegramView>;
  telegramSettings(settings: TelegramSettings): Promise<TelegramView>;
  telegramUnbind(): Promise<TelegramView>;
  telegramNewCode(): Promise<TelegramView>;
  telegramSpeech(action: SpeechAction): Promise<TelegramView>;
  openUrl(url: string): Promise<unknown>;
}

const time = (at: number): string => new Date(at).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });

/** Окно «Telegram»: токен уходит в главный процесс один раз и обратно не возвращается. */
export class TelegramDialog {
  private readonly dialog = byId<HTMLDialogElement>('telegram-dialog');
  private readonly error = byId('telegram-error');
  private readonly token = byId<HTMLInputElement>('telegram-token');
  private readonly connect = byId<HTMLButtonElement>('telegram-connect');
  private readonly enabled = byId<HTMLInputElement>('telegram-enabled');
  private readonly content = byId<HTMLSelectElement>('telegram-content');
  private readonly when = byId<HTMLSelectElement>('telegram-when');
  private readonly speech = byId<HTMLButtonElement>('telegram-speech');
  private expiry: number | undefined;
  private busy = false;

  constructor(private readonly api: TelegramApi) {
    this.connect.addEventListener('click', () => void this.submitToken());
    this.token.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      void this.submitToken();
    });
    byId('telegram-clear').addEventListener('click', () => {
      if (confirm('Удалить токен бота?\n\nБот выключится во всех воркспейсах, привязка снимется.')) void this.run(() => this.api.telegramClearToken());
    });
    byId('telegram-unbind').addEventListener('click', () => {
      if (confirm('Отвязать человека от бота?')) void this.run(() => this.api.telegramUnbind());
    });
    byId('telegram-new-code').addEventListener('click', () => void this.run(() => this.api.telegramNewCode()));
    byId('telegram-open-bot').addEventListener('click', () => {
      const name = byId('telegram-open-bot').dataset.bot;
      if (name) void this.api.openUrl(`https://t.me/${name}`);
    });
    this.enabled.addEventListener('change', () => void this.run(() => this.api.telegramEnable(this.enabled.checked)));
    for (const select of [this.content, this.when]) {
      select.addEventListener('change', () => void this.run(() => this.api.telegramSettings({ content: this.content.value, when: this.when.value } as TelegramSettings)));
    }
    this.speech.addEventListener('click', () => {
      const action = this.speech.dataset.action as SpeechAction;
      if (action !== 'remove' || confirm('Удалить распознавание голоса?\n\nГолосовые бот принимать перестанет, пока его не установить снова.')) void this.run(() => this.api.telegramSpeech(action));
    });
    byId('telegram-close').addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('close', () => {
      this.token.value = '';
      clearTimeout(this.expiry);
    });
  }

  async open(): Promise<void> {
    if (this.dialog.open) return;
    this.fail('');
    await this.run(() => this.api.telegramView());
    this.dialog.showModal();
    (this.token.disabled ? byId('telegram-close') : this.token).focus();
  }

  update(view: TelegramView): void {
    if (this.dialog.open && !this.busy) this.render(view);
  }

  private async submitToken(): Promise<void> {
    const token = this.token.value.trim();
    if (!token || this.busy) return;
    await this.run(() => this.api.telegramSetToken(token), 'Проверяю…');
  }

  private async run(action: () => Promise<TelegramView>, progress?: string): Promise<void> {
    this.busy = true;
    this.fail('');
    this.connect.disabled = true;
    if (progress) this.connect.textContent = progress;
    try {
      const view = await action();
      this.token.value = '';
      this.render(view);
    } catch (error) {
      const view = await this.api.telegramView().catch(() => null);
      if (view) this.render(view);
      this.fail(ipcErrorText(error));
    } finally {
      this.busy = false;
    }
  }

  private fail(text: string): void {
    this.error.textContent = text;
    this.error.hidden = !text;
  }

  private render(view: TelegramView): void {
    const { bot, owner, code } = view;
    byId('telegram-state').textContent = bot ? `${bot.name} (@${bot.username}): ${stateText(view.state)}` : stateText(view.state);
    byId('telegram-storage').textContent = view.storageProblem ?? '';
    byId('telegram-storage').hidden = !view.storageProblem;
    byId('telegram-config').textContent = view.configProblem ?? '';
    byId('telegram-config').hidden = !view.configProblem;
    this.token.disabled = !!view.storageProblem;
    this.connect.disabled = !!view.storageProblem;
    this.connect.textContent = bot ? 'Заменить' : 'Подключить';
    byId('telegram-clear').hidden = !bot;
    byId('telegram-bound').hidden = !bot;

    byId('telegram-owner').hidden = !owner;
    byId('telegram-owner-name').textContent = owner ? `Привязан человек: ${owner.name}, идентификатор ${owner.id}` : '';
    byId('telegram-binding').hidden = !!owner || !view.enabled;
    byId('telegram-code').textContent = code?.value ?? '';
    byId('telegram-code-hint').textContent = code ? `Отправь этот код боту в личном чате. Действует до ${time(code.until)}, один раз.` : 'Кода нет: срок вышел либо попытки кончились.';
    byId('telegram-open-bot').dataset.bot = bot?.username ?? '';
    clearTimeout(this.expiry);
    if (code) this.expiry = window.setTimeout(() => void this.api.telegramView().then((next) => this.update(next)), Math.max(0, code.until - Date.now()) + 500);

    this.enabled.checked = view.enabled;
    this.content.value = view.settings.content;
    this.when.value = view.settings.when;
    byId('telegram-speech-state').textContent = speechText(view.speech);
    const { state, bytes } = view.speech;
    this.speech.dataset.action = state === 'ready' ? 'remove' : state === 'loading' ? 'cancel' : 'install';
    this.speech.textContent = state === 'ready' ? 'Удалить' : state === 'loading' ? 'Отменить' : 'Установить';
    this.speech.hidden = state === 'absent' && !bytes;
    byId('telegram-idle').hidden = view.idleKnown || view.settings.when !== 'away';
    byId('telegram-dropped').textContent = view.droppedToday ? `Отброшено чужих сообщений за день: ${view.droppedToday}` : '';
  }
}
