# Portable Learning State

Общий инженерный опыт проекта без синхронизации Local Storage. Цель — улучшение будущих задач.
Нет новых сервисов, БД, фоновых процессов, LLM-запросов или автоматической записи в Git.

## Публикация

При Project Storage learning prepare или trigger prepare создаёт локальный ограниченный snapshot
и возвращает recipeId и artifact. Рецепт содержит snapshotId, исходный Git-коммит, режим отбора
(head или trigger), версию пакета, лимит и упорядоченные ссылки на доказательства. Без копирования текстов
отчётов, сырых сессий и идентификаторов участников. ID и envelope проверяются по хэшам.
Обычный prepare читает committed HEAD, trigger prepare — настроенный committed base.
Local-only работает по-прежнему.

```sh
npx --no-install ai-context learning prepare
npx --no-install ai-context storage preview --artifact=learning/snapshot-recipes/RECIPE_ID.json
npx --no-install ai-context storage export --artifact=learning/snapshot-recipes/RECIPE_ID.json
npx --no-install ai-context storage preview --artifact=learning/proposals/PROPOSAL_ID.json
npx --no-install ai-context storage export --artifact=learning/proposals/PROPOSAL_ID.json
```

Предложение создаём через learning propose с возвращённым snapshotId. При ретроспективе
публикуем рецепт, предложения, затем retrospective. Реальный Task Report добавляем согласно
CI проекта. Проверяем очищенные артефакты и коммитим обычным PR. Review экспортируем до
evaluation plan, план до evaluation result. Для переносимых предложений проверяются связи
с доказательствами, review, plan и result. Старые наблюдения без рецепта остаются допустимыми.
Пакет не делает commit/push.

## Внедрение без Evaluation

Записи для путей 1 и 3 из раздела [Путь после ревью](../README.ru.md#путь-после-ревью). Нужны Project Storage
и локальное независимое ревью с PASS_FOR_EVALUATION, baseline которого есть в текущей истории. Если цель с тех пор
изменилась в базовой ветке, нужно новое ревью. Также нужны настроенная базовая ветка и полная история Git.
Путь 2 использует записи Activation.

Запись о внедрении создаётся в том же PR, что и правка. adoption.json:

```json
{
  "reviewId": "REVIEW_ID",
  "path": "pull-request",
  "metric": {
    "description": "Независимое ревью нашло слабые тесты",
    "eligible": "Задачи, где менялись тесты и было независимое ревью",
    "direction": "decrease"
  },
  "baseline": { "matched": 6, "eligible": 18, "runRefs": ["run:task-example:RUN_ID"] },
  "checkAfterTasks": 20
}
```

- path: pull-request (отклоняется для защищённых целей) или manual-review.
- metric.eligible фиксирует, какие задачи считать, до получения результатов. direction: decrease или increase.
- baseline: null, если исходных данных нет; неизвестное не равно нулю. runRefs: до 50 опубликованных отчётов.
- checkAfterTasks: обязателен, 1–50 (в снимок входит до 50 запусков и 120 КБ; при длинных отчётах
  выбирайте меньше), без значения по умолчанию. Запасной срок всегда 30 дней от createdAt.

```sh
npx --no-install ai-context learning adopt --proposal=PROPOSAL_ID --adoption=/tmp/adoption.json
npx --no-install ai-context storage preview --artifact=learning/adoptions/ADOPTION_ID.json
npx --no-install ai-context storage export --artifact=learning/adoptions/ADOPTION_ID.json
npx --no-install ai-context learning adoptions
```

Сначала экспортируйте предложение и его ревью. Предложение внедряется один раз. Внедрение действует только
после попадания записи в настроенный `triggers.baseRef`: `learning status` показывает PENDING_MERGE, затем ACTIVE.
`learning adoptions` выводит внедрения из этой ветки, их прогресс и сроки. О проверке напоминает
[правило ADOPTION_DUE](../triggers/README.ru.md#условия).

После ретроспективы сохраните итог. result.json:

```json
{
  "snapshotId": "SNAPSHOT_ID",
  "observed": { "matched": 2, "eligible": 15 },
  "decision": "KEEP",
  "checkAfterTasks": null,
  "conclusion": "Краткий вывод и ограничения"
}
```

```sh
npx --no-install ai-context learning adoption-result --adoption=ADOPTION_ID --result=/tmp/result.json
npx --no-install ai-context storage preview --artifact=learning/adoption-results/RESULT_ID.json
npx --no-install ai-context storage export --artifact=learning/adoption-results/RESULT_ID.json
```

Snapshot готовится после merge записи о внедрении или последнего EXTEND, его рецепт экспортируется до итога. observed.eligible не может
превышать число задач снимка, начатых после этого; каждый итог описывает свой период. decision: KEEP, REVISE, REMOVE или EXTEND. EXTEND требует новый
checkAfterTasks и начинает оба срока заново: считаются только задачи, начатые с уже слитым итогом EXTEND. Остальные
решения окончательные, для них null. KEEP требует observed. Если прошло 30 дней, а подходящих задач мало, вывод о
пользе не делается: EXTEND или решение владельца.
Итог — наблюдение на разных задачах и малой выборке, а не доказательство, и рекомендация владельцу.
Правка или удаление правила идёт отдельным PR, автоматического отката нет. Записи неизменяемы: при отмене правки
оставьте `.ai-context` как есть и запишите итог REMOVE; полный `git revert` не пройдёт валидацию.

Если параллельные PR добавляют внедрение одного предложения или окончательный итог, `storage validate --base` отклонит
второй PR после обновления из базовой ветки. Если слиты оба, история остаётся читаемой: действует внедрение
с окончательным итогом, иначе с любым итогом, иначе самое раннее; закрывает его самый ранний окончательный итог.
Остальные видны в `conflicts`. Итоги неслитой ветки видны в `pendingResults` и ещё ничего не меняют.

## Продолжение на другом компьютере

Тот же projectId, совместимая версия пакета, отдельный путь локального состояния, обычный fetch
истории и чистый checkout с опубликованными артефактами.

```sh
npx --no-install ai-context learning status --proposal=PROPOSAL_ID
npx --no-install ai-context learning restore --proposal=PROPOSAL_ID
npx --no-install ai-context review prepare --proposal=PROPOSAL_ID
```

Status показывает рецепты, наличие локального кэша и опубликованные наблюдения review/evaluation/
activation. Restore читает только committed HEAD, восстанавливает исходный snapshot из
исторического коммита по зафиксированному алгоритму, проверяет snapshotId и порядок ссылок,
нормализует предложение и проверяет исходный хэш. Записывает только неизменяемые локальные
snapshot, proposal и рецепт; конфликтующие файлы не перезаписывает. Если рецептов несколько,
можно указать --recipe=ID. Старые ревью и результаты доступны для анализа, но не импортируются
как доверенные gates. Нужно новое независимое ревью текущего baseline и при необходимости
новая Evaluation. Human Approval остаётся локальным.

Нужна история с исходным коммитом (shallow clone может быть недостаточен). Если исходный
коммит потерян при переписывании истории или у старого предложения нет рецепта, используем
исходный локальный архив или создаём новый снимок/предложение. При изменении алгоритма отбора
в другой версии восстановление отклоняется — используем исходную совместимую версию. Нет
автоматического переноса незавершённых экспериментов, trigger preparation, блокировок,
сырых трасс или approval receipts. Monitoring читает общие данные; [руководство](../monitoring/README.ru.md).
