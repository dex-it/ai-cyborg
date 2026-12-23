---
status: review
date: 2026-12-20
origin: derived
---

# 09. Изоляция параллельных сессий

**Плагины:** `session-isolation` (текст инструкции, контракт `cyborg.session-prompt`), `sessions` (сборка фрагментов и передача агенту), `agent-claude-code` (порядок аргументов `claude`, события смены каталога), `files` (дерево идёт за каталогом сессии)

## Итоговые требования

| ID | Требование | Владелец | Код Cyborg | Корпус | Плагин сейчас | Как проверить |
|---|---|---|---|---|---|---|
| HA-0901 | В каждую сессию при запуске (новую, из задачи или MR, продолженную) добавляется системная инструкция изоляции дословно: параллельные сессии, `EnterWorktree` до первой правки, смены ветки или коммита; основной каталог только чтение; файлы вне репозиториев worktree не требуют; для репозитория из `--add-dir` - `git worktree add <репозиторий>/.claude/worktrees/<то же имя> -b <та же ветка>`; текст не зависит от проекта, задачи и MR | `session-isolation` | `src/main/claude-args.ts:5-6`, `:37`, `src/main/sessions.ts:266` | FR-9001 совпадает | есть: `plugins/sessions/session-isolation/index.ts:6-11` (текст и `provide`), `plugins/sessions/sessions/launcher.ts:284`, тест на дословность `plugins/sessions/session-isolation/test/plugin.test.ts` (эталон `plugins/sessions/session-isolation/test/fixtures/isolation-prompt.txt`) и `plugins/sessions/sessions/test/prompt.test.ts:26` | запустить новую и продолженную сессию: в аргументах `--append-system-prompt` есть текст |
| HA-0902 | Инструкция передаётся добавкой к системному промпту (`--append-system-prompt`), а не заменой; нет ни одного фрагмента - флага нет; несколько фрагментов идут одним значением через пустую строку | `agent-claude-code`, `sessions` | `src/main/claude-args.ts:112-121` | FR-9001 совпадает | есть: `plugins/agents/agent-claude-code/args.ts:46`, `:54`, тест `plugins/agents/agent-claude-code/test/args.test.ts:36`; пустой вклад отбрасывается, сломанный поставщик пропускается (`plugins/sessions/sessions/prompt.ts:10-21`, тесты `prompt.test.ts:49`, `:58`) | отключить плагин изоляции: сессия запускается без этого фрагмента |
| HA-0903 | Порядок позиционных аргументов `claude` после `--settings`: `--resume <id>` (при продолжении), `--append-system-prompt`, начальный промпт, `--add-dir <каталоги...>`; промпт стоит до вариадического `--add-dir`, в том числе промпт на «/» | `agent-claude-code` | `src/main/claude-args.ts:108-121` | FR-9002 совпадает | есть: `plugins/agents/agent-claude-code/args.ts:43-60`, тесты `plugins/agents/agent-claude-code/test/args.test.ts:20`, `:24`, `:32`; сверх Cyborg плагин ставит перед ними `--model`, `--effort`, `--plugin-dir=` и после промпта-фрагментов `--mcp-config=` (через «=», `args.ts:49-56`) | запустить с задачей и двумя репозиториями: промпт до `--add-dir` |
| HA-0904 | Инструкция изоляции идёт в системном промпте первой, затем поводы делегирования и координации, а кнопки следующих шагов от модели - последними (SUGGEST_PROMPT) | `sessions`, `session-isolation`, `next-actions` | `src/main/claude-args.ts:37`, `:60-64` | FR-9001 расходится: корпус не задаёт порядок фрагментов | иначе: порядок по id плагина-поставщика, поэтому первыми идут кнопки (`next-actions`), потом изоляция, затем `PARALLEL_PROMPT`, `COORDINATION_PROMPT`, у дочерней `CHILD_PROMPT` (`plugins/sessions/sessions/prompt.ts:10-11`, `plugins/sessions/sessions/launcher.ts:284`, `plugins/sessions/sessions/delegate.ts:309`); принято в `parity/allowlist.json` (FR-9001) ссылкой на решение владельца D-00 п. 3 и cyborg-harness#259 (поле `order` в ядре); тест `prompt.test.ts:35` | собрать промпт с двумя поставщиками: порядок кнопки, изоляция |
| HA-0905 | Cyborg не создаёт worktree и ветки, не принуждает и не блокирует сессию, не ушедшую в worktree: он только передаёт инструкцию; решает модель | `sessions` | `src/main/claude-args.ts:4` (комментарий: EnterWorktree, а не git worktree add); в `src/` нет вызова `git worktree add` | FR-9003 совпадает | есть: `plugins/sessions/sessions/test/prompt.test.ts:26-33` (в аргументах нет `worktree`); `plugins/sessions/session-isolation/README.md` («Сам worktree создаёт агент») | запустить сессию: каталогов `.claude/worktrees` Cyborg не создаёт |
| HA-0906 | Дерево файлов сессии идёт за каталогом, где она работает сейчас: смена `cwd` по хуку (`EnterWorktree`) переводит корень дерева в worktree | `agent-claude-code`, `sessions`, `files` | `src/main/sessions.ts:738-740` | FR-9003 совпадает | частично: событие `cwd` есть (`plugins/agents/agent-claude-code/hooks.ts:84`, `plugins/sessions/sessions/view-bridge.ts:194-195`, `plugins/code/files/scopes.ts:130-136`); показ дерева привязан к последней сессии с событием, а не к выбранной вкладке (см. 04, HA-0404) | в сессии вызвать `EnterWorktree`: корень дерева сессии стал worktree |

## Расхождения кода и корпуса
- Корпус FR-9001 описывает только текст и факт добавки; порядок фрагментов (изоляция первой, кнопки последними) заложен в коде Cyborg (`claude-args.ts:60-64`), корпус его не называет. Плагин порядок меняет (HA-0904).
- В `parity/allowlist.json` для FR-9001 названа перестановка только «изоляция второй, а не первой». Фактически в плагине поводы делегирования и координации идут после изоляции, а кнопки - перед всем (в Cyborg кнопки последние). Это шире записанного.
- В корпусе FR-9002 перечислены четыре аргумента; в плагине их больше (`--model`, `--effort`, `--plugin-dir=`, `--mcp-config=`), в Cyborg `--plugin-dir` и модель ставит `sessions.ts:266` перед `claudeArgs`.

## Чего не хватает в плагине
- HA-0904: явный порядок фрагментов (`order` в `cyborg.session-prompt`, `plugins/planned-contracts.json:9`); до этого порядок по id.
- HA-0906: следование дерева за выбранной вкладкой (см. 04).

## Решить владельцу
- **Порядок фрагментов промпта (HA-0904).** Предмет: из чего собирается системный промпт сессии. Проблема: в записи allowlist названа лишь перестановка изоляции и кнопок, а фактически кнопки идут первыми, а поводы делегирования после изоляции; модель читает кнопки раньше правила изоляции. Решение: (а) расширить запись allowlist, описав фактический порядок, и ждать `order` в ядре; за - честная запись, ничего не меняем; против - порядок остаётся не тем, что у Cyborg; (б) до появления `order` привести порядок id (например, переименованием), что отвергнуто решением D-00 п. 3. Рекомендация: (а).
