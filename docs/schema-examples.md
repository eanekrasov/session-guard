# Примеры schema

Более полный набор примеров вместе с разбором каждого поля — в
[profile-authoring.md](profile-authoring.md).

Примеры ниже показывают содержимое schema в source profile. В target OpenCode-
проекте loader должен получить эту schema через настроенный каталог профилей;
пути `<project>/.opencode/**` относятся к target project, а не к checkout-у
плагина.

## Минимальный линейный workflow

```yaml
stages:
  planning: {}
  review:
    gates: [review]
  done: {}

transitions:
  - from: planning
    to: review
    guard: 'session.refs.plan != null'
  - from: review
    to: done
    guard: "session.gates.review == 'passed'"
```

## Автозапуск по контексту (V2)

```yaml
autoStartTrigger:
  keywords: [review]
  tools: [bash]
  match: all

stages:
  review: {}
```

`match` по умолчанию `any`; `all` требует совпадения каждого условия.
Файловые условия `globs` и `fileContains` смотрят только на наблюдения успешных
инструментов, накопленные до проверки перед Bash. Если совпали несколько схем,
автозапуск пропускается. Автозапуск работает в V1 и V2; в V1 условие `tools`
не срабатывает (у провайдера нет списка доступных инструментов), остальные
условия — как в V2.

`autoStartTrigger.commands` больше не принимается. Старые shell-regex нельзя
перенести автоматически: вручную выберите подходящее контекстное условие;
`command` сопоставляется со slash-командой пользователя, а не с shell-строкой.
Полный справочник условий и семантики приведён в
[schema-reference.md](schema-reference.md#автозапуск).

## Переход с approval

Ниже приведён фрагмент schema: он предполагает, что стадии `planning` и
`tasks_ready` уже объявлены в основном workflow.

```yaml
transitions:
  - from: planning
    to: tasks_ready
    guard: 'session.refs.plan != null'
    consent: plan
```

`consent` задаёт имя требуемого решения. Его передают в `workflow-consent` через
`type`; перечисленные в запросе файлы становятся evidence и перепроверяются в
момент решения.

## Review и QA

Имена агентов в `allowedAgents` и имена гейтов в `gates` независимы: совпадение
не требуется. Здесь агенты названы `reviewer` и `tester`, а результаты —
`review` и `qa`, чтобы это различие было явным.

```yaml
stages:
  review:
    allowedAgents: [reviewer]
    gates: [review]
  qa:
    allowedAgents: [tester]
    gates: [qa]
  done: {}

transitions:
  - from: review
    to: qa
    guard: "session.gates.review == 'passed'"
  - from: qa
    to: done
    guard: "session.gates.qa == 'passed'"
```

## Ошибка schema

```yaml
stages:
  execution:
    dispatch:
      strategy: parallel
```

Этот пример неполный: для `parallel` требуется положительный `maxConcurrent`.
Пример нельзя считать рабочим только потому, что YAML синтаксически корректен.

## Как проверять пример

Проверяйте schema через реальный profile loader и соответствующий тест. В source
repository базовая проверка выполняется через `mise run test` или `mise run check`;
для target project нужен его фактический запуск OpenCode. Пример, который не
проходит загрузку или не имеет достижимой конечной стадии, должен быть помечен
как демонстрация ошибки.
