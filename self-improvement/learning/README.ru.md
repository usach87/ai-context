# Portable Learning State v0.4.5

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
сырых трасс или approval receipts. С v0.4.6 Monitoring читает общие данные; [руководство](../monitoring/README.ru.md).
