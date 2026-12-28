import { dirname, resolve } from 'node:path';
import { VERSION } from './cli/version.ts';
import {
  type Analytics,
  ANALYTICS_DERIVED_TABLES,
  ANALYTICS_SERVER_TABLES,
  analyticsMigrations,
  analyticsSettingsIntact,
  clearAnalyticsPeople,
  defineAnalytics,
  defineRefusalTally,
  EVENTS_PATH,
  GO_PREFIX,
  type RefusalTally,
} from './contexts/analytics/index.ts';
import {
  type Assistant,
  ASSISTANT_TABLE,
  assistantMigrations,
  defineAssistant,
} from './contexts/assistant/index.ts';
import {
  type Certificates,
  CERTIFICATES_TABLES,
  certificatesMigrations,
  defineCertificates,
  type HttpsOptions,
} from './contexts/certificates/index.ts';
import {
  type Clock,
  contentMigrations,
  type ContentService,
  defineContent,
  pageTreeIntact,
} from './contexts/content/index.ts';
import {
  BUILTIN_COMPONENTS,
  defineComponentRuntime,
  defineDelivery,
  defineRenderScope,
} from './contexts/delivery/index.ts';
import {
  ASSETS_PREFIX,
  defineDesign,
  designMigrations,
  type DesignService,
} from './contexts/design/index.ts';
import {
  defineDiagnostics,
  type DiagnosticsService,
} from './contexts/diagnostics/index.ts';
import {
  defineExtensions,
  definePluginScheduler,
  extensionsMigrations,
  type ExtensionsService,
  type PluginScheduler,
  type PluginServices,
} from './contexts/extensions/index.ts';
import {
  attachmentsIntact,
  defineForms,
  type Forms,
  FORMS_PREFIX,
  FORMS_SERVER_TABLES,
  formsMigrations,
} from './contexts/forms/index.ts';
import {
  defineIdentity,
  type Identity,
  IDENTITY_SERVER_TABLES,
  identityMigrations,
  usersIntact,
  type UserView,
} from './contexts/identity/index.ts';
import {
  type AgentSession,
  defineManager,
  MANAGER_PATH,
  managerMigrations,
} from './contexts/manager/index.ts';
import {
  defineImageResizer,
  defineMedia,
  defineMediaCache,
  type ImageResizer,
  type Media,
  MEDIA_PREFIX,
  type MediaCache,
  mediaCacheDir,
  mediaIntact,
  mediaMigrations,
  stemOf,
} from './contexts/media/index.ts';
import {
  defineNotify,
  message,
  type Notify,
  NOTIFY_TABLES,
  notifyMigrations,
  type Transports,
} from './contexts/notify/index.ts';
import {
  defineRedirects,
  redirectsMigrations,
  type RedirectsService,
} from './contexts/redirects/index.ts';
import {
  defineReview,
  PREVIEW_PREFIX,
  type Review,
  REVIEW_SERVER_TABLES,
  type ReviewEvent,
  reviewMigrations,
} from './contexts/review/index.ts';
import {
  clearSearchIndex,
  defineSearch,
  type Search,
  SEARCH_PATH,
  SEARCH_TABLES,
  searchMigrations,
} from './contexts/search/index.ts';
import {
  defineSite,
  siteMigrations,
  type SiteService,
  siteSettingsIntact,
} from './contexts/site/index.ts';
import {
  defineStats,
  defineStatsRecorder,
  GOAL_PATH,
  REPLAY_PATH,
  REPLAY_SCRIPT_PATH,
  REPLAY_TABLES,
  type Stats,
  STATS_SERVER_TABLES,
  statsMigrations,
  type StatsRecorder,
  statsSettingsIntact,
} from './contexts/stats/index.ts';
import {
  defineUpkeep,
  type Upkeep,
  UPKEEP_SERVER_TABLES,
  upkeepMigrations,
} from './contexts/upkeep/index.ts';
import { defineHealth, isHealthRequest } from './health.ts';
import { KIT, KIT_ENGLISH, KIT_GERMAN, kitFor } from './kit/index.ts';
import { linkedChecks } from './linked-checks.ts';
import {
  type Archive,
  databaseFromArchive,
  exportArchive,
  isSqlite,
  prepareDatabase,
  restoreDatabase,
  snapshot,
  tempPath,
} from './platform/archive.ts';
import {
  backupDatabase,
  copyPrefix,
  type Database,
  keepNewest,
  migrate,
  type Migration,
  openDatabase,
} from './platform/database.ts';
import { defineEventBus } from './platform/event-bus.ts';
import { withAbsoluteUrl } from './platform/request-url.ts';
import { REPOSITORY } from './product.ts';
import { ANALYTICS_SAMPLES } from './scaffolds/analytics/index.ts';
import { applyScaffold, type Scaffold } from './scaffolds/scaffold.ts';
import { serverChecks } from './server-checks.ts';
import {
  applyServerSettings,
  readServerSettings,
  type ServerSettings,
  type ServerSettingsReport,
} from './server-settings.ts';
import { attempt, fail, rethrow } from './shared/kernel/errors.ts';
import {
  type Localized,
  localized,
  type ManagerLanguage,
} from './shared/kernel/manager-language.ts';
import { errorDetail, errorKey } from './shared/kernel/report.ts';
import { redirectPages, siteFacts } from './site-facts.ts';

export type AppOptions = {
  /** Файл SQLite; по умолчанию база в памяти. */
  readonly databasePath?: string;
  /** Каркас, которым наполняется пустая база: у сервера — приветствие, у тестов — демо-сайт. */
  readonly scaffold?: Scaffold;
  /** Часы для расписания публикаций; тесты подставляют свои. */
  readonly clock?: Clock;
  /** За своим обратным прокси: протокол, адрес сайта и посетителя — из X-Forwarded-*. */
  readonly trustProxy?: boolean;
  /** Фоновая отправка уведомлений по расписанию — у сервера; CLI и тесты обходятся без неё. */
  readonly background?: boolean;
  /** Каналы уведомлений без сети — для тестов. */
  readonly transports?: Transports;
  /** Журнал почтового шлюза: строка на запрос с письмом; по умолчанию — вывод сервера. */
  readonly mailLog?: (line: string) => void;
  /** Адрес API релизов вместо GitHub: проверенный `CMS_RELEASES_URL` или сервер тестов. */
  readonly releasesUrl?: string;
  /** Проверять обновления; по умолчанию да, если нет CMS_NO_UPDATE_CHECK=1. */
  readonly updateCheck?: boolean;
  /** HTTPS без прокси: сервер сам выпускает и продлевает сертификат Let's Encrypt на эти домены. */
  readonly https?: HttpsOptions;
  /** Каталог кэша медиатеки; по умолчанию `<база>.media-cache` рядом с файлом базы, у базы в памяти кэша нет. */
  readonly mediaCache?: string;
  /** Файлы SPA менеджера «путь → файл» вместо собранных: тестам не нужен `bun run build:manager`. */
  readonly managerFiles?: Readonly<Record<string, string>>;
  /**
   * Сроки плагинов, мс, вместо обычных — для тестов: первый запуск по расписанию (5 с), ответ `handle` (5 с),
   * запуск по расписанию (10 мин).
   */
  readonly pluginTimings?: {
    readonly delay?: number;
    readonly handle?: number;
    readonly run?: number;
  };
};

/** То, что Bun передаёт в fetch вторым аргументом: по нему узнаём адрес посетителя. */
export type ClientSource = {
  readonly requestIP: (request: Request) => { readonly address: string } | null;
  /** Срок ответа на этот запрос вместо общего (у Bun — 10 с тишины): письмо через SMTP бывает дольше. */
  readonly timeout?: (request: Request, seconds: number) => void;
};

export type App = {
  readonly fetch: (
    request: Request,
    server?: ClientSource
  ) => Promise<Response>;
  readonly content: ContentService;
  readonly design: DesignService;
  readonly site: SiteService;
  readonly identity: Identity;
  readonly extensions: ExtensionsService;
  readonly media: Media;
  readonly assistant: Assistant;
  readonly notify: Notify;
  readonly forms: Forms;
  /** Автокопии по расписанию и проверка обновлений. */
  readonly upkeep: Upkeep;
  readonly search: Search;
  readonly certificates: Certificates;
  readonly redirects: RedirectsService;
  /** Ссылки предпросмотра и проверка правок агентов (ADR 0054). */
  readonly review: Review;
  /** Статистика посещений: счёт без cookie, цели, отчёт. */
  readonly stats: Stats;
  /** Аналитика клиентского пути: справочники, отправители и их ключи, приём событий. */
  readonly analytics: Analytics;
  /** Диагностика сайта; другие модули добавляют проверки через `register`. */
  readonly diagnostics: DiagnosticsService;
  /** Копия всего сайта в один файл: база, элементы, медиа. */
  readonly backup: (target: string) => void;
  /** Записи сайта текстом (JSON); сеансов входа в нём нет. */
  readonly archive: () => Archive;
  /** Восстановить сайт из копии — файла .db или JSON. */
  readonly restore: (bytes: Uint8Array) => Promise<RestoreReport>;
  /** Восстановить сайт из временного файла .db (распечатанная копия из хранилища); файл после удаляется. */
  readonly restoreFile: (path: string) => Promise<RestoreReport>;
  /** Настройки этого сервера, которых нет в копии сайта: прочитать для файла настроек и применить привезённые. */
  readonly serverSettings: {
    readonly read: () => ServerSettings;
    /** Одной транзакцией; контексты затем собираются заново. */
    readonly apply: (settings: ServerSettings) => ServerSettingsReport;
  };
  /** MCP от имени пользователя: сообщение JSON-RPC → ответ, у уведомления — null. */
  readonly mcp: (
    message: unknown,
    user: UserView,
    session: AgentSession
  ) => Promise<unknown | null>;
  /** Подхватить то, что записал в базу другой процесс; `fetch` делает это сам. */
  readonly follow: () => void;
  /** Всё или ничего: исключение внутри `run` откатывает каждую запись в базу. */
  readonly transaction: <T>(run: () => T) => T;
  readonly close: () => void;
};

export type RestoreReport = {
  /** Страниц в восстановленном сайте. */
  readonly pages: number;
  /** Куда сохранено состояние до восстановления; null — база в памяти. */
  readonly savedTo: string | null;
};

const _MIGRATIONS: readonly Migration[] = [
  ...siteMigrations,
  ...contentMigrations,
  ...designMigrations,
  ...identityMigrations,
  ...extensionsMigrations,
  ...mediaMigrations,
  ...managerMigrations,
  ...assistantMigrations,
  ...notifyMigrations,
  ...formsMigrations,
  ...upkeepMigrations,
  ...searchMigrations,
  ...certificatesMigrations,
  ...redirectsMigrations,
  ...statsMigrations,
  ...reviewMigrations,
  ...analyticsMigrations,
];

// Сеансы входа, подключение ИИ (его ключ), каналы уведомлений и их очередь, сертификаты HTTPS и их
// ключи, посетители дня статистики, ключи отправителей событий — не содержимое сайта, а этого сервера: в
// копию не попадают и при восстановлении остаются свои. Сводки статистики по дням и события — сайта: едут
// с ним в копии.
const _SERVER_ONLY = [
  ...IDENTITY_SERVER_TABLES,
  ASSISTANT_TABLE,
  ...NOTIFY_TABLES,
  ...FORMS_SERVER_TABLES,
  ...UPKEEP_SERVER_TABLES,
  ...CERTIFICATES_TABLES,
  ...STATS_SERVER_TABLES,
  ...REVIEW_SERVER_TABLES,
  ...ANALYTICS_SERVER_TABLES,
];

// Индекс поиска выводится из страниц, люди аналитики — из событий: в JSON-копию не идут, восстановление их
// не трогает, а после восстановления они строятся заново. В копию .db попадают как есть — согласованными.
const _DERIVED = [
  ..._SERVER_ONLY,
  ...SEARCH_TABLES,
  ...ANALYTICS_DERIVED_TABLES,
];

// Первые схемы сайта, страниц, элементов и пользователей есть и в старых копиях.
const _BACKUP_SCHEMA = {
  migrations: _MIGRATIONS,
  required: [
    siteMigrations,
    contentMigrations,
    designMigrations,
    identityMigrations,
  ].map((_) => _[0]!.id),
  skip: _DERIVED,
  // Те же номера страниц могут уже относиться к другому сайту.
  clear: [...REVIEW_SERVER_TABLES, ...REPLAY_TABLES],
  intact: (db: Database) =>
    usersIntact(db) &&
    siteSettingsIntact(db) &&
    statsSettingsIntact(db) &&
    analyticsSettingsIntact(db) &&
    pageTreeIntact(db) &&
    attachmentsIntact(db) &&
    mediaIntact(db),
};

// Копий «до восстановления» рядом с базой — не больше трёх последних.
const _KEEP_BEFORE_RESTORE = 3;

// События, о которых владелец сайта хочет знать, даже если всё работает: кто получил доступ к менеджеру.
const _AUDIT: Readonly<Record<string, Localized>> = {
  'identity.user_created': {
    en: 'A new manager user',
    de: 'Neuer Benutzer im Manager',
    ru: 'В менеджере новый пользователь',
  },
  'identity.role_changed': {
    en: 'A manager user’s role changed',
    de: 'Die Rolle eines Manager-Benutzers wurde geändert',
    ru: 'У пользователя менеджера сменилась роль',
  },
  'identity.password_reset': {
    en: 'A manager user’s password was reset from an email link',
    de: 'Das Passwort eines Manager-Benutzers wurde per E-Mail-Link zurückgesetzt',
    ru: 'Пароль пользователя менеджера сброшен по ссылке из письма',
  },
  'identity.user_removed': {
    en: 'A manager user was removed',
    de: 'Ein Manager-Benutzer wurde gelöscht',
    ru: 'Пользователь менеджера удалён',
  },
  'identity.token_issued': {
    en: 'A new API token for agents and scripts',
    de: 'Neuer API-Schlüssel für Agenten und Skripte',
    ru: 'Выпущен ключ API для агентов и скриптов',
  },
  'analytics.sender_key_issued': {
    en: 'A new key for a sender of analytics events',
    de: 'Neuer Schlüssel für einen Absender von Analyse-Ereignissen',
    ru: 'Выпущен ключ отправителя событий аналитики',
  },
};

const _USER: Localized = { en: 'User', de: 'Benutzer', ru: 'Пользователь' };

// Агент отдал правки на проверку — владельцу тем же каналом, что и о событиях сайта.
const _READY: Readonly<
  Record<
    ManagerLanguage,
    {
      readonly title: string;
      readonly text: (event: ReviewEvent) => string;
      readonly link: string;
    }
  >
> = {
  en: {
    title: 'Agent changes are waiting for review',
    text: (_) =>
      `${_.title || `Change set ${_.changeSetId}`}: ${_.proposals} proposed change(s) from ${_.agent.userName}${_.agent.tokenName ? ` (${_.agent.tokenName})` : ''}. Nothing is on the site until you accept it.`,
    link: 'Review in the manager',
  },
  de: {
    title: 'Änderungen eines Agenten warten auf Prüfung',
    text: (_) =>
      `${_.title || `Änderungssatz ${_.changeSetId}`}: ${_.proposals} vorgeschlagene Änderung(en) von ${_.agent.userName}${_.agent.tokenName ? ` (${_.agent.tokenName})` : ''}. Auf der Website ist nichts davon, bis Sie es annehmen.`,
    link: 'Im Manager prüfen',
  },
  ru: {
    title: 'Правки агента ждут проверки',
    text: (_) =>
      `${_.title || `Набор ${_.changeSetId}`}: предложено правок — ${_.proposals}, от ${_.agent.userName}${_.agent.tokenName ? ` (${_.agent.tokenName})` : ''}. На сайте ничего не изменится, пока вы их не примете.`,
    link: 'Проверить в менеджере',
  },
};

const _isManager = (path: string): boolean =>
  path === MANAGER_PATH || path.startsWith(`${MANAGER_PATH}/`);

// Письмо через почтовый шлюз ждёт ответа SMTP: подключение до 15 с, ответ на команду до 30 с.
const _GATEWAY_SECONDS = 120;

type Parts = Omit<
  App,
  | 'backup'
  | 'archive'
  | 'restore'
  | 'restoreFile'
  | 'serverSettings'
  | 'follow'
  | 'transaction'
  | 'close'
>;

type Backup = {
  readonly flush: () => void;
  readonly database: () => Promise<Uint8Array>;
  readonly archive: () => Archive;
  readonly restore: (bytes: Uint8Array) => Promise<RestoreReport>;
  readonly restoreFile: (path: string) => Promise<RestoreReport>;
};

// Контексты на открытой базе. Восстановление копии собирает их заново: кэши страниц, шаблонов и
// плагинов не переживают замену записей.
const _compose = (
  db: Database,
  options: AppOptions,
  backup: Backup,
  cache: MediaCache,
  recorder: StatsRecorder,
  resize: ImageResizer,
  scheduler: PluginScheduler,
  refusals: RefusalTally,
  setup: string | null = null
): Parts => {
  const clock = options.clock ?? (() => new Date());
  const bus = defineEventBus();

  const site = defineSite({ db, bus });
  const settings = site.settings.get;
  const notify = defineNotify({
    db,
    clock,
    site: () =>
      ((_) => ({ name: _.name, url: _.siteUrl, language: _.language }))(
        settings()
      ),
    transports: options.transports,
    ...(options.mailLog ? { log: options.mailLog } : {}),
    // Тело письма шлюза ждёт разбора там же, где тела загрузок медиатеки: на диске рядом с базой.
    spool: cache.spool,
  });
  const report = notify.incidents.report;
  const certificates = defineCertificates({
    db,
    clock,
    report,
    ...(options.https ? { https: options.https } : {}),
  });
  bus.onAny(
    (event) =>
      void (
        _AUDIT[event.type] &&
        report({
          kind: event.type,
          severity: 'info',
          title: _AUDIT[event.type]!,
          detail: ((user, sender) =>
            localized(
              (_) => `${_USER[_]} #${user}${sender ? ` → ${sender}` : ''}`
            ))(
            (event as { userId?: number | null }).userId ?? '?',
            (event as { sender?: string }).sender
          ),
          key: `${event.type}:${(event as { userId?: number }).userId}`,
        })
      )
  );
  // Сбой расписания не должен ронять отдачу страниц: как в Evo, публикация проверяется в начале запроса.
  const scheduleFailed = (error: unknown): void => (
    console.error(error),
    report({
      kind: 'content.schedule_failed',
      severity: 'error',
      title: {
        en: 'Scheduled publishing did not run',
        de: 'Geplante Veröffentlichung hat nicht funktioniert',
        ru: 'Не сработало расписание публикаций',
      },
      detail: errorDetail(error),
      key: errorKey('content.schedule_failed', error),
    })
  );
  const content = defineContent({
    db,
    bus,
    clock,
    siteLanguage: () => settings().language,
    addressStyle: () =>
      ((_) => ({ suffix: _.urlSuffix, folderSlash: _.folderSlash }))(
        settings()
      ),
  });
  const search = defineSearch({
    db,
    bus,
    published: content.published,
    tree: content.drafts.tree,
    fields: () => content.fields.list(),
    site: () =>
      ((_) => ({
        language: _.language,
        notFoundPageId: _.notFoundPageId,
        synonyms: _.searchSynonyms,
      }))(settings()),
  });
  const identity = defineIdentity({ db, bus, clock, setup });
  const scope = defineRenderScope();
  const media = defineMedia({
    db,
    bus,
    cache,
    resize,
    report,
    base:
      options.databasePath && options.databasePath !== ':memory:'
        ? dirname(resolve(options.databasePath))
        : null,
    // Delivery создаётся ниже: страница 404 понадобится только на запрос к папке-сайту.
    notFound: (request) => delivery.notFound(request),
  });
  // Переводы и свои настройки — для `{i18n.key}`, `[@key]`, `t()` и `setting()` в шаблонах и контенте.
  const dictionary = {
    text: site.translations.text,
    value: site.customSettings.value,
    translationKeys: () => site.translations.list().map((_): string => _.key),
    settingKeys: () => site.customSettings.list().map((_): string => _.key),
  };
  // Скрипты хранит design, а он создаётся ниже и хостит этот рантайм: адрес нужен только при рендере.
  const runtime = defineComponentRuntime(
    content.published,
    settings,
    scope,
    media,
    dictionary,
    search.search,
    {
      url: (name) => design.scripts.url(name),
      closure: (name) => design.scripts.closure(name),
    }
  );
  const searchHandler = search.handler(runtime.link);
  const design = defineDesign({
    db,
    bus,
    runtime,
    builtins: BUILTIN_COMPONENTS,
  });
  // Контекст плагина (ADR 0067): настройки, своя настройка и заявка формы — через сервисы, с их проверками и
  // событиями. Формы создаются ниже: заявка понадобится только при вызове плагина.
  const pluginServices: PluginServices = {
    site: () => ({
      ...settings(),
      custom: Object.fromEntries(
        site.customSettings.list().map((_) => [_.key, _.value])
      ),
    }),
    setCustom: (key, value) => site.customSettings.set(key, value),
    submit: (form, values, options) =>
      forms.submitTrusted(form, values, options),
  };
  const extensions = defineExtensions({
    db,
    bus,
    runtime,
    report,
    services: pluginServices,
    scheduler,
    limits: {
      ...(options.pluginTimings?.handle
        ? { handle: options.pluginTimings.handle }
        : {}),
      ...(options.pluginTimings?.run ? { run: options.pluginTimings.run } : {}),
    },
  });
  // Картинка для модели, которая видит: вариант 960 px, иначе сам файл до 4 МБ; SVG и прочее — нет.
  const imageFor = (path: string) =>
    ((found) => found && { data: found.data(), type: found.meta.contentType })(
      [`${stemOf(path)}@960.webp`, path]
        .map((_) =>
          attempt(
            () => media.files.read(_),
            () => null
          )
        )
        .find(
          (_) =>
            _ !== null &&
            /^image\/(png|jpeg|webp|gif)/.test(_.meta.contentType) &&
            _.meta.size <= 4 * 1024 * 1024
        ) ?? null
    );
  const assistant = defineAssistant({
    db,
    images: imageFor,
    site: () =>
      ((_) => ({
        name: _.name,
        language: _.language,
        description: _.description,
        url: _.siteUrl,
      }))(settings()),
  });
  // Статистика и аналитика друг друга не импортируют: порты собраны здесь замыканиями. Формы создаются ниже,
  // аналитика — следом: названия форм и переходов нужны только отчёту статистики.
  const stats = defineStats({
    db,
    bus,
    recorder,
    siteUrl: () => settings().siteUrl,
    forms: () => forms.forms.list(),
    links: () =>
      analytics.setup.get().links.map(({ code, name }) => ({ code, name })),
  });
  const analytics = defineAnalytics({
    db,
    bus,
    clock,
    siteUrl: () => settings().siteUrl,
    // Сутки отчётов аналитики — в поясе статистики: стороны воронки сравнивают одни и те же дни.
    visits: {
      timeZone: () => stats.settings.get().timeZone,
      enabled: () => stats.settings.get().enabled,
      sums: (period, filter) => stats.visits(period, filter),
      since: () => stats.since(),
      go: (link, request, client) => stats.go(link, request, client),
    },
    refusals,
    // Уведомление о проверках данных — каналами сбоев, как о наборе правок агента; тексты собирает аналитика.
    // Порог важности журнала сбоев к нему не применяется: о чём уведомлять, решает «уведомлять» проверки.
    alerts: {
      ready: () =>
        ((status) =>
          status.incidents.some((_) =>
            _ === 'telegram'
              ? (status.telegram?.chats.length ?? 0) > 0
              : status.email !== null
          ))(notify.settings.status()),
      send: (notice) =>
        ((language) =>
          void notify.send(
            message({
              topic: 'incidents',
              severity: notice.severity,
              title: notice.title[language],
              fields: notice.lines.map((_) => ({
                label: _.label[language],
                value: _.value[language],
              })),
              text: notice.text[language],
              link: settings().siteUrl
                ? {
                    label: notice.link[language],
                    url: `${settings().siteUrl.replace(/\/$/, '')}${MANAGER_PATH}${notice.path}`,
                  }
                : null,
              language,
            }),
            notify.settings.status().incidents,
            notice.source
          ))(notify.language()),
    },
    // Образцы наборов — данные бинарника рядом с каркасами сайтов: аналитика знает только их код и тексты.
    samples: ANALYTICS_SAMPLES,
    version: VERSION,
    siteName: () => settings().name,
  });
  // Формы: страница — для скрытых полей и возврата, заявка — в уведомления по маршруту формы.
  const forms = defineForms({
    db,
    bus,
    clock,
    report,
    site: () =>
      ((_) => ({ name: _.name, url: _.siteUrl, language: _.language }))(
        settings()
      ),
    pages: {
      page: (id) =>
        ((page) =>
          page && {
            id: page.id,
            title: page.longTitle || page.title,
            path: page.id === settings().homePageId ? '/' : page.path,
            language: page.language,
            fields: page.fields,
          })(content.published.page(id)),
      setting: site.customSettings.value,
    },
    notify: (notice, channels, source) =>
      void notify.send(notice, channels, source),
    mail: (letter, source) =>
      void notify.email.queue(
        letter.to,
        message({
          topic: 'confirmation',
          title: letter.subject,
          text: letter.text,
        }),
        source
      ),
    noticeLanguage: notify.language,
    accepted: (_) => void stats.submission(_.form, _.ip, _.userAgent),
  });
  const redirects = defineRedirects({
    db,
    bus,
    clock,
    pages: redirectPages(content, site),
  });
  const delivery = defineDelivery({
    content: content.published,
    settings,
    views: design.views,
    scope,
    bus,
    hooks: extensions.hooks,
    dictionary,
    report,
    modules: { Form: forms.render },
    redirects: {
      match: redirects.match,
      matchQuery: redirects.matchQuery,
      hit: redirects.hit,
    },
    // Менеджер создаётся ниже: полоса понадобится только на запрос, когда он уже есть.
    editBar: (request, page) => manager.editBar(request, page),
    pageViews: stats.view,
    beacon: stats.beacon,
  });
  const review = defineReview({
    db,
    bus,
    clock,
    content,
    design,
    preview: delivery.preview,
    siteLanguage: () => settings().language,
  });
  bus.on<ReviewEvent>(
    'review.change_set_ready',
    (event) =>
      void ((texts, url) =>
        notify.send(
          message({
            topic: 'account',
            title: texts.title,
            text: texts.text(event),
            link: url ? { label: texts.link, url } : null,
          }),
          notify.settings.status().incidents,
          `review:${event.changeSetId}`
        ))(
        _READY[notify.language()],
        settings().siteUrl &&
          `${settings().siteUrl.replace(/\/$/, '')}${MANAGER_PATH}/proposals?set=${event.changeSetId}`
      )
  );
  const diagnostics = defineDiagnostics({
    bus,
    clock,
    facts: siteFacts({
      content,
      site,
      media,
      forms,
      notify,
      design,
      redirects,
    }),
  });

  void (
    options.scaffold &&
    content.isEmpty() &&
    applyScaffold(options.scaffold, {
      content,
      design,
      site,
      forms,
      media,
      extensions,
      redirects,
    })
  );

  const upkeep = defineUpkeep({
    db,
    path: options.databasePath ?? ':memory:',
    without: _SERVER_ONLY,
    beforeCopy: backup.flush,
    clock,
    report,
    version: VERSION,
    repository: REPOSITORY,
    releasesUrl: options.releasesUrl,
    updateCheck: options.updateCheck ?? process.env.CMS_NO_UPDATE_CHECK !== '1',
    tidy: media.cache.sweep,
  });
  [
    ...serverChecks({
      upkeep,
      https: certificates.status,
      site,
      persistent: options.databasePath !== undefined,
    }),
    ...linkedChecks(media),
  ].forEach((_) => void diagnostics.register(_));

  const manager = defineManager({
    content,
    design,
    site,
    identity,
    extensions,
    media,
    preview: delivery.preview,
    replayFrame: delivery.replay,
    backup,
    assistant,
    kit: () =>
      kitFor(settings().language).map((_) => ({
        ..._,
        translations: [KIT, KIT_ENGLISH, KIT_GERMAN].map(
          (kit) => kit.find((entry) => entry.name === _.name)!.source
        ),
      })),
    report,
    notify,
    forms,
    pageCache: delivery.cache,
    upkeep,
    https: certificates.status,
    redirects,
    diagnostics,
    stats,
    review,
    analytics,
    version: VERSION,
    db,
    files: options.managerFiles,
  });

  // Почтовый шлюз — перед сайтом: его адрес перекрывает страницу и переадресацию с тем же адресом.
  // Служебные адреса выше ему недоступны — их не пропускает parseGatewayPath.
  const serve = (
    request: Request,
    client: string,
    server?: ClientSource
  ): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname;
    return _isManager(path)
      ? manager.handle(request, client)
      : path === GOAL_PATH ||
          path === REPLAY_PATH ||
          path === REPLAY_SCRIPT_PATH
        ? stats.handle(request, client, path)
        : path === EVENTS_PATH
          ? analytics.handle(request, client)
          : // Переход — раньше служебных адресов дизайна `/_cms/*`; перехода нет — страница 404 сайта.
            path.startsWith(GO_PREFIX)
            ? Promise.resolve()
                .then(() => analytics.go(request, client))
                .then((_) => _ ?? delivery.notFound(request))
            : path.startsWith(FORMS_PREFIX)
              ? forms.handle(request, client)
              : path === SEARCH_PATH
                ? Promise.resolve(searchHandler.handle(request, client))
                : path.startsWith(PREVIEW_PREFIX)
                  ? review.preview.handle(request, client)
                  : path.startsWith(`${ASSETS_PREFIX}/`)
                    ? design.assets(request)
                    : path.startsWith(MEDIA_PREFIX)
                      ? Promise.resolve(media.handle(request))
                      : notify.gateway.claims(path)
                        ? (server?.timeout?.(request, _GATEWAY_SECONDS),
                          notify.gateway.handle(request, client))
                        : // Файл связанной папки по исходному адресу — раньше страниц и правил, как настоящий
                          // файл перед index.php в .htaccess Evo (ADR 0065); нет файла — дальше страницы.
                          (media.original(request, url) ??
                          delivery.handle(request, client, url));
  };

  return {
    fetch: (request, server) =>
      Promise.resolve()
        .then(content.schedule.runDue)
        .then(undefined, scheduleFailed)
        .then(() =>
          serve(request, server?.requestIP(request)?.address ?? '', server)
        ),
    content,
    design,
    site,
    identity,
    extensions,
    media,
    assistant,
    notify,
    forms,
    upkeep,
    search,
    certificates,
    redirects,
    stats,
    analytics,
    review,
    diagnostics,
    mcp: manager.mcp,
  };
};

// Состояние до восстановления — рядом с файлом базы: site.db → site.before-restore-20261030-120000.db.
const _beforeRestore = (databasePath: string | undefined): string | null =>
  databasePath && databasePath !== ':memory:'
    ? databasePath.replace(
        /(\.db)?$/,
        `.before-restore-${new Date().toISOString().slice(0, 23).replace(/[-:.]/g, '').replace('T', '-')}.db`
      )
    : null;

const _parseArchive = (bytes: Uint8Array): Archive =>
  attempt(
    () => JSON.parse(new TextDecoder().decode(bytes)) as Archive,
    () => fail('backup.invalid', 'The file is neither a .db nor a JSON backup')
  );

// За своим прокси запрос — таким, каким его видел посетитель: протокол и хост из X-Forwarded-*.
const _forwarded = (request: Request): Request =>
  ((url, proto, host) =>
    ((next) => (next === request.url ? request : new Request(next, request)))(
      `${proto === 'https' || proto === 'http' ? proto : url.protocol.slice(0, -1)}://${host && /^[\w.-]+(?::\d+)?$/.test(host) ? host : url.host}${url.pathname}${url.search}`
    ))(
    new URL(request.url),
    request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim(),
    request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  );

// Посетитель — последний адрес в X-Forwarded-For: его дописал сам прокси, остальное мог прислать кто угодно.
const _forwardedClient = (request: Request, fallback: string): string =>
  request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() || fallback;

/**
 * Файл базы — сайт этой или более старой версии: целостность, журнал миграций, схема доводится до текущей
 * прямо в нём. Чужая база SQLite и база более новой версии — отказ (`backup.foreign`, `backup.newer`).
 */
export var prepareSite = (path: string): void =>
  prepareDatabase(path, _BACKUP_SCHEMA);

/** Корень композиции: единственное место, которое знает все контексты. */
export var createApp = (options: AppOptions = {}): App => {
  const db = openDatabase(options.databasePath ?? ':memory:');
  // База из более новой версии — отказ, и файл не остаётся открытым.
  attempt(
    () => migrate(db, _MIGRATIONS),
    (error) => (db.close(), rethrow(error))
  );

  // Копия текущего сайта сохраняется рядом с базой, затем записи заменяются, контексты собираются
  // заново; сеанс того, кто восстанавливал, остаётся, если в копии он тот же человек.
  const restoreFrom = (
    source: string,
    prepared: Promise<unknown>
  ): Promise<RestoreReport> =>
    prepared
      .then(() => {
        // В снимок «до» должны попасть прибавки до последней минуты.
        backup.flush();
        // Пустой базе (переезд на новый сервер) нечего терять — копию «до» не делаем.
        const savedTo =
          parts.content.isEmpty() && parts.identity.users.list().length === 0
            ? null
            : _beforeRestore(options.databasePath);
        void (
          savedTo &&
          (backupDatabase(db, savedTo, REPLAY_TABLES),
          keepNewest(
            savedTo,
            copyPrefix(options.databasePath!, 'before-restore'),
            _KEEP_BEFORE_RESTORE
          ))
        );
        // Копия могла быть сделана до удаления истории человека: отметки удалений переживают восстановление.
        const erasures = parts.analytics.erasures.carry();
        restoreDatabase(
          db,
          source,
          _BACKUP_SCHEMA,
          parts.identity.sessions.onRestore
        );
        statsRecorder.replays.forgetViews();
        clearSearchIndex(db);
        clearAnalyticsPeople(db);
        // В восстановленной базе другие файлы: прежний кэш не нужен, он наберётся заново.
        parts.media.cache.clear();
        recompose();
        parts.analytics.erasures.reapply(erasures);
        return { pages: parts.content.drafts.tree().length, savedTo };
      })
      .finally(() =>
        Bun.file(source)
          .delete()
          .then(undefined, () => undefined)
      );

  const restore = (bytes: Uint8Array): Promise<RestoreReport> =>
    ((source) =>
      restoreFrom(
        source,
        isSqlite(bytes)
          ? Bun.write(source, bytes).then(() => prepareSite(source))
          : Promise.resolve(bytes).then((_) =>
              databaseFromArchive(_parseArchive(_), source, _BACKUP_SCHEMA)
            )
      ))(tempPath());

  const restoreFile = (path: string): Promise<RestoreReport> =>
    restoreFrom(path, Promise.resolve(path).then(prepareSite));

  const backup: Backup = {
    flush: () => (statsRecorder.flush(), refusals.flush()),
    database: () => (backup.flush(), snapshot(db, _SERVER_ONLY)),
    archive: () => (backup.flush(), exportArchive(db, _DERIVED)),
    restore,
    restoreFile,
  };

  // Кэш медиатеки — один на процесс: пересборка контекстов не теряет его состояние.
  const mediaCache = defineMediaCache({
    dir:
      options.mediaCache ?? mediaCacheDir(options.databasePath ?? ':memory:'),
  });
  // Счётчик статистики — тоже один на процесс: соль дня и буфер не теряются при пересборке.
  const statsRecorder = defineStatsRecorder({
    db,
    clock: options.clock ?? (() => new Date()),
  });
  const stopStats = options.background
    ? statsRecorder.start()
    : statsRecorder.flush;
  // Счёт отказов приёмника — тоже один на процесс: пересборка контекстов, которую будит запись другого процесса
  // (cms events import), его не теряет.
  const refusals = defineRefusalTally(db);
  // Нарезка картинок — тоже одна на процесс: два декодирования сразу не уместились бы в память VPS.
  const resize = defineImageResizer();
  // Таймеры расписаний плагинов — одни на процесс: после пересборки задания той же версии идут своим ходом,
  // и запуски одного плагина не идут внахлёст.
  const scheduler = definePluginScheduler(
    options.pluginTimings?.delay ? { delay: options.pluginTimings.delay } : {}
  );
  let parts = _compose(
    db,
    options,
    backup,
    mediaCache,
    statsRecorder,
    resize,
    scheduler,
    refusals
  );
  // Фон — у собранных заново контекстов: восстановление копии останавливает прежний и запускает новый.
  const startBackground = (): (() => void) =>
    options.background
      ? ((notify, forms, upkeep, media, analytics, plugins, warm) => () => (
          notify(),
          forms(),
          upkeep(),
          media(),
          analytics(),
          plugins(),
          clearTimeout(warm)
        ))(
          parts.notify.start(),
          parts.forms.start(),
          parts.upkeep.start(),
          parts.media.start(),
          // Люди строятся фоном пачками: после восстановления копии их таблица пуста.
          parts.analytics.start(),
          // Расписания плагинов — только у сервера: команды CLI их не запускают.
          parts.extensions.start(),
          // Индекс поиска строится вскоре после запуска, а не на первом поиске посетителя.
          setTimeout(
            () =>
              void attempt(parts.search.warm, (error) => console.error(error)),
            1000
          )
        )
      : () => undefined;
  let stopBackground = startBackground();

  const recompose = (): void => {
    stopBackground();
    parts = _compose(
      db,
      { ...options, scaffold: undefined },
      backup,
      mediaCache,
      statsRecorder,
      resize,
      scheduler,
      refusals,
      parts.identity.setup.token()
    );
    stopBackground = startBackground();
    seen = version();
  };

  // В ту же базу пишет другой процесс (cms elements push, cms mcp): SQLite меняет data_version, и
  // контексты собираются заново — иначе виды, плагины и кэш страниц остались бы прежними.
  const dataVersion = db.query<{ data_version: number }, []>(
    'PRAGMA data_version'
  );
  const version = (): number => dataVersion.get()!.data_version;
  let seen = version();
  const follow = (): void =>
    void (
      options.databasePath !== undefined &&
      version() !== seen &&
      recompose()
    );

  // Проверка здоровья — мимо всего остального: без расписания публикаций, сборки контекстов и прокси.
  const health = defineHealth({
    db,
    version: VERSION,
    proxied: options.trustProxy === true,
  });

  return {
    // Запрос без Host (сканеры по HTTP/1.0) — 400 до разбора адреса: см. platform/request-url.ts.
    fetch: withAbsoluteUrl((request, server) =>
      isHealthRequest(request.url)
        ? Promise.resolve(
            health(request, server?.requestIP(request)?.address ?? '')
          )
        : (follow(),
          options.trustProxy
            ? parts.fetch(_forwarded(request), {
                requestIP: () => ({
                  address: _forwardedClient(
                    request,
                    server?.requestIP(request)?.address ?? ''
                  ),
                }),
                // Срок ставится исходному запросу: переписанный по X-Forwarded-* Bun не знает.
                timeout: (_request, seconds) =>
                  server?.timeout?.(request, seconds),
              })
            : parts.fetch(request, server))
    ),
    follow,
    mcp: (message, user, session) => (
      follow(),
      parts.mcp(message, user, session)
    ),
    get content() {
      return parts.content;
    },
    get design() {
      return parts.design;
    },
    get site() {
      return parts.site;
    },
    get identity() {
      return parts.identity;
    },
    get extensions() {
      return parts.extensions;
    },
    get media() {
      return parts.media;
    },
    get assistant() {
      return parts.assistant;
    },
    get notify() {
      return parts.notify;
    },
    get forms() {
      return parts.forms;
    },
    get upkeep() {
      return parts.upkeep;
    },
    get search() {
      return parts.search;
    },
    get certificates() {
      return parts.certificates;
    },
    get redirects() {
      return parts.redirects;
    },
    get stats() {
      return parts.stats;
    },
    get analytics() {
      return parts.analytics;
    },
    get review() {
      return parts.review;
    },
    get diagnostics() {
      return parts.diagnostics;
    },
    backup: (target) => (
      backup.flush(),
      backupDatabase(db, target, _SERVER_ONLY)
    ),
    archive: backup.archive,
    restore,
    restoreFile,
    serverSettings: {
      read: () =>
        readServerSettings(
          parts,
          VERSION,
          (options.clock ?? (() => new Date()))()
        ),
      apply: (settings) =>
        ((report) => (recompose(), report))(
          db.transaction(() => applyServerSettings(parts, settings))()
        ),
    },
    transaction: (run) => db.transaction(run)(),
    close: () => (
      stopBackground(),
      scheduler.stop(),
      stopStats(),
      refusals.flush(),
      db.close()
    ),
  };
};
