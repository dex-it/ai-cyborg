// Окно Cyborg: боковая панель, основная область, полоса инструментов, выезжающая панель и слой диалогов ядра.

import { WindowLayerView, type PluginsSnapshot, type Reply } from '@cyborg-harness/electron/window';
import type { AppApi } from '../main/preload.ts';
import { byId } from './dom.ts';
import { moveFocus } from './focus.ts';
import { Frames } from './frames.ts';
import { DEFAULT_SIDE, EMPTY_STAGE, nextStage, pick, shellPlan, type ShellPlan, type StageState } from './layout.ts';
import { notice } from './notice.ts';
import { PluginsPanel } from './plugins-panel.ts';
import { Tabs } from './tabs.ts';
import { workspaceDialog } from './workspace-dialog.ts';

const api = (window as unknown as { cyborgApp: AppApi }).cyborgApp;

/** Отказ главного процесса показывается человеку, а не теряется. */
function answered(what: string, reply: Promise<Reply | void>): void {
  void reply.then(
    (value) => {
      if (value?.error !== undefined) notice(what, value.error);
    },
    (error: unknown) => notice(what, error instanceof Error ? error.message : String(error)),
  );
}

const newWorkspace = workspaceDialog(api);
const revive = (id: string) => answered(`Не удалось включить ${id}`, api.enablePlugin(id));
const panel = new PluginsPanel({ revive, exportDiagnostics: () => answered('Диагностика не выгружена', api.exportDiagnostics()) });
const frames = new Frames({ setViewVisible: (id, view, visible) => api.setViewVisible(id, view, visible), revive });
const layer = new WindowLayerView(api, byId('shell', HTMLElement), byId('lock-layer', HTMLElement));

const roots = {
  pinned: byId('pinned', HTMLElement),
  side: byId('side-views', HTMLElement),
  toolbar: byId('toolbar', HTMLElement),
  stage: byId('stage', HTMLElement),
  strip: byId('strip', HTMLElement),
  popup: byId('popup', HTMLElement),
};
const popupToggle = byId('popup-toggle', HTMLButtonElement);

let snapshot: PluginsSnapshot | undefined;
let plan: ShellPlan | undefined;
let side: string | undefined;
let stage: StageState = EMPTY_STAGE;
let popupOpen = false;

const sideTabs = new Tabs(byId('side-tabs', HTMLElement), (key) => {
  side = key;
  paint();
});
const stageTabs = new Tabs(byId('stage-tabs', HTMLElement), (key) => {
  stage = { ...stage, current: key };
  paint();
});

/** Вкладки, видимость видов и панель - всё, что меняется без нового снимка. */
function paint(): void {
  if (!plan) return;
  side = pick(side, plan.side, DEFAULT_SIDE);
  sideTabs.sync(plan.side, side);
  stageTabs.sync(plan.stage.length > 1 ? plan.stage : [], stage.current);
  popupToggle.hidden = plan.popup.length === 0;
  popupToggle.textContent = plan.popup[0]?.title ?? 'Панель';
  popupOpen = popupOpen && plan.popup.length > 0;
  popupToggle.setAttribute('aria-expanded', String(popupOpen));
  roots.popup.dataset.open = String(popupOpen);
  roots.popup.inert = !popupOpen;
  const hidden = [...plan.side.filter((s) => s.key !== side), ...plan.stage.filter((s) => s.key !== stage.current), ...(popupOpen ? [] : plan.popup)];
  frames.show(new Set(hidden.map((s) => s.key)));
}

function banners(current: PluginsSnapshot): void {
  const problems = byId('banner-problems', HTMLElement);
  const stopped = current.plugins.filter((p) => p.state === 'stopped').map((p) => p.id);
  const lines = [...current.problems, ...(stopped.length ? [`Не работают плагины: ${stopped.join(', ')}. Причины - в окне «Плагины».`] : [])];
  problems.textContent = lines.join('\n');
  problems.hidden = lines.length === 0;

  const state = byId('banner-state', HTMLElement);
  const text = current.phase === 'no-workspace' ? 'Воркспейс не открыт.' : current.phase === 'failed' ? `Ядро плагинов не запустилось: ${current.error ?? ''}` : current.safeMode ? 'Безопасный режим: код плагинов не запускается.' : '';
  byId('banner-text', HTMLElement).textContent = text;
  state.hidden = text === '';
  byId('banner-open', HTMLButtonElement).hidden = current.phase !== 'no-workspace' && current.phase !== 'failed';
  byId('banner-create', HTMLButtonElement).hidden = current.phase !== 'no-workspace';
  byId('banner-safe', HTMLButtonElement).hidden = !current.safeMode;
}

function render(current: PluginsSnapshot): void {
  snapshot = current;
  plan = shellPlan(current.plugins, current.layout);
  frames.sync([
    { root: roots.pinned, slots: plan.pinned },
    { root: roots.side, slots: plan.side },
    { root: roots.toolbar, slots: plan.toolbar },
    { root: roots.stage, slots: plan.stage },
    { root: roots.strip, slots: plan.strip },
    { root: roots.popup, slots: plan.popup },
  ]);
  stage = nextStage(stage, plan.stage, current.documents, current.phase === 'ready');
  paint();
  banners(current);
  panel.sync(current);
  layer.sync(current.window, current.plugins, current.layout);
}

let loading = false;
let again = false;
/** Записи журнала идут пачками: пока снимок в пути, следующие изменения сливаются в один повтор. */
async function refresh(): Promise<void> {
  again = true;
  if (loading) return;
  loading = true;
  try {
    while (again) {
      again = false;
      render(await api.pluginsSnapshot());
    }
  } finally {
    loading = false;
  }
}

/** Плагин просит показать свой вид (`ctx.views.reveal`) или свой документ: окно открывает нужную вкладку. */
function reveal(pluginId: string, view?: string): void {
  if (!plan) return;
  const match = (s: { row: { id: string }; entry: { name: string } }) => s.row.id === pluginId && (view === undefined || s.entry.name === view);
  side = plan.side.find(match)?.key ?? side;
  stage = { ...stage, current: plan.stage.find(match)?.key ?? stage.current };
  if (plan.popup.some(match)) popupOpen = true;
  paint();
}

api.onPluginsChanged(() => void refresh());
api.onRevealView(({ id, view }) => reveal(id, view));
api.onRevealDocument((id) => {
  void refresh().then(() => {
    const owner = snapshot?.documents.find((d) => d.id === id)?.pluginId;
    if (owner === undefined || !plan) return;
    stage = { ...stage, current: plan.stage.find((s) => s.row.id === owner)?.key ?? stage.current };
    paint();
  });
});
api.onWindowCommand((command) => {
  if (command === 'cyborg.window.focus-next') moveFocus(1);
  if (command === 'cyborg.window.focus-prev') moveFocus(-1);
  if (command === 'app.plugins') panel.open();
  if (command === 'app.create-workspace') void newWorkspace.open();
});
popupToggle.addEventListener('click', () => {
  popupOpen = !popupOpen;
  paint();
});
byId('plugins-open', HTMLButtonElement).addEventListener('click', () => panel.open());
byId('banner-open', HTMLButtonElement).addEventListener('click', () => answered('Воркспейс не открыт', api.openWorkspace()));
byId('banner-create', HTMLButtonElement).addEventListener('click', () => void newWorkspace.open());
byId('banner-safe', HTMLButtonElement).addEventListener('click', () => answered('Перезапуск не удался', api.setSafeMode(false)));

void refresh();
void api.workspaceForm().then(({ firstRun }) => (firstRun ? newWorkspace.open() : undefined));
