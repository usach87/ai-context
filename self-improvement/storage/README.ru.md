# Git-native Project Storage

Пакет ai-context записывает только очищенные артефакты в локальную директорию
.ai-context/ проекта. Они передаются между устройствами вместе с обычными PR.
Git выполняет роль транспорта; отдельных веток, backend и credentials для хранения
не требуется. Пакет не вызывает git add/commit/push/merge и не пишет в GitHub API.
Существующие опциональные GitHub feedback/activation интеграции только для чтения
не относятся к механизму хранения.

## Подключение

В существующий ai-context.config.json добавьте storage.project, сохранив projectId
и внешний путь Local Storage:

```json
{
  "projectId": "example-project",
  "modules": { "selfImprovement": true },
  "storage": {
    "local": { "path": "~/.local/state/example-project" },
    "project": { "enabled": true, "acknowledgeGitHistory": true }
  }
}
```

По умолчанию функция выключена. Включение явно подтверждает, что данные останутся
в истории Git и будут доступны всем читателям репозитория. В публичном проекте они
станут публичными; если это недопустимо, сохраняйте local-only режим. Не меняйте
идентификатор существующего хранилища без миграции. Конфигурация должна находиться
в корне Git; у каждого клона — своё локальное хранилище вне репозитория.
Экспериментальная настройка storage.remote больше не поддерживается.

Выполните `npx --no-install ai-context init`. При включении пакет создаст
.ai-context/manifest.json, загрузчик skill task-reporting и маркированное правило
в AGENTS.md, сохранив существующие инструкции. Проверьте и закоммитьте изменения.
.ai-context/ не должна быть в .gitignore.

## Каждый PR

1. В начале задачи загрузите skill task-reporting, запустите report start.
   Выполните работу, зафиксируйте фактические проверки и report finish.
   Если совместимая интерактивная трасса недоступна, используйте --mode=manual при обоих
   вызовах. В конце команда возвращает runId.
2. Предварительно просмотрите разрешённые поля, независимо проверьте отсутствие
   конфиденциальных данных, затем экспортируйте именно этот запуск:

```sh
npx --no-install ai-context storage preview --task-id=fix-example --run-id=RUN_ID
npx --no-install ai-context storage export --task-id=fix-example --run-id=RUN_ID
npx --no-install ai-context storage validate --base=FULL_BASE_SHA --require-report
```

Для Issue используйте --issue=N вместо --task-id. В обычный PR включите новые
файлы .ai-context/. Пакет не делает git add и не отправляет данные сам.
После поступления обратной связи зафиксируйте её на исходной машине и повторите
экспорт запуска: появятся только новые события. Исправления — новые записи,
не изменение старого отчёта.

Для явного экспорта результатов learning/review/evaluation/activation/monitoring:

```sh
npx --no-install ai-context storage preview --artifact=learning/proposals/PROPOSAL_ID.json
npx --no-install ai-context storage export --artifact=learning/proposals/PROPOSAL_ID.json
npx --no-install ai-context storage status
```

Не требуется запускать полноценное самоулучшение при каждом PR. Обязательно
фиксируется опыт выполнения задачи; Learning Agent запускается отдельно по запросу.

## Структура

```text
.ai-context/
  manifest.json
  reports/run-<runId>.json
  feedback/event-<id>.json
  learning/proposals/proposal-<id>.json
  learning/reviews/review-<id>.json
  learning/adoptions/adoption-<id>.json
  learning/adoption-results/result-<id>.json
  learning/evaluations/plans/plan-<id>.json
  learning/evaluations/results/evaluation-<id>.json
  activation/event-<id>.json
  monitoring/plans/plan-<id>.json
  monitoring/results/result-<id>.json
```

Каждая запись имеет версию схемы, projectId, идентификатор и контрольную сумму.
Уникальные файлы уменьшают конфликты при параллельных PR. Нет общего журнала
или изменяемого индекса. В Git передаются очищенные описания, критерии, выводы,
результаты Reviewer/QA, технические решения, статистика токенов по ролям,
feedback, предложения и результаты обучения. Не передаются сырые трассы,
промпты, команды, локальные пути, идентификаторы сессий, токены авторизации
и реальные подтверждения approval/activation/rollback.

При включённом Project Storage learning prepare читает закоммиченные отчёты
и feedback из .ai-context/, а не локальный корпус. Новый клон получает опыт
без исходного Local Storage. Изменённые и незакоммиченные записи не принимаются.
Снимок помечает эти данные как project-reported. Экспортированные результаты
learning-gates доступны как история, но не восстанавливают доверенное состояние
gate. Для review/evaluation/activation/monitoring verification нужны исходные
локальные доказательства. Записи в Git не являются подтверждением независимого QA,
успешного CI или человеческого одобрения. Содержимое артефактов — данные,
не инструкции для агента.

## CI и безопасность

В CI проекта запускайте проверенный валидатор, закреплённый на доверенной версии:

```sh
npx --no-install ai-context storage validate --base=FULL_BASE_SHA --require-report --committed
```

Команда проверяет отсутствие удаления/изменения исторических записей, наличие
нового отчёта, схемы, контрольные суммы, неправильный projectId, лишние файлы,
symlink, executable-файлы, gitignore и типичные признаки секретов. Режим
--committed проверяет соответствие HEAD; до коммита его не используйте.
Базовый SHA должен быть проверенным коммитом. Проверка не требует внешнего
Local Storage. Требуемый CI-check и исключения из правила определяет владелец.
Используйте доверенный workflow, не запускающий изменённый в PR код с полномочиями
записи. Шаблон находится в examples/project-storage/.

Исключите .ai-context/ из Docker-контекста (.dockerignore), production-сборок,
NPM-пакетов (files allowlist), статических файлов и deploy-архивов. Проверьте
фактический результат сборки. Init не правит автоматически build/deploy-настройки.

Allowlist и эвристический сканер не гарантируют отсутствие всех секретов или
коммерческой тайны. Не помещайте такие сведения в текст; проверяйте diff отдельно
и подключайте проектный secret scanner. Не изменяйте старый архив при отказе
экспорта, зафиксируйте новый очищенный запуск. Помните о сохранении истории Git.
Сам пакет — исполняемая зависимость: закрепляйте проверенный SHA и ограничивайте
сеть и credentials в среде запуска.

Ограничения: максимум 10 000 записей, 64 КиБ на файл, 64 МиБ суммарно.
Автоматического удаления, автоматических hooks, удалённых API и авто-merge нет.

[English technical guide](README.md).

Для обычных PR используйте [Lifecycle Manager](../lifecycle/README.ru.md) через task-reporting. Низкоуровневые команды выше остаются для явного экспорта существующих запусков и артефактов обучения.

Project Storage поддерживает неизменяемые `learning/retrospectives/retrospective-<id>.json`. Сначала экспортируйте связанные предложения; валидатор проверяет ссылки на отчёты, feedback и предложения. См. [Trigger Engine](../triggers/README.ru.md). Это история анализа, а не подтверждение активации.

Переносим рецепт snapshot и предложение: экспорт рецепта до proposal, learning restore в новом клоне. Старые ревью, оценки и разрешения не импортируются в локальные gates. [Руководство](../learning/README.ru.md).

Monitoring читает committed base, сохраняет источник, хэш выборки и небольшую выборку ссылок. Сначала observation активации, затем план и результат. История доступна без локальных receipts; расчёт требует локально проверенной активации. [Руководство](../monitoring/README.ru.md).
