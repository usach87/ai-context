# Remote Agent reporting (v0.4.8)

[English](README.md) | Русский

Для агентов, работающих только через GitHub API: скопируйте [ai-context-report.yml](../../examples/project-storage/ai-context-report.yml)
в .github/workflows/ проекта-потребителя, слейте в защищённую default branch вместе с зависимостью
v0.4.8 и lockfile. Bootstrap PR всё ещё требует настоящего локального managed report.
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
Поздний feedback через существующий CLI; удалённая оркестрация feedback/trigger/evaluation пока не входит в пилот.

Только обычные задачи, не learning activation/rollback и не controlled interactive Evaluation trials. Manual reports учитываются
в task volume, но не в interactive-session когортах Monitoring. Runner подтверждает привязку кода и
формат, не истинность утверждений агента. Реальный запуск от комментария коннектора и его права записи
нужно проверить в проекте-потребителе после bootstrap. При отсутствии прав отчёт не формируется.
