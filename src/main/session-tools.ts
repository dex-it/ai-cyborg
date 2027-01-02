import { randomUUID } from 'node:crypto';
import { GESTURES } from '../shared/actions';
import type { McpBackend, McpTool } from './mcp.ts';
import { branchNameProblem } from './branch-name.ts';
import { cleanMessage } from './clean-text.ts';
import { EFFORTS, MODELS, readModelChoice, type ModelChoice } from './claude-args.ts';
import type { JiraIssue } from './jira.ts';
import type { Mr } from './mrs.ts';
import type { SayResult, SessionInfo } from './sessions.ts';
import type { Task } from './trackers.ts';

export const OPEN_SESSION_TOOL = 'open_session';
export const LIST_SESSIONS_TOOL = 'list_sessions';
export const SEND_TO_SESSION_TOOL = 'send_to_session';
export const SET_TASK_TOOL = 'set_task';
export const CLOSE_SESSION_TOOL = 'close_session';
export const SPAWN_AGENT_TOOL = 'spawn_agent';
export const CLOSE_AGENT_TOOL = 'close_agent';
export const REPORT_DONE_TOOL = 'report_done';
export const REPORT_PASSPORT_TOOL = 'report_passport';
export const LIST_PASSPORT_ITEMS_TOOL = 'list_passport_items';
export const CLOSE_PASSPORT_ITEM_TOOL = 'close_passport_item';
export const LIST_BUTTONS_TOOL = 'list_buttons';
export const ADD_BUTTON_TOOL = 'add_button';
export const UPDATE_BUTTON_TOOL = 'update_button';
export const DISABLE_BUTTON_TOOL = 'disable_button';
export const BUTTON_TOOLS = [LIST_BUTTONS_TOOL, ADD_BUTTON_TOOL, UPDATE_BUTTON_TOOL, DISABLE_BUTTON_TOOL];

export type SessionKind = 'local' | 'remote';

export interface ToolContext {
  kind: SessionKind;
  /** Хосты проекта вызывающей: без них spawn_agent и close_agent не отдаются. */
  hosts: string[];
  /** Вызывающую открыла другая сессия: локальной дочерней отдаётся report_done. */
  child?: boolean;
  /** Кнопки полосы правятся инструментами: у сессии есть порт кнопок. */
  buttons?: boolean;
  /** Вкладка ведёт пробу паспорта проекта: ей отдаётся report_passport. */
  passport?: boolean;
  /** Вкладка ведёт настройку паспорта проекта: ей отдаются список открытых пунктов и закрытие пункта. */
  passportFix?: boolean;
}

/** Промпт новой сессии уходит позиционным аргументом claude, а Linux ограничивает один аргумент 128 КиБ (MAX_ARG_STRLEN). */
export const MAX_TEXT_BYTES = 100_000;

export const HANDOFF_TIMEOUT_MS = 20_000;

/** Хвост ответа в list_sessions: итог работы обычно в конце ответа. */
export const ANSWER_TAIL = 1500;

/** Своя вкладка закрывается после ответа: иначе результат вызова не дошёл бы до её диалога и пропал бы из возобновлённой сессии. */
export const CLOSE_SELF_DELAY_MS = 1000;

/** Каталоги вызывающей сессии - перечень в схеме: модель видит, из чего выбирать активный каталог новой. */
export function sessionTools(dirs: string[], context: ToolContext = { kind: 'local', hosts: [] }): McpTool[] {
  const all = localTools(dirs);
  const byName = (...names: string[]): McpTool[] => all.filter((t) => names.includes(t.name));
  const extra = [
    ...(context.buttons ? buttonTools() : []),
    ...(context.passport ? [reportPassportTool()] : []),
    ...(context.passportFix ? [listPassportItemsTool(), closePassportItemTool(dirs)] : []),
  ];
  if (context.kind === 'remote') return [...byName(LIST_SESSIONS_TOOL, SEND_TO_SESSION_TOOL, SET_TASK_TOOL), reportDoneTool('remote'), ...extra];
  const local = context.child ? [...all, reportDoneTool('local')] : all;
  return context.hosts.length ? [...local, spawnAgentTool(dirs, context.hosts), closeAgentTool(), ...extra] : [...local, ...extra];
}

const LAYER_SCHEMA = { type: 'string', enum: ['workspace', 'all'], description: 'workspace (по умолчанию) - кнопки этого проекта; all - все проекты: только если человек сам сказал «во все проекты».' };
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

/** Инструменты кнопок: человек просит «добавь кнопку …», и она появляется без окна и правки файлов. */
function buttonTools(): McpTool[] {
  const text = 'У kind agent - реплика, которую кнопка отправит сессии, одной строкой; не начинается с «!». Текст с «/» в начале только вставляется без Enter. У kind console - команда оболочки как есть. У кнопок запуска - промпт новой сессии с подстановками места ({mr_url}; {task_url}, {status_command}; {jira_key}).';
  const hotkey = 'Сочетание клавиш вида «Alt+M» или «F5». Передавай, только если человек сам назвал сочетание; сам не выбирай. Занятое сочетание запись верхнего слоя забирает у нижней.';
  return [
    {
      name: LIST_BUTTONS_TOOL,
      description: 'Действующий набор кнопок и пунктов этого проекта по местам (bar, tree, mr, task, jira): подпись, вид, текст, режим, сочетание, жест, происхождение, выключена ли, в каком слое изменена; у консольных - одобрена ли. В tree видны и встроенные пункты (kind builtin). Вызови перед add_button, update_button и disable_button, чтобы не завести дубль.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: ADD_BUTTON_TOOL,
      description: 'Добавляет кнопку по просьбе человека: полосы сессии, пункт дерева файлов (в слой проекта) либо кнопку запуска новой сессии у MR, задачи или Jira (только layer: "all"). Подпись, занятая в действующем наборе или встроенным пунктом дерева, - отказ: поменять - update_button. Вызов подтверждает человек; у полосы появится уведомление с «Отменить».' + ACTIONS_ABOUT,
      inputSchema: {
        type: 'object',
        properties: {
          place: PLACE_SCHEMA,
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
        },
        required: ['label', 'text'],
        additionalProperties: false,
      },
    },
    {
      name: UPDATE_BUTTON_TOOL,
      description: 'Меняет названные поля кнопки или пункта дерева: у встроенной и общей записи в проекте - частичной записью, остальные поля берутся снизу. Подпись унаследованной записи не меняется. Вид (kind) меняется только вместе с text. Новый text консольной команды снова не одобрен; смена одного mode одобрение сохраняет. Вызов подтверждает человек.' + ACTIONS_ABOUT,
      inputSchema: {
        type: 'object',
        properties: {
          place: PLACE_SCHEMA,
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
        },
        required: ['label'],
        additionalProperties: false,
      },
    },
    {
      name: DISABLE_BUTTON_TOOL,
      description: 'Выключает кнопку или пункт дерева в слое (запись пропадает с полосы или из меню и освобождает сочетание и жест) или включает обратно: disabled: false. Встроенные кнопки запуска не выключаются. Вызов подтверждает человек.',
      inputSchema: {
        type: 'object',
        properties: { place: PLACE_SCHEMA, label: { type: 'string', minLength: 1 }, layer: LAYER_SCHEMA, disabled: { type: 'boolean', description: 'true (по умолчанию) - выключить, false - включить.' } },
        required: ['label'],
        additionalProperties: false,
      },
    },
  ];
}

function reportDoneTool(kind: SessionKind): McpTool {
  return {
    name: REPORT_DONE_TOOL,
    description:
      'Сдаёт итог работы: Cyborg пересылает его сессии, которая тебя запустила, либо показывает человеку уведомлением. ' +
      `Вызывай, когда закончил, упёрся в препятствие или не справился; ${kind === 'remote' ? 'ветку запушь и PR открой до вызова' : 'работу закоммить в свою ветку до вызова'}. ` +
      'Сессия после итога остаётся: следующее сообщение начинает новый круг работы, и итог круга сдаётся снова. ' +
      'Если ответ - ошибка связи с Cyborg, вызов не состоялся: повтори его позже.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['ok', 'failed', 'blocked'], description: 'ok - задача выполнена; failed - не вышло; blocked - нужен человек или чужое решение.' },
        summary: { type: 'string', minLength: 1, description: 'Итог: что сделано, что осталось, на что обратить внимание.' },
        branch: { type: 'string', description: 'Ветка с работой, запушенная в origin.' },
        pr: { type: 'string', description: 'Ссылка https на PR.' },
      },
      required: ['status', 'summary'],
      additionalProperties: false,
    },
  };
}

function reportPassportTool(): McpTool {
  return {
    name: REPORT_PASSPORT_TOOL,
    description:
      'Сдаёт итог пробы паспорта проекта одним вызовом: по каждой способности из задания - ответ и источник. ' +
      'Cyborg сам проверяет источник (файл внутри рабочей копии, строка не за концом файла): несуществующий источник даёт исход «выдумывает». ' +
      'Ответ - ошибка с причиной: поправь запись и вызови снова.',
    inputSchema: {
      type: 'object',
      properties: {
        capabilities: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Идентификатор способности из задания.' },
              outcome: { type: 'string', enum: ['found', 'unknown'], description: 'found - ответ найден; unknown - в проекте ответа нет.' },
              answer: { type: 'string', description: 'Ответ на вопрос способности текстом.' },
              source: { type: 'string', description: 'Путь файла от корня рабочей копии, при желании со строкой: docs/a.md:12.' },
            },
            required: ['id', 'outcome'],
            additionalProperties: false,
          },
        },
      },
      required: ['capabilities'],
      additionalProperties: false,
    },
  };
}

function listPassportItemsTool(): McpTool {
  return {
    name: LIST_PASSPORT_ITEMS_TOOL,
    description:
      'Открытые пункты паспорта проекта, те же, что считает точка: способности с пробелом - id, имя, вопрос, репозиторий, причины (пробел по файлу либо исход пробы); пункты указателя неглавных репозиториев (closable: false) - закрываются правкой index.md, а не закрытием; заметки для человека. Пунктов нет - «Открытых пунктов нет.» ' +
      'Файлы способностей проверяются в дереве этой сессии (её worktree, если она в него ушла), исходы пробы, «Не нужно» и закрытия - по рабочей копии. ' +
      'Вызывай в начале и после каждого пункта.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  };
}

function closePassportItemTool(dirs: string[]): McpTool {
  return {
    name: CLOSE_PASSPORT_ITEM_TOOL,
    description:
      'Закрывает пункт паспорта, когда информации достаточно для вопроса способности и человек словами согласился с итогом. Cyborg проверяет механически: у файла способности нет пробела по файлам, source - существующий файл дерева сессии; отказ приходит с причиной - поправь и вызови снова. ' +
      'Пункт, у которого был только пробел по файлу, после правки файла уходит из списка сам: его не закрывают. Файлы паспорта и документы Cyborg не правит. Отметка пишется в рабочую копию, не в ветку: из worktree окно засчитает её после слияния. Вызов человек подтверждает в терминале.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Идентификатор способности из списка открытых пунктов.' },
        repo: { type: 'string', enum: dirs, description: 'Репозиторий пункта, как в списке.' },
        answer: { type: 'string', minLength: 1, description: 'Ответ на вопрос способности и где он записан, одной-двумя фразами: та сводка, с которой согласился человек.' },
        source: { type: 'string', minLength: 1, description: 'Документ проекта с ответом: путь от корня репозитория, при желании со строкой: docs/a.md:12.' },
      },
      required: ['id', 'repo', 'answer', 'source'],
      additionalProperties: false,
    },
  };
}

/** Без них дочерняя получила бы модель по умолчанию, а не подобранную под её часть. */
const MODEL_PROPS = {
  model: { type: 'string', enum: [...MODELS], description: 'Модель новой сессии; не задана - модель Claude Code по умолчанию.' },
  effort: { type: 'string', enum: [...EFFORTS], description: 'Effort новой сессии; не задан - по умолчанию.' },
};

function spawnAgentTool(dirs: string[], hosts: string[]): McpTool {
  return {
    name: SPAWN_AGENT_TOOL,
    description:
      'Запускает агента - сессию Claude Code на сервере разработчика по SSH - и отправляет ему prompt первым сообщением. ' +
      'На хосте у агента свои клоны origin всех репозиториев проекта: repo - рабочий и стоит на ветке branch (нет такой ветки в origin - создаётся от ветки по умолчанию), ' +
      'остальные подключены как дополнительные и остаются на ветке по умолчанию origin. Вкладка открывается в фоне, возвращается её номер. ' +
      'Агент этого диалога не видит: prompt - самодостаточное задание. Закончив, агент вызывает report_done, и его итог приходит тебе сообщением; ' +
      'после итога агент остаётся открытым: send_to_session продолжает его работу новым кругом, close_agent завершает и убирает клоны. ' +
      'Агент, 2 ч ждущий ввода, засыпает: вкладка закрывается, клоны и разговор остаются на хосте, и человек может продолжить его из «Истории». ' +
      'Лимиты по умолчанию: 4 агента на хост, 4 ч на круг работы, 30 мин простоя в работе; превышение закрывает агента с итогом failed. Вызов подтверждает человек.',
    inputSchema: {
      type: 'object',
      properties: {
        host: { type: 'string', enum: hosts, description: 'Алиас хоста из ~/.ssh/config, заданный в проекте.' },
        repo: { type: 'string', enum: dirs, description: 'Рабочий репозиторий агента - один из каталогов проекта.' },
        branch: { type: 'string', description: 'Ветка, на которой агент работает; не начинается с «-».' },
        prompt: { type: 'string', minLength: 1, description: 'Первое сообщение агента: задание целиком. Не начинается с «-».' },
        limits: {
          type: 'object',
          properties: {
            max_agents_per_host: { type: 'integer', minimum: 1, maximum: 16 },
            task_timeout_min: { type: 'integer', minimum: 1, maximum: 1440 },
            idle_timeout_min: { type: 'integer', minimum: 1, maximum: 1440 },
          },
          additionalProperties: false,
        },
        keep: { type: 'boolean', description: 'Не удалять клоны, если сессия завершится сама, без close_agent.' },
        ...MODEL_PROPS,
      },
      required: ['host', 'repo', 'branch', 'prompt'],
      additionalProperties: false,
    },
  };
}

function closeAgentTool(): McpTool {
  return {
    name: CLOSE_AGENT_TOOL,
    description:
      'Завершает удалённого агента (вкладку проекта) в любом состоянии и удаляет его клоны на хосте. ' +
      'Клон с незапушенными коммитами, изменениями, stash остаётся: в ответе его путь на хосте. keep: true завершает сессию и оставляет клоны. Вызов подтверждает человек.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'integer', description: 'Номер удалённой сессии из list_sessions.' },
        keep: { type: 'boolean', description: 'Клоны не удалять.' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  };
}

function localTools(dirs: string[]): McpTool[] {
  return [
    {
      name: OPEN_SESSION_TOOL,
      description:
        'Открывает в Cyborg новую вкладку - сессию Claude Code в том же проекте - и отправляет ей prompt первым сообщением. ' +
        'Новая сессия работает параллельно и этого диалога не видит, поэтому prompt - самодостаточное задание: цель, контекст, пути, ветки, критерий готовности. ' +
        'Можно начать его слэш-командой. repo - рабочий (активный) каталог новой сессии; остальные каталоги проекта подключаются к ней через --add-dir. ' +
        'Вкладка открывается в фоне, текущая остаётся активной. Состояние и ответ новой сессии - в list_sessions, дописать ей - send_to_session.',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', minLength: 1, description: 'Первое сообщение новой сессии: задание целиком. Не начинается с «-».' },
          repo: { type: 'string', enum: dirs, description: 'Рабочий каталог новой сессии - один из каталогов проекта.' },
          ...MODEL_PROPS,
        },
        required: ['prompt', 'repo'],
        additionalProperties: false,
      },
    },
    {
      name: LIST_SESSIONS_TOOL,
      description:
        'Открытые вкладки Cyborg в проекте этой сессии, включая её саму (self: true): номер, подпись вкладки, чем занята, каталог запуска и текущий, состояние и хвост последнего ответа. ' +
        'title - название разговора, task - первый запрос (обычно постановка задачи), last_request - последний запрос, если он другой; оба до 300 знаков. ' +
        'state: starting - запускается или ждёт подтверждения доверия к каталогу; working - работает, в том числе ждёт своих фоновых задач; ' +
        'waiting - ход завершён, ждёт сообщения; asking - стоит на вопросе, разрешении или лимите и ждёт человека (причина в reason); exited - процесс завершился (код в exit_code), вкладка открыта, закрывает её close_session. ' +
        'queued - сколько сообщений send_to_session ждут в очереди Cyborg. У удалённой сессии есть host, а cwd - путь на хосте. ' +
        'parent - номер сессии, открывшей эту инструментом; child: true - твоя дочерняя, её закрываешь ты. ' +
        'ref и summary - номер задачи и что делает, со слов самой сессии (set_task). ' +
        'detail: brief - только номер, состояние и номер задачи (без него - название разговора): хватает, чтобы найти нужную сессию; full (по умолчанию) - всё, включая summary, запросы, каталоги и хвост ответа.',
      inputSchema: {
        type: 'object',
        properties: { detail: { type: 'string', enum: ['brief', 'full'], description: 'brief - коротко, full - подробно (по умолчанию).' } },
        additionalProperties: false,
      },
    },
    {
      name: SEND_TO_SESSION_TOOL,
      description:
        'Отправляет сообщение в другую открытую вкладку проекта - как если бы человек набрал его там и нажал Enter. ' +
        'Работающей сессии (working) Cyborg отдаёт его сразу, а Claude Code передаёт модели после текущего вызова инструмента, внутри того же хода; пока идёт вызов инструмента, сообщение ждёт его конца в очереди Cyborg, иначе Enter мог бы попасть в запрос разрешения. ' +
        'Удалённой работающей сессии - когда она закончит ход. Сессиям в starting и asking не отправляет, иначе текст ушёл бы в её диалог, в exited - некому. ' +
        'Сообщение - обычный текст: слэш-команды и ввод с «!» или «#» не принимаются. ' +
        'Получатель не знает отправителя: если нужен ответ, назови в сообщении свой номер из list_sessions и попроси ответить через send_to_session. ' +
        'Если человек в этот момент набирает текст в той вкладке, сообщение допишется к его вводу.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'integer', description: 'Номер сессии из list_sessions.' },
          message: { type: 'string', minLength: 1, description: 'Текст сообщения, может быть многострочным; не начинается с «/», «!» или «#».' },
        },
        required: ['id', 'message'],
        additionalProperties: false,
      },
    },
    {
      name: SET_TASK_TOOL,
      description:
        'Называет соседним сессиям твою задачу: номер и что ты делаешь; они видят это в list_sessions. ' +
        'Вызови, когда взял задачу и когда сменился её этап; новый вызов заменяет прежний. Человек этот вызов не подтверждает.',
      inputSchema: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: `Номер задачи: ключ Jira, номер issue или MR, имя цели или ветки; до ${TASK_REF_MAX} знаков. Номера нет - не передавай.` },
          summary: { type: 'string', minLength: 1, description: `Что делаешь сейчас, одной строкой до ${TASK_SUMMARY_MAX} знаков: задача и этап.` },
        },
        required: ['summary'],
        additionalProperties: false,
      },
    },
    {
      name: CLOSE_SESSION_TOOL,
      description:
        'Закрывает вкладку Cyborg с сессией проекта - как крестик на вкладке: процесс Claude Code завершается, вкладка убирается, очередь её сообщений пропадает. ' +
        'Диалог остаётся в истории сессий проекта, его можно возобновить. ' +
        'Своя вкладка (номер с self: true в list_sessions) закрывается через секунду после ответа. ' +
        'Свою дочернюю (child: true в list_sessions) и завершённую (exited) закрывает в любом состоянии. ' +
        'Чужую вкладку в состоянии working, asking или starting инструмент не закрывает - её работа или вопрос человеку пропали бы; закрыть её всё же - force: true. ' +
        'Прежде чем закрыть соседку, прочитай её итог в list_sessions.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'integer', description: 'Номер сессии из list_sessions.' },
          force: { type: 'boolean', description: 'Закрыть и работающую, и ждущую человека сессию.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
    },
  ];
}

const args = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

const tooLong = (text: string): boolean => Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES;

const SHELL_REFUSAL = 'текст не может начинаться с «!»: Claude Code выполнил бы его как команду оболочки без запроса разрешения';

/** Общие проверки промпта старта (ADR-0017 п.3, ADR-0019 п.8): ведущие «-» и «!», предел длины; null - годится. */
export function promptProblem(text: string, name: string, limitHint = ''): string | null {
  // Проверяется очищенный текст: ведущий управляющий символ вычищается позже и иначе открыл бы «!» или «-».
  const head = cleanMessage(text);
  if (head.startsWith('-')) return `${name} не может начинаться с «-»: claude примет его за ключ командной строки`;
  if (head.startsWith('!')) return name === 'prompt' ? SHELL_REFUSAL : `${name} не может начинаться с «!»: Claude Code выполнил бы его как команду оболочки`;
  if (tooLong(text)) return `${name} длиннее ${MAX_TEXT_BYTES} байт${limitHint}`;
  return null;
}

export interface OpenSessionArgs extends ModelChoice {
  prompt: string;
  repo: string;
}

/** Аргументы от модели; ошибка - строка, её текст вернётся модели. */
export function validateOpenSession(value: unknown, dirs: string[]): OpenSessionArgs | string {
  const { prompt, repo, model, effort } = args(value);
  if (typeof prompt !== 'string' || !prompt.trim()) return 'prompt - непустая строка';
  const problem = promptProblem(prompt, 'prompt', ': сократи задание или передай его файлом');
  if (problem) return problem;
  if (typeof repo !== 'string' || !dirs.includes(repo)) return `repo - один из каталогов проекта: ${dirs.join(', ')}`;
  const choice = readModelChoice({ model, effort });
  if (typeof choice === 'string') return choice;
  return { prompt: prompt.trim(), repo, ...choice };
}

export function validateSend(value: unknown, peers: SessionInfo[], caller: number): { id: number; message: string } | string {
  const { id, message } = args(value);
  if (typeof message !== 'string' || !cleanMessage(message)) return 'message - непустая строка';
  if (cleanMessage(message).startsWith('!')) return SHELL_REFUSAL;
  // «/permissions», «/config» и «#» правят настройки и память получателя в обход его разрешений.
  if (/^[/#]/.test(cleanMessage(message))) return 'message не может начинаться с «/» или «#»: это команда Claude Code, а не сообщение сессии';
  if (tooLong(message)) return `message длиннее ${MAX_TEXT_BYTES} байт: передай содержимое файлом`;
  if (id === caller) return 'это номер этой же сессии';
  const target = peers.find((p) => p.id === id);
  if (!target) return `сессии ${String(id)} нет среди открытых вкладок проекта: номера - в list_sessions`;
  if (target.state === 'exited') return `сессия ${target.id} завершилась: её вкладку закрывает close_session`;
  if (target.state === 'starting') return `сессия ${target.id} ещё запускается: повтори позже`;
  if (target.state === 'asking') return `сессия ${target.id} ждёт человека (${target.reason ?? 'вопрос'}): текст ушёл бы в её диалог, повтори после его ответа`;
  return { id: target.id, message: cleanMessage(message) };
}

export function validateClose(value: unknown, peers: SessionInfo[], caller: number): { id: number } | string {
  const { id, force } = args(value);
  if (force !== undefined && typeof force !== 'boolean') return 'force - true или false';
  const target = peers.find((p) => p.id === id);
  if (!target) return `сессии ${String(id)} нет среди открытых вкладок проекта: номера - в list_sessions`;
  // Вызывающая сессия в своём ходу всегда working: правило о работающих к ней не относится; свою дочернюю родитель закрывает сам.
  if (force || target.id === caller || target.parent === caller || target.state === 'waiting' || target.state === 'exited') return { id: target.id };
  const busy =
    target.state === 'asking'
      ? `ждёт человека (${target.reason ?? 'вопрос'})`
      : target.state === 'starting'
        ? 'ещё запускается'
        : 'работает';
  return `сессия ${target.id} ${busy}: закрытие оборвёт её, закрыть всё же - force: true`;
}

export interface Limits {
  max_agents_per_host?: number;
  task_timeout_min?: number;
  idle_timeout_min?: number;
}

export interface SpawnArgs extends ModelChoice {
  host: string;
  repo: string;
  branch: string;
  prompt: string;
  limits?: Limits;
  keep: boolean;
}

const LIMIT_RANGES: Record<keyof Limits, [number, number]> = {
  max_agents_per_host: [1, 16],
  task_timeout_min: [1, 1440],
  idle_timeout_min: [1, 1440],
};

/** Аргументы spawn_agent от модели; ошибка - строка, её текст вернётся модели. */
export function validateSpawn(value: unknown, dirs: string[], hosts: string[]): SpawnArgs | string {
  const { host, repo, branch, prompt, limits, keep, model, effort } = args(value);
  if (typeof host !== 'string' || !hosts.includes(host)) return `host - один из хостов проекта: ${hosts.join(', ')}`;
  if (typeof repo !== 'string' || !dirs.includes(repo)) return `repo - один из каталогов проекта: ${dirs.join(', ')}`;
  const bad = branchNameProblem(branch);
  if (bad) return bad;
  if (typeof prompt !== 'string' || !prompt.trim()) return 'prompt - непустая строка';
  const problem = promptProblem(prompt, 'prompt', ': сократи задание или передай его файлом');
  if (problem) return problem;
  if (keep !== undefined && typeof keep !== 'boolean') return 'keep - true или false';
  const choice = readModelChoice({ model, effort });
  if (typeof choice === 'string') return choice;
  const out: SpawnArgs = { host, repo, branch: branch as string, prompt: prompt.trim(), keep: keep === true, ...choice };
  if (limits === undefined) return out;
  if (typeof limits !== 'object' || limits === null || Array.isArray(limits)) return 'limits - объект';
  const parsed: Limits = {};
  for (const [key, val] of Object.entries(limits)) {
    const range = LIMIT_RANGES[key as keyof Limits];
    if (!range) return `limits: неизвестное поле ${key}`;
    if (typeof val !== 'number' || !Number.isInteger(val) || val < range[0] || val > range[1]) return `limits.${key} - целое от ${range[0]} до ${range[1]}`;
    parsed[key as keyof Limits] = val;
  }
  return { ...out, limits: parsed };
}

export const TASK_REF_MAX = 80;
export const TASK_SUMMARY_MAX = 200;

const oneLine = (text: string): string => cleanMessage(text).replace(/\s+/g, ' ').trim();

/** set_task: номер и описание - одной строкой в пределах, иначе list_sessions разросся бы. */
export function validateSetTask(value: unknown): { ref?: string; summary: string } | string {
  const { ref, summary } = args(value);
  if (typeof summary !== 'string' || !oneLine(summary)) return 'summary - непустая строка';
  const text = oneLine(summary);
  if (text.length > TASK_SUMMARY_MAX) return `summary длиннее ${TASK_SUMMARY_MAX} знаков: оставь задачу и этап`;
  if (ref === undefined) return { summary: text };
  if (typeof ref !== 'string' || !oneLine(ref)) return 'ref - непустая строка';
  const id = oneLine(ref);
  if (id.length > TASK_REF_MAX) return `ref длиннее ${TASK_REF_MAX} знаков: только номер задачи`;
  return { ref: id, summary: text };
}

export type ListDetail = 'brief' | 'full';

export function validateList(value: unknown): ListDetail | string {
  const { detail } = args(value);
  if (detail === undefined) return 'full';
  return detail === 'brief' || detail === 'full' ? detail : 'detail - brief или full';
}

export type ReportStatus = 'ok' | 'failed' | 'blocked';

export interface ReportArgs {
  status: ReportStatus;
  summary: string;
  branch?: string;
  pr?: string;
}

/** Аргументы report_done: итог чистится как сообщение, ветка - имя ref, PR - https-ссылка. */
export function validateReport(value: unknown): ReportArgs | string {
  const { status, summary, branch, pr } = args(value);
  if (status !== 'ok' && status !== 'failed' && status !== 'blocked') return 'status - ok, failed или blocked';
  if (typeof summary !== 'string' || !cleanMessage(summary)) return 'summary - непустая строка';
  if (tooLong(summary)) return `summary длиннее ${MAX_TEXT_BYTES} байт`;
  const out: ReportArgs = { status, summary: cleanMessage(summary) };
  if (branch !== undefined) {
    const bad = branchNameProblem(branch);
    if (bad) return bad;
    out.branch = branch as string;
  }
  if (pr !== undefined) {
    if (typeof pr !== 'string' || pr.length > 2000 || !/^https:\/\/[^\s\x00-\x1f]+$/.test(pr)) return 'pr - ссылка https до 2000 знаков';
    out.pr = pr;
  }
  return out;
}

/** close_agent: цель - удалённая вкладка проекта вызывающей, в любом состоянии. */
export function validateCloseAgent(value: unknown, peers: SessionInfo[]): { id: number; keep: boolean } | string {
  const { id, keep } = args(value);
  if (keep !== undefined && typeof keep !== 'boolean') return 'keep - true или false';
  const target = peers.find((p) => p.id === id);
  if (!target) return `сессии ${String(id)} нет среди вкладок проекта: номера - в list_sessions`;
  if (!target.host) return `сессия ${target.id} локальная: закрывается close_session`;
  return { id: target.id, keep: keep === true };
}

const tail = (text: string): string => (text.length > ANSWER_TAIL ? `…${text.slice(-ANSWER_TAIL)}` : text);

export function describePeers(peers: SessionInfo[], caller: number, detail: ListDetail = 'full'): string {
  if (detail === 'brief') {
    return JSON.stringify(
      peers.map((p) => ({
        id: p.id,
        ...(p.id === caller ? { self: true } : {}),
        ...(p.host ? { host: p.host } : {}),
        ...(p.parent === caller ? { child: true } : {}),
        state: p.state,
        ...(p.ref ? { ref: p.ref } : p.title ? { title: p.title } : {}),
      })),
    );
  }
  return JSON.stringify(
    peers.map((p) => ({
      id: p.id,
      tab: `CC${p.id}`,
      ...(p.id === caller ? { self: true } : {}),
      ...(p.host ? { host: p.host, ...(p.link ? { link: p.link } : {}) } : {}),
      ...(p.parent !== undefined ? { parent: p.parent, ...(p.parent === caller ? { child: true } : {}) } : {}),
      ...(p.ref ? { ref: p.ref } : {}),
      ...(p.summary ? { summary: p.summary } : {}),
      ...(p.title ? { title: p.title } : {}),
      ...(p.task ? { task: p.task } : {}),
      ...(p.lastPrompt && p.lastPrompt !== p.task ? { last_request: p.lastPrompt } : {}),
      repo: p.dirs[0],
      cwd: p.cwd,
      state: p.state,
      ...(p.exitCode !== undefined ? { exit_code: p.exitCode } : {}),
      ...(p.reason ? { reason: p.reason } : {}),
      ...(p.queued ? { queued: p.queued } : {}),
      ...(p.lastAnswer ? { last_answer: tail(p.lastAnswer) } : {}),
    })),
    null,
    2,
  );
}

export type HandoffStart = { mr: Mr } | { task: Task } | { jira: JiraIssue };

export interface HandoffRequest {
  hid: string;
  /** Нет у сессии Cyborg: вкладка открывается без открывшей, проект назван в project. */
  from?: number;
  project?: string;
  repo: string;
  /** Есть у spawn_agent: интерфейс открывает удалённую вкладку. */
  host?: string;
  /** MR или задача, с которой начата вкладка: интерфейс показывает её в заголовке. */
  start?: HandoffStart;
}

export interface RemoteHandoff {
  host: string;
  branch: string;
  limits?: Limits;
  keep: boolean;
}

interface Pending extends HandoffRequest {
  prompt: string;
  choice: ModelChoice;
  remote?: RemoteHandoff;
  resolve: (id: number) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/** Задача, переданная сессией в новую вкладку: интерфейс открывает вкладку, а промпт главный процесс берёт по одноразовому ключу. */
export class Handoffs {
  private readonly pending = new Map<string, Pending>();

  constructor(
    /** false - окна нет, передавать некому. */
    private readonly send: (request: HandoffRequest) => boolean,
    private readonly timeoutMs = HANDOFF_TIMEOUT_MS,
  ) {}

  /** Номер новой сессии, когда интерфейс её создал. */
  request(opener: number | { project: string }, repo: string, prompt: string, remote?: RemoteHandoff, choice: ModelChoice = {}, start?: HandoffStart): Promise<number> {
    const hid = randomUUID();
    const who = typeof opener === 'number' ? { from: opener } : { project: opener.project };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(hid, `интерфейс Cyborg не открыл вкладку за ${this.timeoutMs / 1000} с`), this.timeoutMs);
      this.pending.set(hid, { hid, ...who, repo, prompt, choice, remote, start, resolve, reject, timer });
      if (!this.send({ hid, ...who, repo, ...(remote ? { host: remote.host } : {}), ...(start ? { start } : {}) })) this.fail(hid, 'окно Cyborg закрыто');
    });
  }

  /** Передача для session:create: ключ одноразовый, каталог - тот, что выбрала модель. */
  take(hid: unknown, cwd: unknown): Pick<Pending, 'prompt' | 'choice' | 'remote' | 'start' | 'from' | 'resolve' | 'reject'> | null {
    const entry = typeof hid === 'string' ? this.pending.get(hid) : undefined;
    if (!entry || entry.repo !== cwd) return null;
    this.pending.delete(entry.hid);
    clearTimeout(entry.timer);
    return entry;
  }

  fail(hid: unknown, reason: unknown): void {
    const entry = typeof hid === 'string' ? this.pending.get(hid) : undefined;
    if (!entry) return;
    this.pending.delete(entry.hid);
    clearTimeout(entry.timer);
    entry.reject(new Error(typeof reason === 'string' && reason ? reason.slice(0, 500) : 'вкладка не открыта'));
  }
}

export interface SessionsPort {
  dirsOf(id: number): string[] | null;
  peers(id: number): SessionInfo[] | null;
  say(id: number, text: string): Promise<SayResult>;
  /** Вид вызывающей: у удалённой другой набор инструментов. */
  kindOf?(id: number): SessionKind | null;
  /** Хосты проекта вызывающей сессии. */
  hostsOf?(caller: number): string[];
  /** Номер открывшей сессии; null - открыл человек. */
  parentOf?(id: number): number | null;
  /** Итог локальной дочерней; текст ответа модели. */
  reportLocal?(id: number, report: ReportArgs): string;
  /** Вкладку закрывает сессия инструментом, а не человек. */
  noteClosing?(id: number, caller: number): void;
  /** Задача, объявленная сессией (set_task). */
  setTask?(id: number, task: { ref?: string; summary: string }): void;
}

/** Кнопки: главный процесс проверяет и пишет, отказ - исключение с причиной. */
export interface ButtonsToolsPort {
  list(caller: number): string;
  add(caller: number, args: unknown): string;
  update(caller: number, args: unknown): string;
  disable(caller: number, args: unknown): string;
}

/** Паспорт проекта: проба ли эта вкладка и приём итога пробы; вкладка ли настройки, её список пунктов и закрытие пункта. */
export interface PassportToolsPort {
  isProbe(id: number): boolean;
  report(caller: number, args: unknown): string;
  isFix(id: number): boolean;
  items(caller: number): Promise<string>;
  close(caller: number, args: unknown): Promise<string>;
}

/** Удалённая часть: проверка хоста и лимитов, итог, завершение. Тексты результатов формирует она. */
export interface RemoteToolsPort {
  prepare(host: string, repo: string, limits?: Limits): Promise<void>;
  report(id: number, report: ReportArgs): Promise<string>;
  close(id: number, keep: boolean, caller?: number): Promise<string>;
}

export function createSessionTools(
  sessions: SessionsPort,
  handoffs: Pick<Handoffs, 'request'>,
  /** Закрывает вкладку сессии, а без окна - завершает её процесс. */
  close: (id: number) => void,
  closeSelfDelayMs = CLOSE_SELF_DELAY_MS,
  remote?: RemoteToolsPort,
  buttons?: ButtonsToolsPort,
  passport?: PassportToolsPort,
): McpBackend {
  const contextOf = (caller: number): ToolContext => ({
    kind: sessions.kindOf?.(caller) ?? 'local',
    hosts: remote ? (sessions.hostsOf?.(caller) ?? []) : [],
    child: !!sessions.reportLocal && (sessions.parentOf?.(caller) ?? null) !== null,
    buttons: !!buttons,
    passport: !!passport?.isProbe(caller),
    passportFix: !!passport?.isFix(caller),
  });
  return {
    tools: (caller) => {
      const dirs = sessions.dirsOf(caller);
      return dirs ? sessionTools(dirs, contextOf(caller)) : [];
    },
    call: async (caller, name, value) => {
      const dirs = sessions.dirsOf(caller);
      const peers = sessions.peers(caller);
      if (!dirs || !peers) throw new Error('сессия завершена');
      // tools/call не обязан следовать tools/list: набор инструментов контекста - и есть право вызова.
      if (!sessionTools(dirs, contextOf(caller)).some((t) => t.name === name)) throw new Error(`инструмент ${name} недоступен этой сессии`);
      if (name === REPORT_PASSPORT_TOOL && passport) return passport.report(caller, value);
      if (name === LIST_PASSPORT_ITEMS_TOOL && passport) return passport.items(caller);
      if (name === CLOSE_PASSPORT_ITEM_TOOL && passport) return passport.close(caller, value);
      if (buttons && BUTTON_TOOLS.includes(name)) {
        if (name === LIST_BUTTONS_TOOL) return buttons.list(caller);
        return name === ADD_BUTTON_TOOL ? buttons.add(caller, value) : name === UPDATE_BUTTON_TOOL ? buttons.update(caller, value) : buttons.disable(caller, value);
      }
      if (name === LIST_SESSIONS_TOOL) {
        const detail = validateList(value);
        if (detail !== 'brief' && detail !== 'full') throw new Error(detail);
        return describePeers(peers, caller, detail);
      }
      if (name === SET_TASK_TOOL) {
        const valid = validateSetTask(value);
        if (typeof valid === 'string') throw new Error(valid);
        if (!sessions.setTask) throw new Error(`инструмент ${name} недоступен этой сессии`);
        sessions.setTask(caller, valid);
        return valid.ref ? `Задача ${valid.ref} названа соседним сессиям.` : 'Задача названа соседним сессиям.';
      }
      if (name === SEND_TO_SESSION_TOOL) {
        const valid = validateSend(value, peers, caller);
        if (typeof valid === 'string') throw new Error(valid);
        const result = await sessions.say(valid.id, valid.message);
        if (result === 'sent-working') return `Сообщение отправлено сессии ${valid.id}: она работает, Claude Code передаст его после текущего вызова инструмента.`;
        if (result === 'sent') return `Сообщение отправлено сессии ${valid.id}.`;
        return peers.find((p) => p.id === valid.id)?.host
          ? `Сессия ${valid.id} работает: сообщение в очереди Cyborg и уйдёт, когда она закончит ход.`
          : `Сообщение сессии ${valid.id} в очереди Cyborg: уйдёт, как только она примет ввод.`;
      }
      if (name === CLOSE_SESSION_TOOL) {
        const valid = validateClose(value, peers, caller);
        if (typeof valid === 'string') throw new Error(valid);
        if (valid.id !== caller) {
          const target = peers.find((p) => p.id === valid.id);
          if (target?.host && remote) return remote.close(valid.id, false, caller);
          sessions.noteClosing?.(valid.id, caller);
          close(valid.id);
          return `Вкладка сессии ${valid.id} закрыта.`;
        }
        sessions.noteClosing?.(caller, caller);
        setTimeout(() => close(caller), closeSelfDelayMs);
        return 'Эта вкладка закроется через секунду.';
      }
      if (name === REPORT_DONE_TOOL) {
        const valid = validateReport(value);
        if (typeof valid === 'string') throw new Error(valid);
        if (sessions.kindOf?.(caller) === 'remote') {
          if (!remote) throw new Error(`инструмент ${name} недоступен этой сессии`);
          return remote.report(caller, valid);
        }
        if (!sessions.reportLocal) throw new Error(`инструмент ${name} недоступен этой сессии`);
        return sessions.reportLocal(caller, valid);
      }
      if (name === CLOSE_AGENT_TOOL && remote) {
        const valid = validateCloseAgent(value, peers);
        if (typeof valid === 'string') throw new Error(valid);
        return remote.close(valid.id, valid.keep, caller);
      }
      if (name === SPAWN_AGENT_TOOL && remote) {
        const valid = validateSpawn(value, dirs, sessions.hostsOf?.(caller) ?? []);
        if (typeof valid === 'string') throw new Error(valid);
        await remote.prepare(valid.host, valid.repo, valid.limits);
        const id = await handoffs.request(caller, valid.repo, valid.prompt, { host: valid.host, branch: valid.branch, limits: valid.limits, keep: valid.keep }, { model: valid.model, effort: valid.effort });
        return `Открыта вкладка удалённой сессии ${id} на ${valid.host}: клоны готовятся, итог придёт сообщением после report_done.`;
      }
      if (name !== OPEN_SESSION_TOOL) throw new Error(`неизвестный инструмент ${name}`);
      const valid = validateOpenSession(value, dirs);
      if (typeof valid === 'string') throw new Error(valid);
      const id = await handoffs.request(caller, valid.repo, valid.prompt, undefined, { model: valid.model, effort: valid.effort });
      return `Открыта вкладка сессии ${id} в ${valid.repo}.`;
    },
  };
}
