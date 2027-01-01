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
# Пример: закрепите проверенный опубликованный тег или полный SHA.
npm install -D github:usach87/ai-context#v0.9.1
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
лишних или отсутствующих jobs. Пропущенная job тоже блокирует активацию, даже если указана в
[conditionalJobs](remote/README.ru.md#условные-jobs). При неполных ответах API, отсутствии авторизации или доказательств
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
| telemetry/ | Опциональные адаптеры трасс, токены по ролям ([поддерживаемые адаптеры](telemetry/README.ru.md)) |
| feedback/ | Append-only feedback, опциональный GitHub adapter для PR, CI и Review |
| learning/ | Ограниченные снимки опыта, предложения PROPOSED, переносимые рецепты, записи о внедрении |
| review/ | Шесть независимых смысловых проверок на чистом baseline |
| evaluation/ | Замороженный план, парные trials, вердикт по доказательствам |
| activation/ | Одобрение человеком в TTY, точные PR/CI/merge, подтверждения отката |
| monitoring/ | Окна наблюдения, сопоставимые результаты и регрессии |
| storage/ | Local Storage, Git-native Project Storage, неизменяемые записи, блокировки |
| lifecycle/ | Управляемый жизненный цикл задачи и восстановление |
| triggers/ | Детерминированные рекомендации ретроспективы |
| remote/ | Доверенные read-only сборщики отчётов и CI в GitHub Actions |
| interventions/ | Корректирующие события пользователя и полнота наблюдений |
| skills/ | Канонические инструкции, загружаемые по необходимости |

```text
Task Report v2 + feedback (неизменяемые доказательства)
  -> Snapshot -> PROPOSED -> независимый Review -> PASS_FOR_EVALUATION
  -> путь утверждает владелец:
     1. обычный PR + запись о внедрении -> ручной merge -> проверка на реальных задачах
     2. Evaluation, ниже
     3. ручное решение + запись о внедрении -> ручной merge -> проверка на реальных задачах

Путь 2: парные trials + независимый QA
  -> PASS_FOR_APPROVAL -> решение человека -> точный PR + CI
  -> ручной merge -> проверенная Activation -> Monitoring
  -> ручной Rollback при необходимости
```

Ошибки, неизвестные результаты, отсутствие независимости/доказательств и отсутствие измеримого
улучшения не дают права на активацию кандидата. Каждый gate отдельный: успешное прохождение
одного не означает прохождение следующего.

## Обычная задача и выбор способа отчётности

Используйте [Lifecycle Manager](lifecycle/README.ru.md) через task-reporting для обычных задач.
Он управляет состоянием run, точным preview/export, изоляцией checkout и восстановлением.
Низкоуровневые команды ниже предназначены для отдельных операций и Evaluation: не смешивайте
их с managed reporting в одном run. Если нет доверенного checkout, используйте [Remote Agent](remote/README.ru.md)
с установленным в default branch read-only workflow. Он не выполняет код PR и не вызывает LLM.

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
но не верифицированной. Адаптер телеметрии читает локальную трассу сессии
и дедуплицирует ответы; сохраняются только токенные поля и метаданные идентичности.
Аргументы действий инструментов не сохраняются. Отсутствующая или несовместимая трасса оставляет
usage неизвестным, не блокируя обычный отчёт о качестве. Токены root и subagents допускают null;
отсутствие дочернего события не доказывает отсутствие работы подагента.

Если задача стартует внутри turn, предыдущие дочерние события этого же turn не всегда отличимы:
начинайте на отдельной границе задачи. Не запускайте постороннюю сессию для восстановления
токенов. Отчёт содержит версию пакета, категорию, критерии и отпечаток Git/конфигурации.
Изменение версии в ходе задачи отклоняется. Manual reports не содержат наблюдаемую модель и usage:
они входят в Learning Snapshot, но не в Evaluation trials или Monitoring.

Обычные report start/finish и task start по умолчанию auto: распознанная поддерживаемая
сессия выбирает свой адаптер, иначе manual. Явные режимы адаптеров и manual
доступны; для low-level используйте один режим на обеих границах. telemetry.enabled=false
отключает токенный сбор, но не требования идентичности интерактивной сессии. Отсутствие,
повреждение или изменение трассы оставляет usage неизвестным, не блокируя обычный отчёт.
Не реконструируйте незафиксированный start и не запускайте дополнительные сессии ради токенов.
Поле telemetry различает observed/unavailable/disabled; observed не означает полный расход.
[Адаптеры, потоковые лимиты и health check](telemetry/README.ru.md) — канонический контракт.

Для корректирующих событий пользователя используйте [Human Intervention Tracking](interventions/README.ru.md).
Complete означает полный наблюдаемый run; partial не превращает неизвестный счётчик в ноль.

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

Project Storage использует общие PR-level записи Feedback v2 и сохраняет старые v1.
Нормализация обеспечивает стабильные связи по run; CI attempts не объединяются.
[Feedback Lifecycle](feedback/README.ru.md) описывает pending/collect/sync/preview/export;
[Remote Agent](remote/README.ru.md) — точный CI collector и reconciliation. Импортируйте
только проверенные данные обычным PR. Обновите читателей до записи v2.

## 3. Learning proposals (только по запросу)

[Trigger Engine](triggers/README.ru.md) проверяет merged evidence и рекомендует ретроспективу,
не запуская обучение автоматически. Экспортируйте portable snapshot recipe до предложений
и ретроспективы. [Learning State](learning/README.ru.md) описывает восстановление в новом клоне
и повторное независимое Review. Локальные разрешения не импортируются.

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

### Путь после ревью

PASS_FOR_EVALUATION обязателен для любого пути. Путь предлагает ревьюер в conclusion, а не автор
предложения; утверждает владелец. Если выбор неочевиден, берётся более строгий путь.

| Путь | Когда | Что требуется |
|---|---|---|
| 1. Обычный PR | Небольшое дополнение инструкций, документации или тестов, которое легко отменить | Ревью, запись о внедрении, merge владельцем, проверка в срок |
| 2. Evaluation | Крупная переделка инструкций, правило, заметно удлиняющее каждую задачу, спорный эффект | Разделы 5–7 |
| 3. Ручное решение | Роли и настройки агентов, другие защищённые пути, любое ослабление проверок | Отдельное ревью, явное решение владельца, запись о внедрении, если есть предложение |

`learning propose` отклоняет роли и настройки агентов, зависимости, конфигурацию и служебные skills самого пакета,
поэтому у таких правок нет предложения и записи о внедрении: решение владельца фиксируется в самом PR.
Ослабление проверок и смена ролей агентов никогда не идут по пути 1. CLI отклоняет путь 1 для
защищённых целей, но не распознаёт ослабление проверок в других файлах: за это отвечают ревьюер и владелец.
Записи, команды и проверка: [Внедрение](learning/README.ru.md#внедрение-без-evaluation).

## 5. Evaluation

Только путь 2. Используйте learning-evaluator после PASS_FOR_EVALUATION. Для local-only кандидат —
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
Дополнительно фиксируются отпечатки содержательных деревьев, наблюдаемой среды,
заявленный контекст, ссылки участников, защищённые файлы контекста и выбранная метрика.
Подробнее: [Evaluation Hardening](evaluation/README.ru.md).

Для каждой задачи выполняются две отдельные свежие сессии с одинаковым
[поддерживаемым адаптером трасс](telemetry/README.ru.md): на точном baseline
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

Shared Monitoring читает committed reports/feedback из настроенного merged base.
Сохраните проверенные локальные подтверждения активации; экспортируйте observation,
plan и result в этом порядке. [Руководство Monitoring](monitoring/README.ru.md).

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
настройки защиты GitHub и не гарантирует совместимость будущих форматов трасс.
Если доказательства, доступ или независимый QA недоступны, воздержитесь от одобрения.

## Проверка интеграции

В исходном репозитории `npm test` включает disposable Full E2E; отдельно — `npm run test:e2e`.
Настоящие Git-операции, синтетические сессии/QA/одобрения и ответы GitHub; без LLM и изменения
потребительских репозиториев. Тестовые пороги не меняют рабочие. Это не доказательство
пользы изменений в реальном проекте.

## Подробные руководства

| Модуль | Руководство |
|---|---|
| Project Storage | [RU](storage/README.ru.md) · [EN](storage/README.md) |
| Lifecycle Manager | [RU](lifecycle/README.ru.md) · [EN](lifecycle/README.md) |
| Trigger Engine | [RU](triggers/README.ru.md) · [EN](triggers/README.md) |
| Feedback Lifecycle | [RU](feedback/README.ru.md) · [EN](feedback/README.md) |
| Human Intervention Tracking | [RU](interventions/README.ru.md) · [EN](interventions/README.md) |
| Telemetry | [RU](telemetry/README.ru.md) · [EN](telemetry/README.md) |
| Evaluation | [RU](evaluation/README.ru.md) · [EN](evaluation/README.md) |
| Activation / Rollback | [RU](activation/README.ru.md) · [EN](activation/README.md) |
| Portable Learning State | [RU](learning/README.ru.md) · [EN](learning/README.md) |
| Monitoring | [RU](monitoring/README.ru.md) · [EN](monitoring/README.md) |
| Remote Agent | [RU](remote/README.ru.md) · [EN](remote/README.md) |

[Главный README](../README.ru.md) · [CHANGELOG](../CHANGELOG.md)
