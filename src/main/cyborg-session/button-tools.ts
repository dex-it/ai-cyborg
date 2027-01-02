import { GESTURES } from '../../shared/actions.ts';
import type { McpTool } from '../mcp.ts';

export const LIST_BUTTONS_TOOL = 'list_buttons';
export const ADD_BUTTON_TOOL = 'add_button';
export const UPDATE_BUTTON_TOOL = 'update_button';
export const DISABLE_BUTTON_TOOL = 'disable_button';
export const BUTTON_TOOLS: readonly string[] = [LIST_BUTTONS_TOOL, ADD_BUTTON_TOOL, UPDATE_BUTTON_TOOL, DISABLE_BUTTON_TOOL];

const WINDOW_ONLY = ' Действует только в ходе, который человек начал в окне «Сессия Cyborg»; в ходе по сообщению из Telegram или событию вкладок - отказ.';
const CARD = 'Cyborg подтверждает вызов у человека карточкой в окне и исполняет сам.';
const LAYER_SCHEMA = { type: 'string', enum: ['workspace', 'all'], description: 'workspace (по умолчанию) - кнопки проекта (project); all - все проекты: только если человек сам сказал «во все проекты».' };
const PLACE_SCHEMA = {
  type: 'string',
  enum: ['bar', 'tree', 'mr', 'task', 'jira'],
  description: 'bar (по умолчанию) - кнопка полосы сессии; tree - пункт меню строки дерева файлов (правый клик, жест, сочетание); mr, task, jira - кнопки запуска новой сессии у MR, задачи GitHub/GitLab, задачи Jira (только layer: "all").',
};
const ACTIONS_ABOUT =
  ' Вид действия (только bar и tree): kind agent (по умолчанию) - text уходит репликой в сессию; kind console - text - команда оболочки, идёт в окне терминала (mode: terminal) или в фоне (mode: background), mode обязателен. ' +
  'Подстановки: в дереве {path}, {rel}, {dir}, {name}, {root}, {branch}, {pr}, {task}; у полосы {branch}, {pr}, {task}. ' +
  'Пункт дерева показывается у строк по applies (file, dir, root, any) и маске имени mask (шаблоны через запятую, например «*.ts, *.md»). ' +
  'Запускает действие только человек: инструмента запуска нет. Консольная команда, заведённая или изменённая тобой, не одобрена: перед первым запуском человек подтвердит её текст либо одобрит, сохранив слой в окне «Кнопки».';
const KIND_SCHEMA = { type: 'string', enum: ['agent', 'console'], description: 'agent - реплика сессии; console - команда оболочки. Встроенные пункты дерева не заводятся.' };
const MODE_SCHEMA = { type: 'string', enum: ['terminal', 'background'], description: 'Только у console: terminal - в окне терминала, background - в фоне с итогом уведомлением.' };
const APPLIES_SCHEMA = { type: 'string', enum: ['file', 'dir', 'root', 'any'], description: 'Только tree: у каких строк показывать пункт.' };
const MASK_SCHEMA = { type: 'string', description: 'Только tree: маска имени строки, шаблоны через запятую; пусто - любое имя.' };
const GESTURE = 'Только tree: жест мыши по строке. Передавай, только если человек сам назвал жест; сам не выбирай.';

/** Управление элементами Cyborg: есть только у её сессии, действует только в ходе, начатом человеком в её окне. */
export function buttonTools(project: object, reason: object): McpTool[] {
  const text = 'У kind agent - реплика, которую кнопка отправит сессии, одной строкой; не начинается с «!». Текст с «/» в начале только вставляется без Enter. У kind console - команда оболочки как есть. У кнопок запуска - промпт новой сессии с подстановками места ({mr_url}; {task_url}, {status_command}; {jira_key}).';
  const hotkey = 'Сочетание клавиш вида «Alt+M» или «F5». Передавай, только если человек сам назвал сочетание; сам не выбирай. Занятое сочетание запись верхнего слоя забирает у нижней.';
  return [
    {
      name: LIST_BUTTONS_TOOL,
      description: 'Действующий набор кнопок и пунктов проекта по местам (bar, tree, mr, task, jira): подпись, вид, текст, режим, сочетание, жест, происхождение, выключена ли, в каком слое изменена; у консольных - одобрена ли. В tree видны и встроенные пункты (kind builtin). Вызови перед add_button, update_button и disable_button, чтобы не завести дубль.' + WINDOW_ONLY,
      inputSchema: { type: 'object', properties: { project }, additionalProperties: false },
    },
    {
      name: ADD_BUTTON_TOOL,
      description: 'Добавляет кнопку по просьбе человека: полосы сессии, пункт дерева файлов (в слой проекта) либо кнопку запуска новой сессии у MR, задачи или Jira (только layer: "all"). Подпись, занятая в действующем наборе или встроенным пунктом дерева, - отказ: поменять - update_button. ' + CARD + WINDOW_ONLY + ACTIONS_ABOUT,
      inputSchema: {
        type: 'object',
        properties: {
          place: PLACE_SCHEMA,
          project,
          label: { type: 'string', minLength: 1, description: 'Подпись до 40 знаков.' },
          text: { type: 'string', minLength: 1, description: text },
          submit: { type: 'boolean', description: 'true - с Enter, по умолчанию только вставить (только полоса).' },
          hotkey: { type: 'string', description: hotkey },
          description: { type: 'string', description: 'Подсказка кнопки.' },
          layer: LAYER_SCHEMA,
          kind: KIND_SCHEMA,
          mode: MODE_SCHEMA,
          applies: APPLIES_SCHEMA,
          mask: MASK_SCHEMA,
          gesture: { type: 'string', enum: [...GESTURES], description: GESTURE },
          reason,
        },
        required: ['label', 'text', 'reason'],
        additionalProperties: false,
      },
    },
    {
      name: UPDATE_BUTTON_TOOL,
      description: 'Меняет названные поля кнопки или пункта дерева: у встроенной и общей записи в проекте - частичной записью, остальные поля берутся снизу. Подпись унаследованной записи не меняется. Вид (kind) меняется только вместе с text. Новый text консольной команды снова не одобрен; смена одного mode одобрение сохраняет. ' + CARD + WINDOW_ONLY + ACTIONS_ABOUT,
      inputSchema: {
        type: 'object',
        properties: {
          place: PLACE_SCHEMA,
          project,
          label: { type: 'string', minLength: 1, description: 'Подпись кнопки.' },
          layer: LAYER_SCHEMA,
          text: { type: 'string', description: text + ' Новый text без submit значит «только вставить».' },
          submit: { type: 'boolean' },
          hotkey: { type: ['string', 'null'], description: hotkey + ' null снимает сочетание.' },
          description: { type: 'string' },
          new_label: { type: 'string', description: 'Новая подпись: только у своей кнопки слоя.' },
          kind: KIND_SCHEMA,
          mode: MODE_SCHEMA,
          applies: APPLIES_SCHEMA,
          mask: MASK_SCHEMA,
          gesture: { type: ['string', 'null'], enum: [...GESTURES, null], description: GESTURE + ' null снимает жест.' },
          reset: { type: 'array', items: { type: 'string', enum: ['text', 'submit', 'hotkey', 'description', 'applies', 'mask', 'gesture'] }, description: 'Поля, которые вернуть к значению снизу (applies, mask, gesture - только tree).' },
          reason,
        },
        required: ['label', 'reason'],
        additionalProperties: false,
      },
    },
    {
      name: DISABLE_BUTTON_TOOL,
      description: 'Выключает кнопку или пункт дерева в слое (запись пропадает с полосы или из меню и освобождает сочетание и жест) или включает обратно: disabled: false. Встроенные кнопки запуска не выключаются. ' + CARD + WINDOW_ONLY,
      inputSchema: {
        type: 'object',
        properties: { place: PLACE_SCHEMA, project, label: { type: 'string', minLength: 1 }, layer: LAYER_SCHEMA, disabled: { type: 'boolean', description: 'true (по умолчанию) - выключить, false - включить.' }, reason },
        required: ['label', 'reason'],
        additionalProperties: false,
      },
    },
  ];
}
