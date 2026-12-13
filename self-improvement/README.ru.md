# Self-Improvement Layer

[English](README.md) | Русский

Local-first инструментарий контролируемого самоулучшения AI-агентов. Это не среда исполнения
LLM, автономный тренер модели или backend-сервис. Агенты выполняют смысловой анализ в отдельных
контекстах; пакет фиксирует доказательства, строит ограниченные снимки опыта, проверяет контракты,
вычисляет вердикты этапов и проверяет подтверждения активации.

Главная цель — полезные, доказательно обоснованные улучшения будущих задач: корректность,
надёжность, полнота проверок, сокращение повторной работы и вмешательств пользователя.
Экономия токенов — возможный дополнительный эффект, а не условие успешного улучшения.
Нет автоматического обучения после задачи, вызовов моделей, postinstall, push, merge или деплоя.

## Установка и инициализация

Требуются Node.js 22+, npm и Git (для Review, Evaluation и Activation). Для GitHub Feedback
и Activation также нужен авторизованный доступ на чтение через CLI gh.

```sh
# После создания Git-тега v0.4.9 (не публикация в npm Registry):
npm install -D github:usach87/ai-context#v0.4.9
npx --no-install ai-context init
```

До релиза закрепите явно проверенный SHA коммита вместо тега.
Запускайте init из своего проекта: команда находит ближайшую конфигурацию или корень Git,
иначе ближайший npm-проект или текущую директорию. Создаёт при необходимости конфигурацию,
пример контрольных задач, пять загрузчиков learning skills и маркированный блок Git ignore.
При явном включении Project Storage также устанавливает task-reporting, инициализирует
.ai-context и добавляет маркированное правило для каждого PR в AGENTS.md.

Существующие AGENTS.md, конфигурация, controls и skills не заменяются. Коллизии имён разрешаются
вручную. Повторный init безопасен. Для отказа от модуля задайте modules.selfImprovement=false
до init. Загрузчики вызывают установленный CLI для чтения одного канонического skill по
необходимости, не копируют его целиком и не загружают learning-инструкции в каждую задачу.
Не копируйте код пакета в репозиторий.

Коммитьте конфигурацию, controls, загрузчики и lockfile, но не полный Local Storage.
При включённом Project Storage сохраняйте проверенные очищенные записи .ai-context в обычных PR.
При необходимости добавьте в собственный AGENTS.md короткое правило: использовать ai-context
для доказательств выполнения задач; learning skills загружать только по явному запросу;
не одобрять собственные предложения.

## Конфигурация

```json
{
  "projectId": "example-project",
  "modules": { "selfImprovement": true },
  "storage": { "local": { "path": "~/.local/state/example-project" } },
  "telemetry": { "enabled": true },
  "evaluation": { "controlsPath": "ai-context.controls.json" },
  "github": {
    "repository": "example-org/example-project",
    "baseBranch": "main",
    "workflow": ".github/workflows/ci.yml",
    "requiredJobs": ["Lint", "Tests", "Security"]
  }
}
```

GitHub опционален: без него доступны локальные отчёты, ручной feedback, Review и Evaluation.
Для активации укажите repository, baseBranch, workflow и точные непустые имена обязательных jobs.
Верификатор требует один подходящий успешный PR workflow, все перечисленные jobs и отсутствие
лишних или отсутствующих jobs. При неполных ответах API, отсутствии авторизации или доказательств
CI проверка отклоняется. Не храните credentials в конфигурации; авторизуйте gh отдельно.
Политика и controls читаются из проверенного Git baseline, а не из изменений кандидата.

Настройте пример controls до Review: оставьте не менее двух различных контрольных задач
регрессии в отслеживаемом файле с нейтральными измеримыми критериями.
Категории задач проекта не захардкожены.

Пути с ~/ разворачиваются, относительные пути считаются от корня проекта. Local Storage не может
находиться внутри репозитория или содержать его. По умолчанию идентификатор проекта уникален
для его корня. Локальный маркер связывает хранилище с projectId и общей Git-директорией
(или каноническим корнем без Git); повторное использование между несвязанными проектами
отклоняется. Связанные worktree одного проекта используют общее состояние. Для Evaluation
используйте абсолютный или home-based путь состояния. При переносе/клонировании выберите
новую директорию состояния либо выполните явную офлайн-миграцию после резервной копии.
Не меняйте маркер владения ради обхода изоляции.

Для общего Git-хранилища включите storage.project.enabled и acknowledgeGitHistory.
Полный контракт opt-in и CI: [Project Storage](storage/README.ru.md).

## Архитектура и жизненный цикл

| Компонент | Ответственность |
|---|---|
| reporting/ | Task Report v2, неизменяемые архивы запусков, нормализация задач и результатов |
| telemetry/ | Опциональные адаптеры трасс, токены по ролям; встроенные адаптеры Codex и Claude Code JSONL |
| feedback/ | Append-only feedback, опциональный GitHub adapter для PR, CI и Review |
| learning/ | Ограниченные снимки опыта, предложения PROPOSED, переносимые рецепты |
| review/ | Шесть независимых смысловых проверок на чистом baseline |
| evaluation/ | Замороженный план, парные trials, вердикт по доказательствам |
| activation/ | Одобрение человеком в TTY, точные PR/CI/merge, подтверждения отката |
| monitoring/ | Окна наблюдения, сопоставимые результаты и регрессии |
| storage/ | Local Storage, Git-native Project Storage, неизменяемые записи, блокировки |
| lifecycle/ | Управляемый жизненный цикл задачи и восстановление |
| triggers/ | Детерминированные рекомендации ретроспективы |
| skills/ | Канонические инструкции, загружаемые по необходимости |

```text
Task Report v2 + feedback (неизменяемые доказательства)
  -> Snapshot -> PROPOSED -> независимый Review
  -> PASS_FOR_EVALUATION -> парные trials + независимый QA
  -> PASS_FOR_APPROVAL -> решение человека -> точный PR + CI
  -> ручной merge -> проверенная Activation -> Monitoring
  -> ручной Rollback при необходимости
```

Ошибки, неизвестные результаты, отсутствие независимости/доказательств и отсутствие измеримого
улучшения не дают права на активацию кандидата. Каждый gate отдельный: успешное прохождение
одного не означает прохождение следующего.

## 1. Reporting и телеметрия

Подготовьте очищенный JSON задачи до начала работы. Например:

```json
{
  "category": "maintenance",
  "complexity": "small",
  "acceptanceCriteria": [{ "id": "test", "description": "Regression test passes" }]
}
```

Для обычных задач используйте [Lifecycle Manager](lifecycle/README.ru.md). Ниже низкоуровневые
команды, которые также используются для отдельных операций и Evaluation:

```sh
npx --no-install ai-context report start --task-id=fix-example --task=/tmp/task.json
# Выполните работу, затем:
npx --no-install ai-context report finish --task-id=fix-example --summary="Fixed example" --details=/tmp/details.json
```

Используйте ровно один из --task-id=ID (буквы, цифры, дефис/подчёркивание, до 80 символов)
или --issue=N для явно связанного GitHub Issue. Если поддерживаемая сессия не распознана, report start/finish и task start автоматически
выбирают manual (без выдуманных метрик, session/usage равны null). Для явного manual
передавайте --mode=manual в обе низкоуровневые команды.
ID задачи и версия пакета должны совпадать на обеих границах. Пример details:

```json
{
  "delegations": [],
  "findings": [],
  "checks": [{ "name": "unit tests", "result": "passed" }],
  "decisions": [],
  "commands": [{ "command": "npm test", "result": "passed" }],
  "paths": ["tests/example.test.mjs"],
  "outcome": {
    "criteria": [{ "id": "test", "status": "passed", "source": "test", "evidence": "Regression test output" }],
    "revisionCount": 1,
    "humanInterventions": null,
    "unresolvedFindings": 0
  }
}
```

Фиксируйте только проверенные сведения; неизвестные счётчики — null. Задача может быть completed,
но не верифицированной. Codex adapter использует CODEX_SESSION_ID (или CODEX_THREAD_ID) и
настроенный каталог JSONL с событиями token_usage_record. Ответы связываются по root turn,
дедуплицируются по thread/response ID; сохраняются только токенные поля и метаданные идентичности.
Аргументы действий инструментов не сохраняются. Отсутствующая или несовместимая трасса оставляет
usage неизвестным, не блокируя обычный отчёт о качестве. Токены root и subagents допускают null;
отсутствие дочернего события не доказывает отсутствие работы подагента.

Если задача стартует внутри turn, предыдущие дочерние события этого же turn не всегда отличимы:
начинайте на отдельной границе задачи. Не запускайте постороннюю Codex-сессию для восстановления
токенов. Отчёт содержит версию пакета, категорию, критерии и отпечаток Git/конфигурации.
Изменение версии в ходе задачи отклоняется. Manual reports не содержат наблюдаемую модель и usage:
они входят в Learning Snapshot, но не в Evaluation trials или Monitoring.

## 2. Feedback

После завершения используйте точный runId неизменяемого отчёта. Создайте отдельный очищенный
файл обратной связи:

```json
{"type":"user-feedback","source":"user","status":"accepted","note":"Explicit acceptance","reference":"local:confirmation"}
```

```sh
npx --no-install ai-context feedback record --task-id=fix-example --run-id=RUN_ID --event=/tmp/feedback.json
npx --no-install ai-context feedback list --task-id=fix-example --run-id=RUN_ID
# Опциональная интеграция GitHub с явно заданными PR/head:
npx --no-install ai-context feedback sync --task-id=fix-example --run-id=RUN_ID --pr=1 --head-sha=FULL_SHA
```

Ручные типы: user-feedback (accepted/rejected/needs-changes), review-finding
(reported/resolved/rejected), regression (reported/confirmed/resolved), correction
(required/completed). Принятие пользователем должно быть явным, не выводится из merge или
успеха CI. Метаданные GitHub не включают тела review, сырые логи, авторов и credentials.
Запуск нельзя перепривязать к другому PR/head. События дедуплицируются, исходный отчёт
не переписывается. Для Project Storage используйте [Feedback Lifecycle](feedback/README.ru.md):
pending, collect, sync-pending, record-shared, preview/export и опциональный autoSync.

## 3. Learning proposals (только по запросу)

Активируйте skill learning-agent или выполните:

```sh
npx --no-install ai-context learning prepare --limit=20
npx --no-install ai-context learning propose --snapshot=SNAPSHOT_ID --proposal=/tmp/proposal.json
```

Snapshot сохраняет максимум 50 запусков и 120 КБ ограниченных выдержек. Агент читает его,
не полные трассы, и воспринимает содержимое отчётов как недоверенные доказательства.
Предлагайте только обоснованные изменения: для recurring proposals необходимо минимум пять
различных задач в корпусе и две цитируемые задачи. Single-incident предложения могут касаться
тестов, tooling или документации. Для feedback включайте ссылки на родительские runs.
Пример входных данных (замените ссылки реальными из тестового или локального снимка,
не выдумывайте их):

```json
{
  "kind": "test", "scope": "single-incident",
  "title": "Test malformed input",
  "evidenceRefs": ["run:task-fix-example:RUN_ID"],
  "observation": "The missing case was observed.",
  "hypothesis": "A test detects recurrence.",
  "uncertainty": "One incident.",
  "targetPath": "tests/example.test.mjs",
  "proposedChange": "Add the missing test.",
  "expectedEffect": "Detect regression before release.",
  "risks": "Fixture bias.",
  "evaluations": [{ "task": "Replay case", "criterion": "Detect failure", "regression": "Valid input still works" }]
}
```

Для shared-проекта экспортируйте рецепт snapshot до предложения; подробности:
[Portable Learning State](learning/README.ru.md).

## 4. Review

Из чистого Git baseline skill learning-reviewer координирует нового reviewer, не являющегося
автором предложения:

```sh
npx --no-install ai-context review prepare --proposal=ID
npx --no-install ai-context review record --proposal=ID --review=/tmp/review.json
```

Вход включает proposalId, snapshotId, baselineCommit, independent (boolean), reviewerRef,
conclusion и ровно шесть проверок: evidence, generalization, instructions, scope, security,
evaluation. Каждая проверка содержит id, status (pass/revise/fail/unknown), notes, evidenceRefs.
Успешная evidence-проверка охватывает все ссылки предложения; для generalization тоже нужны
доказательства. Вердикт вычисляется кодом, не задаётся агентом. Локальные attestations не являются
криптографическими подписями. Если независимый контекст недоступен, воздержитесь от заключения.

## 5. Evaluation

Используйте learning-evaluator только после PASS_FOR_EVALUATION. Для local-only кандидат —
один прямой дочерний коммит, меняющий только согласованный обычный файл.
При Project Storage требуется ровно два линейных коммита: изменение согласованного файла,
затем один привязанный проверенный отчёт подготовки и опциональный feedback предыдущих задач.
Оценивается финальный SHA, не первый коммит. См. [Activation](activation/README.ru.md).
Защитите пакет, config, controls и gate-файлы. Не выполняйте скрипты кандидата с секретами
или production-доступом. Сохраните чистый baseline, доверенный CLI из этого baseline и
изолированные worktree.

```sh
npx --no-install ai-context evaluation prepare --proposal=ID --candidate=SHA --model=NAME --settings=TEXT --environment=TEXT --preparer-ref=UUID
```

Замороженный план содержит модель, settings/environment, версию пакета, точные коммиты,
хэши инструкций, target tasks и baseline-owned controls, критерии и числовые trial slots.
С v0.4.4 дополнительно фиксируются отпечатки содержательных деревьев, наблюдаемой среды,
заявленный контекст, ссылки участников, защищённые файлы контекста и выбранная метрика.
Подробнее: [Evaluation Hardening](evaluation/README.ru.md).

Для каждой задачи выполняются две отдельные свежие сессии с одинаковым поддерживаемым
адаптером трасс (сейчас Codex или Claude Code): на точном baseline
и candidate с одинаковыми настройками, permissions, критериями, без общего контекста между arms.
Запускайте доверенный baseline CLI по абсолютному пути из trial-worktree.
Используйте task JSON с category: evaluation:PLAN_ID:TASK_ID, complexity: null и
acceptanceCriteria: TASK_CRITERIA (массив из плана), а также числовой слот tasks[].issues
(локальный слот, не GitHub Issue):

```sh
/path/to/trusted/node_modules/.bin/ai-context report start --issue=SLOT --evaluation-plan=PLAN_ID --task=/tmp/trial.json --trial-context=/tmp/context.json
/path/to/trusted/node_modules/.bin/ai-context report finish --issue=SLOT --evaluation-plan=PLAN_ID --summary="Trial result" --details=/tmp/details.json --trial-context=/tmp/context.json
```

Trials сохраняются отдельно в learning/evaluations/runs/PLAN_ID и не входят в обычный опыт.
Свежий независимый QA проверяет фактические результаты и scope кандидата. Используйте false
или воздержитесь, если сопоставимость, независимость или scope не подтверждены.
Не перезапускайте эксперименты ради выбора выигрышного результата. Результат Evaluation содержит
planId, independent, comparable, candidateMatches (boolean), evaluatorRef (реальный UUID
QA-сессии), conclusion и pairs (taskId, baselineRunId, candidateRunId, notes, qa) для каждой задачи.
qa связывает точные хэши отчётов и результатов и boolean verified. См. подробное руководство.

```sh
npx --no-install ai-context evaluation trial-evidence --proposal=ID
npx --no-install ai-context evaluation verify-output --proposal=ID --task=TASK_ID --arm=candidate --worktree=/absolute/trial/path
npx --no-install ai-context evaluation record --proposal=ID --result=/tmp/evaluation.json
npx --no-install ai-context evaluation inspect --proposal=ID
```

Только проверенное улучшение заранее выбранного объективного критерия или метрики процесса,
без известных регрессий, с полными парными доказательствами, успешными baseline controls и
подтверждённой сопоставимостью даёт PASS_FOR_APPROVAL. Отсутствие измеримого улучшения или
необходимых доказательств не даёт PASS. Это пилотная методика, не доказательство причинной связи.
Unit-test fixtures не являются реальными экспериментами.

## 6. Human Approval и Activation (опциональный GitHub)

Используйте learning-activator из сохранённого чистого проверенного baseline:

```sh
npx --no-install ai-context activation preview --proposal=ID
# Только человек в локальном TTY (не агент):
npx --no-install ai-context activation approve --proposal=ID
# Вручную создайте PR с точным candidate commit, затем:
npx --no-install ai-context activation link --proposal=ID --pr=1
npx --no-install ai-context activation ready --proposal=ID
# Человек вручную сливает PR в GitHub; выполните fetch базовой ветки:
npx --no-install ai-context activation activate --proposal=ID
npx --no-install ai-context activation history --proposal=ID
```

Введите APPROVE и точный полный SHA кандидата; reject/cancel также требуют ручного
подтверждения. Нет автоматического создания PR или merge. Удалённая база до merge должна
соответствовать оценённому baseline. Требуются точный PR head, успешный настроенный
workflow/jobs и неизменяемое подтверждение готовности до merge. После merge проверяются
фактическое Git-дерево и ancestry. Другой baseline требует нового Review. Нельзя заявлять
фактическую активацию без проверенных подтверждений. Локальный CLI gate — процедурный
контроль, а не аутентификация человека или branch protection; настройте защиту веток отдельно.

Rollback требует prepare-rollback, preview-rollback, ручного approve-rollback, отдельного PR,
ready-rollback до ручного merge и rollback после fetch. Используйте точный финальный SHA отката:

```sh
npx --no-install ai-context activation prepare-rollback --proposal=ID
# Подготовьте кандидат отката по возвращённому baseline.
npx --no-install ai-context activation preview-rollback --proposal=ID --head=SHA
# Только человек в локальном TTY:
npx --no-install ai-context activation approve-rollback --proposal=ID --head=SHA
# После создания PR и успешного CI:
npx --no-install ai-context activation ready-rollback --proposal=ID --pr=N --head=SHA
# После ручного merge и fetch:
npx --no-install ai-context activation rollback --proposal=ID --pr=N --head=SHA
```

Не перезаписывайте последующие изменения целевого файла, не удаляйте накопленные доказательства.
Используйте history для подтверждений. Полный контракт: [Activation / Rollback](activation/README.ru.md).

## 7. Monitoring

Используйте learning-monitor после проверенной активации из сохранённого baseline.
До просмотра результатов после активации зафиксируйте category/complexity/model и primary metric.

```sh
npx --no-install ai-context monitoring prepare --proposal=ID --category=maintenance --complexity=small --model=NAME --metric=success
npx --no-install ai-context monitoring measure --proposal=ID
```

Основные метрики: success (по умолчанию), revisions, interventions, unresolved.
CI failure — защитная метрика. Токены — необязательная вторичная диагностика, не определяющая
итоговый вердикт. Окна по 30 дней, семь дней для feedback, минимум пять сопоставимых задач
в каждой группе и минимум 80% покрытия известными значениями. Git ancestry, инструкции и версия
ai-context должны соответствовать плану; отбор первых запусков не позволяет выбирать выгодные
повторы. Отличайте неизвестное от успеха. Ранние результаты предварительные и наблюдательные,
не причинные. Сообщайте об ухудшении и рекомендуйте независимый разбор/ручной откат,
никогда не откатывайте автоматически.

## Local Storage и совместимость

```text
<project state>/
  .project.json
  issue-<task key>-active.json         # маркер границы задачи
  issue-<task key>-report.json         # изменяемая ссылка на последний отчёт
  issue-<task key>-events.jsonl
  reports/issue-<task key>-run-<id>.json
  events/issue-<task key>-run-<id>.jsonl
  usage.jsonl
  feedback.jsonl
  learning/{snapshots,proposals,reviews,evaluations,activation,monitoring}/
```

Старые числовые issue keys и имена архивов report v2 сохраняются; отдельные задачи используют
ключи с префиксом task- в историческом поле issue и явные taskId/githubIssue.
Report v2 без версии остаётся читаемым для snapshots (версия неизвестна); v1 исключён.
Evaluation plans и Activation artifacts до появления пакета не импортируются и не гарантированно
совместимы. При необходимости миграции используйте приватную офлайн-копию доказательств.
Не коммитьте сырой локальный архив: отчёты, трассы, журналы, snapshots, proposals, доказательства
Evaluation или receipts. В Git входят конфигурация, нейтральные controls, загрузчики и явно
проверенные очищенные записи Project Storage при его включении.

LocalStorage использует ключи проекта, атомарную однократную запись (идемпотентную при совпадении),
append-only журналы и эксклюзивные блокировки. Режимы файлов приватные на POSIX.
Доверенный интерфейс синхронный и локальный. Опциональный Git-native Project Storage
использует отдельный append-only формат со строгим allowlist в .ai-context/.
Он не содержит сетевого транспорта, не заменяет локальные доказательства и не импортирует
разрешения Approval/Activation. См. [Project Storage](storage/README.ru.md) для opt-in,
экспорта в PR, валидации, исключений из сборки и границ безопасности.

## Обновление, безопасность и ограничения

Закрепляйте проверенный тег/коммит в package.json и npm lockfile. Завершайте активные задачи
перед обновлением, установите новый Git ref и снова выполните init. Сохраните прежнюю проверенную
версию для исторических Evaluation/Activation/Monitoring/Rollback; не смешивайте версии в одном
эксперименте. Отчёты содержат configuration.aiContextVersion, что позволяет анализировать
разные версии без предположения об их сопоставимости. Загрузчики обращаются к установленному
пакету по необходимости.

Все доказательства чувствительны и недоверенны: очищайте summaries, commands, paths и feedback
до записи. Не сохраняйте приватные payload, сырые логи сессий, credentials или персональные данные.
Инструмент не может доказать истинность утверждений агента/человека или защитить файлы от
вредоносного процесса с тем же OS identity. Хэши целостности не являются подписями.
Worktree не песочница. Используйте независимые контексты, ограниченные разрешения, доверенный CLI,
чистый baseline, изолированную среду без секретов и решения только человека.
Защищайте controls, governance/config, package и CI от изменений learning-механизмом.
Пакет не запускает LLM/trials сам, не требует GitHub для локального обучения, не обеспечивает
настройки защиты GitHub и не гарантирует совместимость будущих форматов Codex.
Если доказательства, доступ или независимый QA недоступны, воздержитесь от одобрения.

## Task Lifecycle Manager (v0.3.0)

Для обычных задач используйте [Lifecycle Manager](lifecycle/README.ru.md) через task-reporting.
Он оборачивает reporting и storage состоянием запуска, подтверждением точного preview,
изоляцией checkout и явным восстановлением. Низкоуровневые команды выше доступны для
отдельных операций и Evaluation; не смешивайте managed и low-level reporting одного запуска.
Нет автоматического обучения или hooks.

## Trigger Engine (v0.4.0)

[Руководство Trigger Engine](triggers/README.ru.md) описывает opt-in policy, чтение базовой
ветки, явные prepare/record и Git-native историю ретроспектив. Рекомендации не запускают
Learning Agent и не дают разрешения на изменения.

## Приоритет качества (v0.4.1)

Цель обучения — обоснованные полезные изменения будущих задач: корректность, надёжность,
проверки, меньше исправлений/вмешательств и нерешённых замечаний. Экономия токенов —
возможный вторичный эффект, не цель оптимизации. Обоснованное предложение и независимо
проверенное улучшение не требуют снижения токенов.

task start и report start/finish по умолчанию auto: при распознанной поддерживаемой сессии
выбирается её адаптер, иначе manual. Явный --mode=codex остаётся совместимым.
--mode=manual остаётся явным. Отсутствующая, нечитаемая, неоднозначная или изменившаяся трасса
не мешает обычному завершению отчёта. При неудачной фиксации старта поздние данные не могут
восстановить границу. telemetry.enabled: false отключает токенный сбор. Для явного интерактивного режима
по-прежнему нужна идентичность сессии; независимая Evaluation требует сопоставимых реальных
сессий и доказательства модели. Явные trials могут читать root trace для модели даже при
отключённых токенах. Не запускайте дополнительные сессии только ради подсчёта токенов.

Новые отчёты опционально содержат telemetry: {status, reason}. observed — совместимые записи
до finish, не полный расход или полное покрытие подагентов. unavailable и disabled содержат
фиксированную причину и null usage. Старые v2 без поля остаются валидными и неизменяемыми.
Чтение root trace ограничено 32 МиБ на файл, 64 МиБ и 512 кандидатами за finish scan;
только недавно изменённые трассы. Лимиты, параллельные записи и повторное использование
агентов влияют на покрытие. Отсутствующие или повреждённые архивы токенов не блокируют
Monitoring качества. Новые планы используют success по умолчанию; revisions, interventions
и unresolved также могут быть основными. Сравнение токенов только диагностическое.
Старые планы с токенами в качестве primary интерпретируются через success для общего вердикта.

## Feedback Lifecycle (v0.4.2)

[Руководство Feedback Lifecycle](feedback/README.ru.md): привязка к дереву кода,
общие PR observations, preview/export, ограниченный опциональный sync и строгая проверка
обычных PR в CI. Исходные локальные команды сохраняются для local-only.
С v0.4.3 Activation/Rollback поддерживают shared reports, с v0.4.6 Monitoring читает committed evidence.

## Activation / Rollback / CI Compatibility (v0.4.3)

[Руководство Activation / Rollback](activation/README.ru.md): контракт двух коммитов для
Project Storage, точный SHA, ручное одобрение, обязательный CI и подтверждение merge/отката.
Для local-only остаётся один коммит. История сохраняется.

## Evaluation Hardening (v0.4.4)

[Руководство Evaluation](evaluation/README.ru.md): фиксированные условия, проверка start/end,
хэш результатов, привязка независимого QA, критерии качества и метрики процесса.
Не требуется экономия токенов.

## Portable Learning State (v0.4.5)

Shared prepare возвращает неизменяемый artifact рецепта snapshot. Preview/export рецепта
до предложений; затем публикация обычным reviewed PR. В другом клоне выполните
learning status/restore --proposal=ID, затем новое Review актуального baseline.
Приватные gates не импортируются. [Руководство](learning/README.ru.md).

## Monitoring Integration (v0.4.6)

Shared-проекты оценивают committed reports/feedback на настроенном merged base, не локальный
архив. Сохраните доверенные локальные подтверждения Activation. Экспортируйте observation
активации, затем monitoring plan, затем result обычными PR. Команда monitoring history
читает очищенные общие наблюдения из любого клона. [Руководство](monitoring/README.ru.md).

## Full E2E (v0.4.7)

```sh
npm run test:e2e
```

Сквозной сценарий в исходном репозитории проверяет интеграцию в одноразовых Git-репозиториях.
Тестовый порог trigger — две управляемые задачи; синтетические выборки Monitoring сохраняют
рабочие минимумы (пять наблюдений на группу). Проверяются Feedback, Trigger, восстановление
Learning State в новом клоне, Review, trial reports, QA, Approval, CI, Activation,
Monitoring, обнаружение регрессии и Rollback с сохранением накопленного опыта.
Git-операции настоящие; сессии, заключения агентов, одобрения и GitHub API — фикстуры.
Это не доказательство пользы в реальном проекте. Тест не вызывает LLM и не меняет потребительские
репозитории или удалённые PR. Входит в npm test; рабочие пороги не меняются.

## Подробные руководства

| Модуль | RU | EN |
|---|---|---|
| Project Storage | [Русский](storage/README.ru.md) | [English](storage/README.md) |
| Lifecycle Manager | [Русский](lifecycle/README.ru.md) | [English](lifecycle/README.md) |
| Trigger Engine | [Русский](triggers/README.ru.md) | [English](triggers/README.md) |
| Feedback Lifecycle | [Русский](feedback/README.ru.md) | [English](feedback/README.md) |
| Evaluation | [Русский](evaluation/README.ru.md) | [English](evaluation/README.md) |
| Activation / Rollback | [Русский](activation/README.ru.md) | [English](activation/README.md) |
| Portable Learning State | [Русский](learning/README.ru.md) | [English](learning/README.md) |
| Monitoring | [Русский](monitoring/README.ru.md) | [English](monitoring/README.md) |
| Remote Agent | [Русский](remote/README.ru.md) | [English](remote/README.md) |

[Главный README проекта](../README.ru.md) · [English overview](README.md)

## Remote Agent reporting (v0.4.8)

Опциональный read-only workflow по комментарию в Draft PR формирует канонический manual report с привязкой к точному коду, без выполнения кода PR, LLM и автоматического push. [Руководство](remote/README.ru.md) · [EN](remote/README.md).

## Независимость от агента

Выбирайте способ отчётности по возможностям, а не по названию агента. Доверенный Git/Node.js
checkout использует локальный CLI; агент только с GitHub API может использовать опциональный
Remote Agent workflow после установки в default branch проекта. Обычный lifecycle, отчёты,
хранение, feedback и learning не требуют конкретного поставщика LLM.
Команды `task start` и низкоуровневые `report start/finish` по умолчанию выбирают auto:
поддерживаемый адаптер распознанной сессии, иначе manual. Manual означает неизвестные
session/model/token usage, а не обязательное выполнение человеком. При необходимости
явно указывайте `--mode=manual` в обеих низкоуровневых командах.
Codex и Claude Code — текущие опциональные адаптеры интерактивных трасс, а не обязательные зависимости.
Controlled Evaluation по-прежнему требует реальных независимых сопоставимых сессий
с наблюдаемой моделью; без совместимого адаптера такие trials недоступны.
Подробнее: [Адаптеры телеметрии](telemetry/README.ru.md).

### Автоматический CI Feedback и триггеры (v0.4.10)

Опциональный read-only workflow проекта-потребителя собирает точные попытки CI и проверяет READY по merged данным. Агент переносит Feedback в обычный reviewed PR. Learning Agent запускается только после явного подтверждения. [Настройка и протокол](remote/README.ru.md).

### CI Feedback Reconciliation (v0.4.11)

Read-only проверка истории attempts, восстановление канонического Feedback и выявление пробелов относительно committed storage. Агент переносит отсутствующие записи в обычный PR. [Протокол](remote/README.ru.md).

## Human Intervention Tracking (v0.4.12)

[Контракт учёта вмешательств](interventions/README.ru.md): реальные корректирующие события, полнота, стабильные ID и историческая сверка без перезаписи отчётов.

### PR-level Feedback v0.6.0

[Feedback Lifecycle](feedback/README.ru.md): общие GitHub-наблюдения, нормализация v1/v2,
покрытие ретроспектив по run и совместимость. Обновите читателей до экспорта v2.
