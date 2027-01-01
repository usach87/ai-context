# Remote Agent reporting

[English](README.md) | Русский

Для агентов, работающих только через GitHub API: скопируйте [ai-context-report.yml](../../examples/project-storage/ai-context-report.yml)
в .github/workflows/ проекта-потребителя, слейте в защищённую default branch вместе с совместимой проверенной версией пакета и lockfile. Bootstrap PR всё ещё требует настоящего локального managed report.
GitHub запускает issue_comment только из default branch. PAT, платный API и отдельный сервер не нужны.

## Протокол

До изменений зафиксируйте фактический task ID, baseline SHA, UTC-время начала и критерии
в контексте агента. При наличии CLI проверьте триггер по слитому корпусу; иначе явно укажите
ограничение. Runner не имитирует запуск lifecycle задним числом. Выполните работу, закоммитьте
содержательные изменения, создайте Draft PR из ветки того же репозитория в настроенную базовую
ветку. Добавьте новый комментарий (не редактируйте старый):

```text
/ai-context report
{"taskId":"fix-example","base":"FULL_BASE_SHA","head":"FULL_CODE_SHA","startedAt":"2026-01-01T10:00:00.000Z","task":{"category":"maintenance","complexity":"small","acceptanceCriteria":[{"id":"review","description":"Inspect scope"}]},"summary":"Inspected change","status":"completed","details":{"outcome":{"criteria":[{"id":"review","status":"passed","source":"agent","evidence":"Inspected the diff"}]},"checks":[{"name":"Static inspection","result":"Inspected the diff"}]}}
```

Замените примеры фактическими сведениями. Статусы completed/failed/cancelled; опционально
findings, decisions, delegations, известные счётчики outcome. Без приватных данных, секретов и логов.
Критерии здесь только source agent (или null): независимые test/CI/user не выдумываются.
Реальный CI feedback собирается отдельно. Source manual, telemetry unavailable/manual-mode,
модель и токены неизвестны. Время начала заявлено агентом, recordedAt — время создания
комментария, не измеренная граница сессии. В отчёте remote provenance: репозиторий,
PR, comment ID, хэш запроса, источник времени. Runner не создаёт локальные lifecycle receipts и не вызывает LLM.

Workflow из доверенной default branch устанавливает только закреплённый в lockfile ai-context
с отключёнными install scripts, использует read-only token и проверяет фактическое право записи автора.
Требует Draft PR из того же репозитория, точные base/head, совпадение base с доверенным checkout,
ancestry и неизменённую конфигурацию. Fetch-depth 0 получает ветки того же репозитория; если head
недоступен, остановиться. Читаются Git-объекты, не PR-код. История сохраняется, повторный отчёт
на уже привязанное дерево запрещён. Никаких candidate scripts, checkout PR, автоматических
commit, approve или merge. До возврата результата повторно проверяется PR.

Из успешного run получите artifact ai-context-report-COMMENT_ID (JSON envelope) или строку
AI_CONTEXT_REPORT из логов. Сверьте repo, PR, comment ID, base/head, checksum и все поля.
Поле content — точный канонический JSON. Повторно получите PR, проверьте неизменность head,
создайте второй коммит только с возвращёнными path/content и обновите ветку с expected-head.
Не переформатируйте содержимое. При изменении кода нужен новый запрос.
Обычный CI проверит --require-bound-report, затем можно перевести PR из Draft и передать
владельцу на merge. Повторный запуск того же комментария даёт идентичный результат.
Автоматический CI Feedback и проверка триггеров — через опциональный workflow ниже; иначе используйте CLI. Remote Evaluation не поддерживается.

Только обычные задачи, не learning activation/rollback и не controlled interactive Evaluation trials. Manual reports учитываются
в task volume, но не в interactive-session когортах Monitoring. Runner подтверждает привязку кода и
формат, не истинность утверждений агента. Реальный запуск от комментария коннектора и его права записи
нужно проверить в проекте-потребителе после bootstrap. При отсутствии прав отчёт не формируется.

## Автоматический CI Feedback и уведомление READY

Установите проверенный релиз с точным SHA в lockfile и скопируйте опциональный
[ai-context-automation.yml](../../examples/project-storage/ai-context-automation.yml)
в защищённую default branch как **.github/workflows/ai-context-automation.yml**.
Укажите имя исходного CI workflow в workflow_run и базовую ветку в push.
Действуют прежние github.workflow, requiredJobs, baseBranch, feedback.autoSync
и политика триггеров. Runner не получает права записи в репозиторий и не
устанавливает/не исполняет код PR.

* После завершения настроенного CI для PR из того же репозитория Runner читает
  точный run ID, attempt, неизменяемое дерево head и связь с PR из GitHub
  (включая fallback commits/{sha}/pulls), а не последние checks PR. Принимаются
  только новые в этом PR отчёты с неизменённым blob и соответствующим деревом
  кода. Отменённые/вытесненные запуски и CI до привязки отчёта пропускаются;
  недоступные или неоднозначные доказательства не выдумываются. Собираются только
  requiredJobs. Частичный неуспешный rerun сохраняет реальный провал, а частичный
  успешный rerun не доказывает прохождение всего gate. Восстановление — ручной
  workflow_dispatch из default branch с run_id и attempt, пока GitHub хранит данные.
* Из успешного доверенного automation run получите artifact
  ai-context-feedback-RUN_ID-ATTEMPT или JSON-строку AI_CONTEXT_FEEDBACK в логах.
  Сверьте repo, PR, точные run/attempt/head, каждый checksum, все родительские отчёты
  и canonical path/content. Не доверяйте артефактам workflow из кода PR.
  До исправления красного CI импортируйте все проверенные события провала
  **в тот же PR**. Сохраняйте старые отчёты и Feedback; после исправления кода
  новый Task Report имеет прежний Task ID, а старые Feedback добавляются
  вместе с новым отчётом в evidence commit. Если код не меняется, допустим
  evidence-only коммит в том же PR, где прежний отчёт по-прежнему привязан к коду.
  Не создавайте отдельный feedback-only PR и не ослабляйте обязательный CI.
  Перед записью повторно проверьте head PR и bytes родительского отчёта,
  используйте expected-head. Не перезаписывайте артефакты: совпадающие bytes
  пропускайте, при конфликте остановитесь. Повторный сбор того же attempt
  даёт тот же ID и те же bytes.
* Не добавляйте ещё один коммит только ради финального зелёного CI и не
  создавайте бесконечный цикл evidence-only reruns. Сохраните успешный envelope
  для импорта в следующий обычный reviewed PR; импортируйте и проверенный
  неперенесённый Feedback, если все родительские отчёты присутствуют. Retention —
  30 дней; при необходимости повторите сбор исторического attempt, если доступен.
  Временные artifacts — не Project Storage; триггеры читают только merged данные.
* После каждого push в default branch и при ручном запуске без run_id
  workflow проверяет точный merged commit, выводит счётчики в Actions summary
  и AI_CONTEXT_TRIGGER. При READY создаётся Actions notice и маркер
  ai-context-ready-RECOMMENDATION_ID. Повторное уведомление по тому же ID
  подавляется, пока существует доверенный маркер (retention 90 дней).
  Это уведомление в Actions UI, без гарантии email/внешней доставки.
  LLM не вызывается: передайте recommendation ID и причины владельцу,
  получите **явное подтверждение** и только затем запускайте learning-agent,
  trigger check/prepare/record и reviewed export. Устаревший ID проверяется заново;
  только merge ретроспективы потребляет разобранный опыт.
  Независимое Review, требования [выбранного пути](../README.ru.md#путь-после-ревью) и CI остаются обязательными.

Никаких автоматических push, merge, вызовов LLM, изменения политики или исключения
для feedback-only PR. Обновите пакет потребителя и доверенный workflow вместе до экспорта точного CI provenance или Feedback v2: старые валидаторы могут не понимать эти форматы.

### Условные jobs

Если CI намеренно пропускает обязательную job для части изменений, а итоговая job падает, когда
такой пропуск не разрешён, опишите это в разделе github конфигурации:

```json
"requiredJobs": ["code-quality", "browser-quality", "quality-gate"],
"conditionalJobs": ["browser-quality"],
"gateJob": "quality-gate"
```

Пропуск условной job принимается, только если run и gateJob той же попытки успешны. Статус события
тогда passed, а сама проверка остаётся skipped. Пропуск любой другой job, отсутствующая job или
пропущенная gateJob по-прежнему дают UNVERIFIED_REQUIRED_JOBS, а падение условной job сохраняется
как failed. conditionalJobs — непустое подмножество requiredJobs, gateJob — другая обязательная job.
Она должна действительно проверять причину пропуска: сборщик полагается на её результат.
Без этих полей все обязательные jobs должны пройти. Активация их не учитывает и пропусков не принимает.

## Feedback Reconciliation и Historical Backfill

Обновите установленный пакет и шаблон ai-context-automation.yml вместе. После push в
default branch и ручного запуска с пустым run_id отдельный read-only job reconciliation
проверяет историю настроенного CI: по умолчанию 20 runs, до 50 на страницу и до 50 attempts
за запуск. Перебираются все сохранённые attempts, а не только последний результат.
Для старых периодов задайте page/limit и необязательный created (YYYY-MM-DD..YYYY-MM-DD);
для отдельного запуска или попыток сверх лимита используйте точные run_id/attempt.
Ограниченное окно не доказывает полноту всей истории. Нет новых расписаний, прав записи,
исполнения PR-кода, LLM и автоматического импорта.

Связь с PR ищется по event, commit association и списку открытых/закрытых PR ветки.
Обязательно подтверждается точный исторический SHA в PR или его head, уникальный
same-repo/base/branch и неизменяемый новый отчёт с соответствующим деревом кода.
Имя ветки само по себе не доказательство. Неоднозначные связи, недоступные runs/jobs,
отсутствие привязанного отчёта — явные пробелы. Отменённые attempts не считаются QA failures;
провал на другом дереве нельзя приписать позднему отчёту.

Из успешного доверенного run получите artifact ai-context-reconciliation-RUN_ID-ATTEMPT
или строки AI_CONTEXT_RECONCILIATION (сводка) и AI_CONTEXT_RECONCILED_FEEDBACK (каждая запись).
CAPTURED_NOT_IMPORTED — существующий доверенный collector artifact без записи в main.
RECOVERED_NOT_IMPORTED — данные восстановлены по GitHub Actions, даже если артефакт истёк
или Collector упал. Метаданные artifact лишь подсказка; canonical content формируется заново
из CI run, jobs и отчёта, а не из недоверенного архива. IMPORTED — связи наблюдения уже покрыты слитыми записями v1/v2.
WAITING_FOR_PARENT — хотя бы один связанный отчёт ещё не слит; используйте обычный same-PR протокол.
NOT_STARTED — обязательные jobs упали, и у всех упавших jobs попытки нет ни runner, ни шагов: запись
не создаётся, попытка остаётся пробелом.
UNAVAILABLE, NO_BOUND_REPORT, UNVERIFIED_REQUIRED_JOBS, NOT_STARTED, PENDING_CI — не успешная проверка.
Сводка показывает также отчёты без точного CI attempt, даже при наличии legacy feedback.

В начале задачи root читает последний доверенный reconciliation result и неперенесённые
collector envelopes. Проверяет provenance, родительский checksum и актуальный head, добавляет
безопасные canonical path/content в evidence commit обычного PR. Совпадающие файлы пропускает,
при конфликте останавливается; отдельный feedback-only PR не создаёт. При падении CI
в текущей задаче сохраняет Feedback в том же PR, независимо от merged-history scan.
Не создаёт новый коммит только ради финального зелёного CI — его найдёт следующий reconciliation.
Данные открытого PR не считаются слитыми. Старые v1 сохраняют исходные bytes; эквивалентные связи v2 сохраняют evidence ID. Legacy snapshot не подтверждает полноту попыток.

READY по-прежнему считается только по merged evidence и не гарантирует полноту CI Feedback.
Перед подтверждением Learning Agent проверьте пробелы и импортируйте доступные наблюдения.
Явное согласие владельца и независимые проверки не изменяются.

## Human Intervention Tracking

[Контракт учёта вмешательств](../interventions/README.ru.md): реальные корректирующие события, полнота, стабильные ID и историческая сверка без перезаписи отчётов.

## PR-level Feedback

Доверенный CI collector создаёт один артефакт schemaVersion 2 на точный PR/head/run/attempt,
со всеми связями в data.reports. Сверяйте каждый issue/runId/checksum/codeTreeHash, не один отчёт.
Reconciliation учитывает обе версии, ждёт всех родителей и не переимпортирует эквивалентные v1.
Старые артефакты остаются неизменными. Перед импортом v2 обновите пакет в доверенной default branch.
Имена workflow/envelope не меняются. [Feedback Lifecycle](../feedback/README.ru.md).
