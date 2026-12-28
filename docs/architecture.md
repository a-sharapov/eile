# Архитектура

CMS — **модульный монолит** в духе DDD. Каждый ограниченный контекст устроен гексагонально: домен в
центре, порты на его границе, адаптеры снаружи. Один процесс, одна база SQLite, один бинарник.
Почему так — [ADR 0002](adr/0002-ddd-modular-monolith.md). Форма кода — функциональная
([ADR 0006](adr/0006-functional-style.md), [code-style.md](code-style.md)).

## Контексты

| Контекст       | Отвечает за                                                                                                                                                                                                                                | Публичный API (`index.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `content`      | Дерево страниц, алиасы, поля, публикация и расписание, корзина, ссылки                                                                                                                                                                     | `defineContent` → `pages.{create,edit,publish,unpublish,move,setFields,trash,restore}`, `trash.empty`, `schedule.runDue`, `fields.{save,list}`, `published.{page,byPath,children,list}`, `isEmpty`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `design`       | Шаблоны, компоненты, скрипты и стили сайта: хранение, проверка, компиляция, `/_cms/*`                                                                                                                                                      | `defineDesign` → `templates.save`, `components.save`, `scripts.{save,saveAll,url,closure}`, `views.{template,styles}`, `assets`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `site`         | Настройки сайта                                                                                                                                                                                                                            | `defineSite` → `settings.{get,update}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `delivery`     | Публичный сайт: канонические URL, хвост адреса порций, кэш, рендер, рантайм `$core`                                                                                                                                                        | `defineDelivery` → `handle(Request)`, `notFound(Request)`, `cache.{stats,clear}`; `defineComponentRuntime`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `identity`     | Пользователи менеджера, роли, сессии, первичная настройка                                                                                                                                                                                  | `defineIdentity` → `setup`, `login`, `logout`, `authenticate`, `users.*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `manager`      | JSON API `/manager/api`, SPA `/manager`, инструменты агента и MCP `/manager/mcp`                                                                                                                                                           | `defineManager` → `handle(Request)`, `mcp(message, user)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `extensions`   | Плагины на TypeScript: хуки, ответ на запрос, расписания                                                                                                                                                                                   | `defineExtensions` → `plugins.*`, `hooks.{render,notFound,handle,dispatch}`, `start`; `definePluginScheduler`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `media`        | Файлы сайта в SQLite и связанные папки на диске, отдача `/media/*`, исходных адресов и папок-сайтов, варианты                                                                                                                              | `defineMedia` → `files.*`, `url`, `image`, `resolve`, `handle`, `original`, `links.*`, `statics.resolve`, `cache.{sweep,clear}`, `uploads.spool`, `variants.{run,pending}`, `start`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `assistant`    | Подключение ИИ (OpenAI-совместимый API), палочка у полей, памятка для моделей и цикл агента                                                                                                                                                | `defineAssistant` → `connection.{status,save,remove,test}`, `generate`, `target`, `agent`; `GUIDE`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `notify`       | Каналы Telegram и почты, очередь отправки, сбои сайта, почтовый шлюз `/mailer/`                                                                                                                                                            | `defineNotify` → `settings.{status,save}`, `send`, `test`, `telegram.{me,chats}`, `outbox.{run,recent,bySource,retry}`, `incidents.{report,list}`, `gateway.{claims,handle,tokens,test,recent}`, `purge`, `start`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `forms`        | Формы как HTML5-разметка, приём заявок, их хранение и обработка                                                                                                                                                                            | `defineForms` → `forms.{list,get,save,remove,fieldsOf,preview}`, `render`, `submit`, `inbox.{stats,list,open,change,remove}`, `purge`, `handle`, `start`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `certificates` | HTTPS без прокси: сертификат Let's Encrypt по ACME, его выпуск и продление                                                                                                                                                                 | `defineCertificates` → `status`, `current`, `ensure`, `challenge`, `start`; `defineHttpListener`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `search`       | Поиск по опубликованным страницам: индекс FTS5, основы слов, отрывки                                                                                                                                                                       | `defineSearch` → `search`, `reindex`, `invalidate`, `rebuild`, `warm`, `handler`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `upkeep`       | Автокопии сайта по расписанию и в хранилище S3, проверка обновлений, `cms update`, ночная уборка и сжатие базы                                                                                                                             | `defineUpkeep` → `backups.{schedule,configure,run,status}`, `offsite.{status,configure,rotate,check,store,copies,fetch,key}`, `database.{status,compact,tidy}`, `updates.{enabled,configure,check,latest,status}`, `serverSettings`, `start`; `updateProgram`, `parseReleasesUrl`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `redirects`    | Правила переадресации с адресов без страниц                                                                                                                                                                                                | `defineRedirects` → `rules.{list,create,createMany,edit,remove,import,export}`, `match`, `matchQuery`, `hit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `diagnostics`  | Быстрая проверка сайта: ссылки, страницы, медиа, настройки; проверка старых адресов и домена перед переездом                                                                                                                               | `defineDiagnostics` → `report`, `register`; `checkRedirects`, `readUrlSource`; `checkDomain`, `defineDohResolver`, `defineSystemResolver`, `planOf`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `stats`        | Статистика посещений без cookie: просмотры, посетители дня, источники, цели, маячок                                                                                                                                                        | `defineStats` → `settings.{get,save}`, `report`, `view`, `submission`, `link`, `beacon`, `handle`, `go`, `visits`, `since`; `defineStatsRecorder` — счётчик процесса                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `review`       | Ссылки предпросмотра черновиков, проверка правок агентов: наборы, сравнение, предпросмотр, решение                                                                                                                                         | `defineReview` → `settings.{get,save}`, `required`, `propose`, `changeSets.{list,get,mine,submit,withdraw,accept,reject,overlay,pending}`, `links.{create,list,revoke,resolve}`, `preview.{render,handle}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `analytics`    | Аналитика клиентского пути: справочники и метки, переходы, вехи, воронки, отправители, приём, люди, удаление, отчёты, реестр меток, курсы и расходы, сводки отправителей, проверки данных и уведомления, выписки, перенос набора и образцы | `defineAnalytics({ …, alerts, samples })` → `settings`, `setup.{get,roles,save,…}`, `senders.{…}`, `intake.{accept,…,summary,daily,flush,expire}`, `summaries.list`, `people.{list,get,erase,refresh,stale,expire}`, `events.{list,body,import}`, `unknown`, `reports.{sources,funnel,answers,overview,cohorts,milestones}`, `labels.{target,list,create,rename,remove,check}`, `rates.{list,save,remove}`, `spend.{list,save,remove}`, `statements.{list,save,remove}`, `quality.{tick,report,day,status,checks,resolve,reopen,run}`, `sets.{export,plan,apply,samples}`, `log.{setup,erasures}`, `erasures.{carry,reapply}`, `handle`, `go`, `start`; `EVENTS_PATH`, `GO_PREFIX`; порты `alerts` (уведомления проверок) и `samples` (образцы наборов) собирает корень |

Все контексты — в таблице; что дальше — [roadmap.md](roadmap.md).

```mermaid
flowchart LR
  delivery["delivery<br/>публичный сайт"]
  content["content<br/>дерево страниц"]
  design["design<br/>шаблоны и компоненты"]
  site["site<br/>настройки"]
  delivery -- "PublishedContent" --> content
  delivery -- "Views" --> design
  delivery -- "SiteSettings" --> site
  design -. "хостит $core,<br/>который собрал delivery" .-> delivery
```

`delivery` — потребитель трёх контекстов. Нужные ему порты (`TemplateViews`, `DocumentRenderer`,
`PageCache`) он объявляет сам, а поставщики им структурно соответствуют. Модуль `$core` — «открытый
сервис» `delivery` для авторов компонентов. Собирает его `delivery`, а исполняет `design`, потому что именно
`design` загружает элементы.

## Слои внутри контекста

```
src/contexts/<context>/
  domain/          агрегаты, объекты-значения, доменные события, интерфейсы репозиториев; чистый TS
  application/     сценарии (команды и запросы), порты для внешнего мира; чистый TS
  infrastructure/  адаптеры: SQLite, компилятор Svelte, Bun-плагин, кэш, миграции
  interface/       входящие адаптеры: HTTP-обработчики
  index.ts         публичный API контекста и сборка его слоёв
```

## Правила зависимостей

Их проверяет `tests/architecture.test.ts` на каждом `bun run test`.

1. `domain` импортирует только свой `domain` и `shared/kernel`. Никаких пакетов, `bun:*` и `node:*`.
2. `application` импортирует только свои `domain` и `application`, `shared/kernel` и `index.ts` других
   контекстов (на практике только типы). Тоже без пакетов.
3. `infrastructure`, `interface` и `index.ts` могут импортировать что угодно из своего контекста, а также
   `platform`, `shared` и пакеты.
4. В чужой контекст можно ходить **только** через его `index.ts`.
5. `shared/kernel` импортирует только себя. `platform` не знает о контекстах.
6. Знать все контексты разрешено только корню композиции `src/app.ts`.

## Синхронные порты

`bun:sqlite` синхронный, а запрос в процессе занимает микросекунды. Поэтому репозитории и модели чтения —
**синхронные** интерфейсы. За это получаем:

- компонент берёт данные прямо в `<script>` (`children(parent)`) без `async`, `load` и водопадов;
- `nextId()` и `save()` не могут перемешаться, потому что в одном процессе между ними ничего не выполняется;
- код сценариев читается как обычная последовательность шагов.

Асинхронна только загрузка вида (`import()` модуля), и это видно в сигнатуре `design.views.template()`.

## События и согласованность

- Переход агрегата возвращает новое состояние и события (`Changed`). Сценарий сохраняет состояние и
  публикует события в `EventBus`.
- Шина синхронная и работает в процессе (`platform/event-bus.ts`).
- Подписки объявляются в `index.ts` контекстов:
  - `content` сбрасывает индекс путей на `content.*`;
  - `design` сбрасывает разрешённые виды и каталог стилей на `design.*`;
  - `delivery` сбрасывает записи кэша по тегам события ([ADR 0007](adr/0007-two-phase-cache.md)).
  - `media` убирает из кэша на диске прежние версии файла на `media.file_saved` и `media.file_removed`.

## Конвейер запроса

```mermaid
sequenceDiagram
  participant B as Браузер
  participant H as delivery/interface
  participant D as pageDelivery
  participant C as PageCache
  participant P as PublishedContent
  participant V as Views (design)
  participant R as svelteDocumentRenderer
  B->>H: GET /o-proekte/
  H->>D: deliver("/o-proekte/")
  D-->>H: redirect /o-proekte (канонический путь)
  B->>H: GET /o-proekte
  H->>D: deliver("/o-proekte")
  D->>C: get
  alt есть в кэше
    C-->>D: html
  else нет
    D->>P: byPath("/o-proekte")
    D->>V: template("Base")
    V-->>D: скомпилированный модуль
    D->>R: render(view, { page, site })
    D->>C: set (если страница кэшируемая)
  end
  D-->>H: 200 html
```

## Двухфазный рендер

Первая фаза рендерит шаблон и кэшируется с тегами того, что прочитано. Вторая на каждом запросе
дорисовывает регионы `<Uncached>`. Подробно — [ADR 0007](adr/0007-two-phase-cache.md).

## Рантайм элементов

Подробности и проверенные факты — [ADR 0003](adr/0003-svelte-views-compiled-at-runtime.md) и скилл
`.claude/skills/cms-views`.

1. При сохранении `design.components.save` / `design.templates.save` проверяет имя, ищет циклы импортов
   и компилирует исходник (`svelteSourceCompiler`). Если что-то не так — `fail(…)`, и сайт продолжает
   работать на старой версии.
2. При рендере `defineViewLoader` (`design/infrastructure/bun-view-loader.ts`):
   - компилирует шаблон и его компоненты в серверные модули (`svelte/compiler`, `generate: "server"`);
   - переписывает импорты на виртуальные спецификаторы с хэшем содержимого;
   - регистрирует их через `Bun.plugin` → `build.module()`;
   - загружает модуль через `import()`.
3. `svelteDocumentRenderer` вызывает `svelte/server` `render()`, убирает маркеры гидрации и забирает CSS
   нарисованных компонентов. Документ ссылается на файлы стилей `/_cms/styles/<имя>.<хэш>.css`: общий файл
   сайта и свои файлы элементов с правилами на весь документ ([ADR 0047](adr/0047-styles-as-files.md)).

Каждый экземпляр приложения получает свою область спецификаторов `@cms/views-N/…`, поэтому два сайта в
одном процессе (например, в тестах) не делят виды.

## Хранилище

- Одна база SQLite: WAL, `foreign_keys = ON`.
- Таблицы принадлежат контекстам и названы с их префиксом: `content_pages`, `design_elements`,
  `site_settings`. Чужие таблицы напрямую не читаем.
- Медиатека — описание в `media_files`, содержимое кусками по 1 МиБ в `media_chunks`. Отдаёт её кэш на диске
  рядом с базой (`site.media-cache`): файл выносится из базы при первом запросе и уходит через sendfile.
  Источник — база, кэш в копию не входит ([ADR 0038](adr/0038-media-cache.md)). Файлы связанной папки — только
  строки `media_files` без кусков, байты на диске сервера, варианты их картинок — в кэше
  ([ADR 0065](adr/0065-linked-folders.md)). У папки-сайта нет и строк файлов: в базе — только сама папка
  ([ADR 0068](adr/0068-static-site-folder.md)).
- Статистика ([ADR 0044](adr/0044-statistics.md)): сводки по дням (`stats_daily`, `stats_goals`) — данные
  сайта, посетители дня (`stats_visitors`) — сервера и в копию не попадают. Соль дня — только в памяти
  счётчика, один счётчик на процесс; прибавки пишутся в базу пачкой.
- Вебвизор ([ADR 0073](adr/0073-replay.md)) — отдельный выключатель в `stats`. Записи страниц
  (`stats_replay_pages`) и пачки координат (`stats_replay_parts`) остаются на сервере. `delivery` отдаёт
  для плеера текущую публикацию без данных запроса посетителя. Менеджер изолирует её во фрейме без скриптов.
  Визиты не связываются с людьми и событиями контекста `analytics`.
- Большие тела запросов — без лишних копий в памяти ([ADR 0043](adr/0043-large-bodies-memory.md)): загрузка в
  медиатеку и письмо шлюза ждут разбора во временном файле рядом с кэшем, multipart разбирает
  `platform/multipart.ts`, файлы заявок — тоже кусками.
- Миграции — SQL в TS-модулях `infrastructure/migrations.ts`. Они компилируются в бинарник, применяются при
  старте и записываются в `_migrations`. Опубликованную миграцию не меняем, только добавляем новую. Перенос
  данных, которому мало SQL, — функция `run(db)` вместо `sql` в той же транзакции (`media/004_image_size`
  дописывает размеры картинкам из их BLOB).

## Поставка

`bun run build` → `dist/cms`, около 105 МБ, большую часть занимает рантайм Bun. Внутри компилятор
Svelte, миграции и каркасы сайтов. `NODE_ENV` зашит как `production`.
Запуск: `cms --port 8080 --db site.db`. На пустой базе создаются страница приветствия и пустой шаблон
Minimal; готовый сайт — `cms new <каркас>` (ADR 0022). При запуске печатается
приветствие: адреса сайта и менеджера, база, сводка по страницам и ссылка первичной настройки, пока
пользователей нет. Остальные команды — `cms help`: `new` (сайт из каркаса), `info` (сводка по базе), `users` (список, `add`,
`password` — когда пароль забыт), `backup`, `import-evo`, `import-wp`. Цвет — только в терминале; `NO_COLOR` его
выключает, `FORCE_COLOR=1` включает и в трубе.

## Каталоги

```
src/
  app.ts                корень композиции: создаёт базу, шину и контексты и связывает их
  main.ts               точка входа CLI: вызов → команда, ошибка → stderr и код 1
  cli/                  команды (serve, new, info, users, backup, import-evo, import-wp, service), справка, цвет, MOTD
  evo-import/, wp-import/  переезд с Evo и WordPress: разбор дампа и WXR, конвертация текста, отчёт
  ambient.d.ts          типы для модулей без деклараций
  shared/kernel/        pipe, Brand, fail/DomainError, Changed/chain, DomainEvent/EventBus
  platform/             SQLite и миграции, шина событий, копии сайта (archive.ts), пути импортов модулей
  contexts/<context>/   см. «Слои внутри контекста»
  scaffolds/            каркасы сайтов (блог, портфолио, компания, витрина, магазин) и приветствие;
                        package/ — пакеты каркасов: zip с манифестом, проверка, установка (ADR 0056)
  kit/                  набор компонентов: меню, крошки, лента, окна — ставятся в элементы сайта
tests/                  интеграционные тесты через app.fetch и тест архитектуры; fixtures/demo.ts — демо-сайт
```

Доменные тесты лежат рядом с кодом (`*.test.ts`). Интеграционные — в `tests/`: они поднимают приложение в
памяти (`createApp()`) и ходят в него через `app.fetch(new Request(…))`, без сети.
