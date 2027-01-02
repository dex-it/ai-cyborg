import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { CYBORG_MODELS, phaseText, type CyborgAction, type CyborgCard, type CyborgModel, type CyborgView } from '../shared/cyborg';
import type { CyborgOutput, CyborgWindowApi } from '../shared/cyborg-window';
import { byId, el } from './dom';
import { ipcErrorText } from './ipc-error';
import { bundledFontReady, terminalStack } from './fonts';
import { osc52Allowed, osc52Text } from './osc52';
import { isClipboardKey, isMac } from './platform';
import { onThemeChange, terminalTheme } from './theme';

const api = (window as unknown as { cyborgWindow: CyborgWindowApi }).cyborgWindow;
const enabled = byId<HTMLInputElement>('cyborg-enabled');
const model = byId<HTMLSelectElement>('cyborg-model');
const restart = byId<HTMLButtonElement>('cyborg-restart');
const start = byId<HTMLButtonElement>('cyborg-start');
const host = byId('cyborg-host');
const errorLine = byId('cyborg-error');
const mac = isMac(api.platform);

const MODEL_NAMES: Record<CyborgModel, string> = { sonnet: 'Sonnet', opus: 'Opus', haiku: 'Haiku', fable: 'Fable' };
model.append(...CYBORG_MODELS.map((name) => new Option(MODEL_NAMES[name], name)));

const term = new Terminal({
  fontFamily: 'monospace',
  fontSize: 13,
  scrollback: 10000,
  minimumContrastRatio: 4.5,
  theme: terminalTheme(),
});
const fit = new FitAddon();
term.loadAddon(fit);
term.open(host);
onThemeChange(() => {
  term.options.theme = terminalTheme();
});

let lastUserAt = -Infinity;
for (const type of ['keydown', 'mousedown', 'mouseup']) {
  window.addEventListener(type, (event) => {
    if (event.isTrusted) lastUserAt = performance.now();
  }, true);
}
term.parser.registerOscHandler(52, (data) => {
  const focused = document.hasFocus() && document.activeElement === term.textarea;
  const text = osc52Allowed(focused, performance.now(), lastUserAt) ? osc52Text(data) : undefined;
  if (text !== undefined) void navigator.clipboard.writeText(text).catch(() => undefined);
  return true;
});
term.onData((data) => api.write(data));
term.attachCustomKeyEventHandler((event) => {
  if (event.key === 'Enter' && event.shiftKey && !event.ctrlKey && !event.altKey) {
    if (event.type === 'keydown') api.write('\x1b\r');
    return false;
  }
  if (event.type !== 'keydown' || mac) return true;
  if (isClipboardKey(event, 'KeyC')) {
    const selection = term.getSelection();
    if (selection) void navigator.clipboard.writeText(selection);
    return false;
  }
  if (isClipboardKey(event, 'KeyV')) {
    void navigator.clipboard.readText().then((text) => term.paste(text));
    return false;
  }
  return true;
});

function align(): void {
  fit.fit();
  api.resize(term.cols, term.rows);
}
new ResizeObserver(align).observe(host);

async function run(action: () => Promise<unknown>): Promise<void> {
  errorLine.textContent = '';
  try {
    await action();
  } catch (error) {
    errorLine.textContent = ipcErrorText(error);
  }
}

function cardNode(card: CyborgCard): HTMLElement {
  const node = el('article', 'cyborg-card');
  node.dataset.card = card.id;
  node.append(el('h3', '', card.title), ...card.lines.map((line) => el('p', '', line)));
  if (card.reason) node.append(el('p', 'dim', `Причина: ${card.reason}`));
  if (card.text) node.append(el('pre', 'cyborg-text', card.text));
  const footer = el('footer');
  for (const [label, yes] of [[card.yes, true], [card.no, false]] as const) {
    const button = el('button', yes ? 'primary' : '', label) as HTMLButtonElement;
    button.type = 'button';
    button.addEventListener('click', () => {
      for (const b of footer.querySelectorAll('button')) b.disabled = true;
      void run(async () => {
        const late = await api.press(card.id, yes);
        if (late) errorLine.textContent = late;
      });
    });
    footer.append(button);
  }
  node.append(footer);
  return node;
}

function actionNode(action: CyborgAction): HTMLElement {
  const node = el('li');
  node.dataset.outcome = action.outcome;
  const time = el('time', '', new Date(action.at).toLocaleString('ru', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }));
  node.append(time, el('p', 'what', action.what));
  const about = [action.origin, action.reason && `причина: ${action.reason}`].filter(Boolean).join(' - ');
  if (about) node.append(el('p', 'dim', about));
  if (action.text) {
    const details = el('details');
    details.append(el('summary', 'dim', 'Текст'), el('pre', 'cyborg-text', action.text));
    node.append(details);
  }
  return node;
}

const actionKey = ({ at, what }: CyborgAction): string => `${at} ${what}`;
let shownActions: string[] = [];
let shownCards = '';

function render(view: CyborgView): void {
  enabled.checked = view.enabled;
  enabled.disabled = !view.workspace;
  model.value = view.model;
  model.disabled = !view.workspace;
  restart.disabled = !view.enabled;
  byId('cyborg-state').textContent = [phaseText(view), view.project ? `проект ${view.project}` : ''].filter(Boolean).join(' · ');
  byId('cyborg-state').dataset.phase = view.phase;
  const hint = byId('cyborg-hint');
  hint.hidden = view.enabled;
  start.hidden = !view.workspace;
  (hint.querySelector('p') as HTMLElement).textContent = view.workspace
    ? 'Сессия Cyborg управляет вкладками всех проектов воркспейса: показывает, кто чем занят, открывает вкладки с заданием, пишет им и закрывает. Пока ты за компьютером, она работает только по твоей просьбе. Модель выбирается наверху, расходуется лимит твоей подписки.'
    : 'Воркспейс не открыт.';
  // Раскрытый текст и нажатая кнопка переживают обновление: узлы пересобираются только при смене состава.
  const cards = view.cards.map((c) => c.id).join();
  if (cards !== shownCards) {
    shownCards = cards;
    byId('cyborg-cards').replaceChildren(...view.cards.map(cardNode));
  }
  const keys = view.actions.map(actionKey);
  if (keys.join('\n') !== shownActions.join('\n')) {
    shownActions = keys;
    byId('cyborg-actions').replaceChildren(...[...view.actions].reverse().map(actionNode));
  }
}

start.addEventListener('click', () => void run(async () => {
  await api.enable(true);
  term.focus();
}));
enabled.addEventListener('change', () => void run(() => api.enable(enabled.checked)));
model.addEventListener('change', () => void run(() => api.setModel(model.value as CyborgModel)));
restart.addEventListener('click', () => {
  if (confirm('Начать новый разговор?\n\nПрежний разговор сессии Cyborg забудется, вкладки останутся.')) void run(() => api.restart());
});

// Вывод, пришедший раньше ответа open, мог уже войти в его буфер.
let early: CyborgOutput[] | null = [];
api.onData((output) => (early ? early.push(output) : term.write(output.data)));
let viewed = false;
api.onView((view) => {
  viewed = true;
  render(view);
});
function setFont(family: string): void {
  term.options.fontFamily = terminalStack(family);
  align();
}
let fontSent = false;
void run(async () => {
  await bundledFontReady();
  setFont('');
  api.onFont((family) => {
    fontSent = true;
    setFont(family);
  });
  const { output, view, font } = await api.open();
  if (!fontSent) setFont(font);
  term.write(output.data);
  for (const late of early ?? []) if (late.end > output.end) term.write(late.data);
  early = null;
  if (!viewed) render(view);
  term.focus();
});
