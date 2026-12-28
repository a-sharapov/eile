import { rmSync } from 'node:fs';
import { type Archive, tempPath } from '../../../platform/archive.ts';
import {
  type BodyBytes,
  bytesOf,
  readBody,
  spoolBody,
} from '../../../platform/body.ts';
import {
  fieldText,
  type FormPart,
  parseMultipart,
} from '../../../platform/multipart.ts';
import {
  attempt,
  domainError,
  fail,
  isDomainError,
} from '../../../shared/kernel/errors.ts';
import {
  type ManagerLanguage,
  managerLanguageOf,
  textIn,
} from '../../../shared/kernel/manager-language.ts';
import { pipe } from '../../../shared/kernel/pipe.ts';
import {
  errorDetail,
  errorKey,
  type Report,
} from '../../../shared/kernel/report.ts';
import { type AssistantService, isCode } from '../../assistant/index.ts';
import type { HttpsStatus } from '../../certificates/index.ts';
import type {
  Author,
  ContentService,
  CreatePageInput,
  Field,
  FieldValue,
  FieldValues,
  NewField,
  Page,
  PageChanges,
  PageRef,
  PageView,
} from '../../content/index.ts';
import type { PageCacheStats } from '../../delivery/index.ts';
import {
  type DesignService,
  type ElementKind,
  parseScriptBatch,
} from '../../design/index.ts';
import type { DiagnosticsReport } from '../../diagnostics/index.ts';
import type { ExtensionsService } from '../../extensions/index.ts';
import type {
  FormsService,
  Submission,
  SubmissionStatus,
} from '../../forms/index.ts';
import {
  can,
  type IdentityService,
  type Login,
  type Permission,
  type TokenLogin,
  type UserView,
} from '../../identity/index.ts';
import type { MediaService, Upload } from '../../media/index.ts';
import {
  type ChannelKind,
  type Delivery,
  message,
  type NotifyService,
  type NotifyStatus,
} from '../../notify/index.ts';
import type { RedirectsService } from '../../redirects/index.ts';
import type { Review } from '../../review/index.ts';
import type { SiteService, SiteSettings } from '../../site/index.ts';
import type { Stats } from '../../stats/index.ts';
import type { UpkeepService } from '../../upkeep/index.ts';
import type { ActivityLog, PageAction } from '../domain/activity.ts';
import {
  type AppearanceRepository,
  DEFAULT_APPEARANCE,
  parseAppearance,
} from '../domain/appearance.ts';
import { inertType, isHtmlType } from '../domain/content-policy.ts';
import { sanitizeHtml } from '../infrastructure/html-sanitizer.ts';
import type { ToolRequest } from './agent-tools.ts';
import { type AnalyticsApi, analyticsApi } from './analytics-api.ts';
import { replayApi } from './replay-api.ts';
import { API_HEADERS, apiError, json } from './responses.ts';
import { type Operations, reviewApi } from './review-api.ts';
import {
  type AgentKey,
  type AgentSession,
  defineAgentSession,
  defineToolbox,
  type Toolbox,
} from './toolbox.ts';

/** Копия сайта: снимок базы, записи текстом и восстановление — их даёт корень приложения. */
export type SiteBackup = {
  readonly database: () => Promise<Uint8Array>;
  readonly archive: () => Archive;
  readonly restore: (bytes: Uint8Array) => Promise<{
    readonly pages: number;
    readonly savedTo: string | null;
  }>;
  /** Восстановить из временного файла .db; файл после удаляется. */
  readonly restoreFile: (path: string) => Promise<{
    readonly pages: number;
    readonly savedTo: string | null;
  }>;
};

export type ManagerServices = {
  readonly content: ContentService;
  readonly design: DesignService;
  readonly site: SiteService;
  readonly identity: IdentityService;
  readonly extensions: ExtensionsService;
  readonly media: MediaService;
  readonly preview: (
    page: PageView
  ) => Promise<{ body: string; contentType: string }>;
  readonly backup: SiteBackup;
  readonly assistant: AssistantService;
  /** Набор компонентов из бинарника на языке сайта; зависимости — раньше зависящих. */
  readonly kit: () => readonly KitComponent[];
  /** Сообщить о сбое владельцу сайта. */
  readonly report: Report;
  /** Версия программы: менеджер показывает её в меню профиля. */
  readonly version: string;
  readonly notify: NotifyService;
  readonly forms: FormsService;
  /** Кэш страниц сайта: сводка и ручной сброс. */
  readonly pageCache: {
    readonly stats: () => PageCacheStats;
    readonly clear: () => PageCacheStats;
  };
  /** Автокопии по расписанию и проверка обновлений. */
  readonly upkeep: Pick<
    UpkeepService,
    'backups' | 'updates' | 'offsite' | 'database'
  >;
  /** Сертификат HTTPS, если его выпускает сам сервер; null — HTTPS не его забота. */
  readonly https: () => HttpsStatus | null;
  /** Правила переадресации сайта. */
  readonly redirects: RedirectsService;
  /** Статистика посещений: отчёт и настройки счёта. */
  readonly stats: Pick<Stats, 'report' | 'settings' | 'replays'>;
  readonly replayFrame: (path: string) => Promise<string | null>;
  /** Ссылки предпросмотра и проверка правок агентов. */
  readonly review: Review;
  /** Аналитика клиентского пути: настройка, отправители, люди, журнал событий, загрузка файла. */
  readonly analytics: AnalyticsApi;
  /** Диагностика сайта на языке менеджера; `again` — посчитать заново. */
  readonly diagnostics: {
    readonly report: (
      again: boolean,
      language: ManagerLanguage
    ) => DiagnosticsReport;
  };
};

/** Компонент набора: ставится в элементы сайта вместе с тем, что ему нужно. */
export type KitComponent = {
  readonly name: string;
  readonly source: string;
  readonly requires: readonly string[];
  /** Тот же компонент на других языках набора: после смены языка сайта он не «изменён». */
  readonly translations?: readonly string[];
};

/** missing — не установлен, installed — как в наборе, changed — исходник на сайте другой. */
type KitState = 'missing' | 'installed' | 'changed';

type ApiServices = ManagerServices & {
  readonly appearance: AppearanceRepository;
  readonly activity: ActivityLog;
};

/** Агент в запросе: ключ API (null у `cms mcp`) и сеанс или ключ, чьи правки копятся одним набором. */
export type AgentChannel = {
  readonly key: AgentKey | null;
  readonly group: string;
};

export type Context = {
  readonly request: Request;
  /** Адрес посетителя: по нему считаются неудачные входы. */
  readonly client: string;
  readonly params: Readonly<Record<string, string>>;
  readonly user: UserView | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- У каждого маршрута свой формат и проверка входного JSON.
  readonly body: () => Promise<any>;
  /** Тело одним буфером в пределах потолка маршрута; у маршрутов с файлами — единственная копия тела. */
  readonly bytes: () => Promise<Uint8Array>;
  /** Тело во временном файле рядом с кэшем медиатеки, без него — в памяти; после разбора — `close()`. */
  readonly spooled: () => Promise<BodyBytes>;
  /** Запрос агента или скрипта (ключ API, инструмент): HTML от него чистится, как у редактора. */
  readonly agent: boolean;
  /** Ключ API или сеанс MCP; у человека в менеджере и у ассистента в нём — null. */
  readonly channel: AgentChannel | null;
  /** Правки запроса не применяются, а предлагаются на проверку (ADR 0054). */
  readonly reviewed: boolean;
};

export type Handler = (context: Context) => Response | Promise<Response>;

/** public — без входа; user — любой вошедший; иначе нужно право роли. */
export type Access = 'public' | 'user' | Permission;

export type Route = readonly [method: string, pattern: string, Access, Handler];

export var SESSION_COOKIE = 'cms_session';

// По HTTPS cookie — с префиксом __Host-: браузер примет её только с Secure, без Domain и с Path=/,
// поэтому соседний поддомен не подложит свою.
const _cookieName = (request: Request): string =>
  new URL(request.url).protocol === 'https:'
    ? `__Host-${SESSION_COOKIE}`
    : SESSION_COOKIE;

const _SESSION_SECONDS = 30 * 24 * 60 * 60;
const _UNSAFE = ['POST', 'PUT', 'PATCH', 'DELETE'];

// Код DomainError → HTTP-статус по второй части кода (`identity.too_many_attempts`).
const _STATUS: Readonly<Record<string, number>> = {
  invalid_credentials: 401,
  // Ссылка сброса пароля устарела или использована; сброс по почте не настроен.
  reset_invalid: 410,
  reset_unavailable: 409,
  too_many_requests: 429,
  element_in_use: 409,
  element_exists: 409,
  plugin_exists: 409,
  field_exists: 409,
  kit_changed: 409,
  form_exists: 409,
  rule_exists: 409,
  loop: 409,
  chain: 409,
  no_deliveries: 409,
  no_webhook: 409,
  kit_not_found: 404,
  // Уведомления: канал не настроен — конфликт с настройками; канал отказал при проверке — шлюз.
  not_configured: 409,
  no_chats: 409,
  test_failed: 502,
  setup_closed: 403,
  type_not_allowed: 403,
  busy: 429,
  unavailable: 502,
  own_password: 403,
  bad_path: 400,
  too_large: 413,
  invalid_form: 400,
  too_many_attempts: 429,
  // ИИ: не подключён — конфликт с настройками; сбой, недоступность и таймаут — ошибка шлюза.
  not_connected: 409,
  failed: 502,
  unreachable: 502,
  empty: 502,
  timeout: 504,
  // Обслуживание: копия уже делается — конфликт; страница релизов не ответила — шлюз.
  backup_running: 409,
  releases_unavailable: 502,
  // Хранилище копий: не настроено или ключ не тот — конфликт; хранилище отказало — шлюз.
  offsite_not_configured: 409,
  offsite_other_key: 409,
  offsite_denied: 502,
  offsite_no_bucket: 502,
  offsite_unreachable: 502,
  offsite_failed: 502,
  offsite_timeout: 504,
  offsite_not_found: 404,
  no_disk_space: 507,
  // Проверка правок: правку не предложить — запрет; цель правили после предложения — конфликт.
  not_reviewable: 403,
  conflict: 409,
  apply_failed: 409,
  not_open: 409,
  nothing_open: 409,
  page_published: 409,
  page_not_in_set: 409,
  // Файл связанной папки живёт на диске сервера: удалить или заменить его через менеджер нельзя.
  linked_file: 409,
  agent_gone: 409,
  not_agent: 403,
  forbidden: 403,
  settings_restricted: 403,
  // Аналитика: на элемент ссылаются, предел исчерпан, приём выключен, у сайта нет действующего отправителя
  // или он выключен, базовой валюты нет, строка расхода с таким ключом уже есть — конфликт с тем, что уже
  // есть; отправители — только своими маршрутами.
  in_use: 409,
  too_many: 409,
  disabled: 409,
  no_sender: 409,
  sender_inactive: 409,
  no_base_currency: 409,
  spend_exists: 409,
  sender_route: 403,
  // Снять можно только открытое замечание или сбой, вернуть — только снятое.
  check_not_open: 409,
  _: 422,
};

const _KB = 1024;
const _MB = 1024 * _KB;

// Потолок тела запроса. Без входа — крохи (вход, первичная настройка), JSON — 2 МБ; файл медиатеки и
// копия сайта — свои потолки, и только тем, кому этот маршрут разрешён.
const _BODY_LIMIT: Readonly<Record<string, number>> = {
  'POST /media': 32 * _MB,
  'POST /backup': 2048 * _MB,
  // Скрипт сайта — до 2 МиБ, в JSON кавычки и обратные косые черты ещё и экранируются; с ним могут прийти
  // другие куски той же сборки (`scripts`).
  'PUT /elements/:kind/:name': 32 * _MB,
  // Файл событий из менеджера; больше — `cms events import`.
  'POST /analytics/events/import': 16 * _MB,
};

// Большие тела маршрут читает сам — `bytes()` или `spooled()`: `_buffered` держал бы их в памяти трижды.
const _RAW_BODY = new Set([
  'POST /media',
  'POST /backup',
  'POST /analytics/events/import',
]);

const _limitOf = (route: Route): number =>
  _BODY_LIMIT[`${route[0]} ${route[1]}`] ??
  (route[2] === 'public' ? 64 * _KB : 2 * _MB);

const _tooLarge = (limit: number) =>
  domainError('manager.too_large', `Request body is over ${limit} bytes`);

// Счётчик байтов в потоке: ни ложный Content-Length, ни chunked не протащат больше потолка.
const _counting = (limit: number): TransformStream<Uint8Array, Uint8Array> => {
  let size = 0;
  return new TransformStream({
    transform: (chunk, controller) =>
      (size += chunk.byteLength) > limit
        ? controller.error(_tooLarge(limit))
        : controller.enqueue(chunk),
  });
};

/** Тело запроса в памяти — не больше потолка маршрута; читается после проверки прав. */
const _buffered = (request: Request, limit: number): Promise<Request> =>
  Number(request.headers.get('content-length') ?? 0) > limit
    ? Promise.reject(_tooLarge(limit))
    : request.body === null
      ? Promise.resolve(request)
      : new Response(request.body.pipeThrough(_counting(limit)))
          .arrayBuffer()
          .then(
            (body) =>
              new Request(request.url, {
                method: request.method,
                headers: request.headers,
                body,
              })
          );

// Тело — во временный файл рядом с кэшем медиатеки; кэша на диске нет — одним буфером в память.
const _spooled = (
  request: Request,
  limit: number,
  path: string | null
): Promise<BodyBytes> =>
  path === null
    ? readBody(request, limit, () => _tooLarge(limit)).then(bytesOf)
    : spoolBody(request, limit, () => _tooLarge(limit), path);

// Форма загрузки — части тела без копий. В urlencoded файла не бывает: такая форма — «нет файла», как
// у `Request#formData()`; иное тело — не форма.
const _formParts = (body: BodyBytes, type: string): FormPart[] | null =>
  /^\s*application\/x-www-form-urlencoded/i.test(type)
    ? []
    : parseMultipart(body, type);

const _field = (
  body: BodyBytes,
  parts: readonly FormPart[],
  name: string
): string | null =>
  ((part) =>
    part === undefined
      ? null
      : part.filename === null
        ? fieldText(body, part)
        : '')(parts.find((_) => _.name === name));

const _number = (value: string | null): number | null =>
  value === null ? null : Number(value);

// Загрузка в медиатеку: файл читается кусками прямо из тела — из временного файла или из памяти.
const _mediaUpload = (body: BodyBytes, parts: readonly FormPart[]): Upload =>
  ((file) =>
    file === undefined || file.filename === null
      ? fail('media.no_file', 'The form has no file')
      : {
          path: _field(body, parts, 'path') ?? '',
          data: {
            size: file.end - file.start,
            read: (start: number, end: number) =>
              body.read(
                file.start + start,
                file.start + Math.min(end, file.end - file.start)
              ),
          },
          width: _number(_field(body, parts, 'width')),
          height: _number(_field(body, parts, 'height')),
        })(parts.find((_) => _.name === 'file'));

const _API_HEADERS = API_HEADERS;

const _encoder = new TextEncoder();

/** Ответ строками JSON по мере готовности: `send` пишет строку, поток закрывается, когда `run` закончит. */
const _ndjson = (
  run: (send: (line: unknown) => void) => Promise<unknown>
): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start: (controller) =>
        void run((line) =>
          controller.enqueue(_encoder.encode(`${JSON.stringify(line)}\n`))
        ).finally(() => controller.close()),
    }),
    {
      headers: {
        'content-type': 'application/x-ndjson; charset=utf-8',
        ..._API_HEADERS,
      },
    }
  );

const _json = json;

const _error = apiError;

const _statusOf = (code: string): number =>
  code.endsWith('_not_found')
    ? 404
    : (_STATUS[code.slice(code.indexOf('.') + 1)] ?? _STATUS._!);

// Неожиданная ошибка — 500 и сообщение о сбое; перебор пароля — тоже повод знать владельцу.
const _failure =
  (report: Report, request: Request, client: string) =>
  (error: unknown): Response =>
    isDomainError(error)
      ? (void (
          error.code === 'identity.too_many_attempts' &&
          report({
            kind: 'identity.login_throttled',
            severity: 'warning',
            title: {
              en: 'Password guessing on the manager',
              de: 'Passwort-Rateversuche am Manager',
              ru: 'Перебор пароля к менеджеру',
            },
            detail: {
              en: `Too many failed sign-ins${client ? ` from ${client}` : ''}.`,
              de: `Zu viele fehlgeschlagene Anmeldungen${client ? ` von ${client}` : ''}.`,
              ru: `Слишком много неудачных входов${client ? ` с адреса ${client}` : ''}.`,
            },
          })
        ),
        _error(_statusOf(error.code), error.code, error.message, error.at))
      : (console.error(error),
        report({
          kind: 'manager.error',
          severity: 'error',
          title: ((route) => ({
            en: `Manager: error on ${route}`,
            de: `Manager: Fehler bei ${route}`,
            ru: `Менеджер: ошибка на ${route}`,
          }))(`${request.method} ${new URL(request.url).pathname}`),
          detail: errorDetail(error),
          key: errorKey('manager.error', error),
        }),
        _error(500, 'manager.internal', 'Internal Server Error'));

const _cookie = (request: Request, token: string, maxAge: number): string =>
  [
    `${_cookieName(request)}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
    ...(new URL(request.url).protocol === 'https:' ? ['Secure'] : []),
  ].join('; ');

const _signedIn = (request: Request) => (login: Login) =>
  _json(
    200,
    { user: login.user },
    { 'set-cookie': _cookie(request, login.token, _SESSION_SECONDS) }
  );

/** Ключ API из `Authorization: Bearer …`: агенты и скрипты входят им, а не cookie. */
export var bearerToken = (request: Request): string | null =>
  /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ??
  null;

// Ключом API этого не сделать — только войдя в менеджер: утёкший ключ не выпустит новых ключей и токенов
// почтового шлюза, не сменит пароль, не заведёт пользователя и не унесёт копию сайта с хэшами паролей.
const _SESSION_ONLY: ReadonlySet<string> = new Set([
  'GET /tokens',
  'POST /tokens',
  'DELETE /tokens/:id',
  'POST /notify/gateway/tokens',
  'DELETE /notify/gateway/tokens/:id',
  'PUT /session/password',
  'POST /users',
  'PATCH /users/:id',
  'DELETE /users/:id',
  'GET /backup',
  'POST /backup',
  // Секрет хранилища, ключ восстановления и восстановление сайта из хранилища — как копия сайта.
  'PUT /upkeep/offsite',
  'POST /upkeep/offsite/key',
  'POST /upkeep/offsite/restore',
  // Проверку правок агентов не выключить и свои правки не принять тем же ключом, которым они предложены;
  // ссылка предпросмотра выводит черновики наружу — её даёт только человек.
  'PATCH /tokens/:id',
  'PUT /review/settings',
  // Наборы разбирают люди: агенту — только свои, через /review/mine.
  'GET /review/sets',
  'GET /review/sets/:id',
  'GET /review/sets/:id/preview/:page',
  'GET /review/links',
  'POST /review/sets/:id/accept',
  'POST /review/sets/:id/reject',
  'POST /review/links',
  'DELETE /review/links/:id',
  // Аналитика (ADR 0072): включить приём — решение человека, оно требует строки в политике сайта; отправителя
  // и ключ, который подписывает события, создаёт только человек — утёкший ключ API не заведёт своего бота.
  // Базовая валюта — в тех же настройках: её смена выключает все введённые курсы.
  'PUT /analytics/settings',
  'PUT /analytics/senders/:code',
  'POST /analytics/senders/:code/archive',
  'POST /analytics/senders/:code/remove',
  'POST /analytics/senders/:code/keys',
  'DELETE /analytics/senders/:code/keys/:id',
  // Загрузка набора создаёт отправителей, выключает их и меняет роли разом; проба и выгрузка — и ключом.
  'POST /analytics/set',
]);

// Эти настройки меняет только человек в менеджере, не ключ API и не агент (даже администраторский): адрес
// сайта задаёт ссылки сброса пароля в письмах (подменённый увёл бы их на чужой сайт), robots.txt и правила
// ИИ-ботов — выдачу поисковикам, кэш — отдачу страниц, стиль адресов — все адреса сайта разом (ADR 0063).
// Тот же список исключён из полей инструмента update_settings (agent-tools.ts) — здесь он закрыт и для
// прямого запроса ключом.
const _HUMAN_SETTINGS: readonly (keyof SiteSettings)[] = [
  'siteUrl',
  'robots',
  'aiSearch',
  'aiTraining',
  'pagingCanonical',
  'pageCacheMb',
  'urlSuffix',
  'folderSlash',
];

export var sessionToken = (request: Request): string | null =>
  ((cookies) =>
    cookies?.includes(SESSION_COOKIE)
      ? ((prefix) =>
          cookies
            .split(';')
            .map((_) => _.trim())
            .find((_) => _.startsWith(prefix))
            ?.slice(prefix.length) ?? null)(`${_cookieName(request)}=`)
      : null)(request.headers.get('cookie'));

// Битая %-последовательность в пути — ошибка запроса, а не сбой сервера.
const _decoded = (part: string): string =>
  attempt(
    () => decodeURIComponent(part),
    () => fail('manager.bad_path', 'Malformed percent-encoding in the path')
  );

const _match = (
  pattern: string,
  path: string
): Readonly<Record<string, string>> | null => {
  const expected = pattern.split('/');
  const actual = path.split('/');
  const rest = expected.at(-1)?.startsWith('*') ?? false;
  return (
    rest ? actual.length < expected.length : expected.length !== actual.length
  )
    ? null
    : expected.reduce<Record<string, string> | null>(
        (params, part, index) =>
          params === null
            ? null
            : part.startsWith('*')
              ? {
                  ...params,
                  [part.slice(1)]: actual.slice(index).map(_decoded).join('/'),
                }
              : part.startsWith(':')
                ? {
                    ...params,
                    [part.slice(1)]: _decoded(actual[index]!),
                  }
                : part === actual[index]
                  ? params
                  : null,
        {}
      );
};

const _ELEMENT_KINDS = {
  template: 'templates',
  component: 'components',
  script: 'scripts',
} as const;

const _PAGE_ACTIONS = {
  publish: 'publish',
  unpublish: 'unpublish',
  trash: 'trash',
  restore: 'restore',
} as const;

const _LOGGED_ACTIONS: Readonly<Record<string, PageAction>> = {
  publish: 'published',
  unpublish: 'unpublished',
  trash: 'trashed',
  restore: 'restored',
};

const _ACTIVITY_LIMIT = 100;

// Описание компонента набора — его первый комментарий, без метки `@component`.
const _kitDescription = (source: string): string =>
  (/^\s*<!--([\s\S]*?)-->/.exec(source)?.[1] ?? '')
    .replace('@component', '')
    .replace(/\s+/g, ' ')
    .trim();

const _routes = (
  {
    content,
    design,
    site,
    identity,
    extensions,
    media,
    preview,
    appearance,
    activity,
    backup,
    assistant,
    kit,
    notify,
    forms,
    pageCache,
    report,
    upkeep,
    https,
    redirects,
    diagnostics,
    stats,
    replayFrame,
    review,
    analytics,
    version,
  }: ApiServices,
  toolbox: Toolbox
) => {
  const searchOf = (request: Request) => new URL(request.url).searchParams;
  // Сброс пароля по почте — когда почта настроена и задан адрес сайта: ссылка в письме строится от него.
  const resetReady = (): boolean =>
    notify.email.ready() && _originOf(site.settings.get().siteUrl) !== null;
  // Менеджер ставит свой язык первым в Accept-Language: на нём сервер и собирает тексты для него.
  const languageOf = (request: Request): ManagerLanguage =>
    managerLanguageOf(request.headers.get('accept-language'));

  // Фильтры списка заявок из адреса: форма, статус, непрочитанные, поиск, «раньше этой».
  const inboxQuery = (request: Request, limit: number) =>
    ((params) => ({
      form: params.get('form') || undefined,
      status: (params.get('status') || undefined) as
        SubmissionStatus | undefined,
      unread: params.get('unread') === '1',
      text: params.get('q')?.trim() || undefined,
      before: Number(params.get('before')) || undefined,
      limit,
    }))(searchOf(request));

  // Строка списка: превью — первые непустые значения, без снимка целиком; скрытое поле — только с подписями.
  const rowOf = (submission: Submission) => ({
    id: submission.id,
    form: submission.form,
    formTitle: submission.formTitle,
    status: submission.status,
    read: submission.readAt !== null,
    createdAt: submission.createdAt,
    preview: submission.values
      .filter((_) => (_.kind !== 'hidden' || _.raw !== undefined) && _.value)
      .slice(0, 3)
      .map((_) => _.value)
      .join(' · ')
      .slice(0, 200),
  });

  const deliveryOf = (delivery: Delivery) => ({
    id: delivery.id,
    channel: delivery.channel,
    recipient: delivery.recipient,
    status: delivery.status,
    attempts: delivery.attempts,
    lastError: delivery.lastError,
    sentAt: delivery.sentAt,
  });

  // Почтовый шлюз в менеджере: ещё последние запросы и опубликованная страница, которую его адрес перекрывает.
  const notifyView = (status: NotifyStatus) => ({
    ...status,
    gateway: {
      ...status.gateway,
      recent: notify.gateway.recent(),
      shadows: ((page) => page && { id: page.id, title: page.title })(
        content.published.locate(status.gateway.path.slice(0, -1))
      ),
    },
  });

  // Значение посетителя, которое начинается с = + - @ или табуляции, Excel счёл бы формулой: перед ним
  // апостроф, и ячейка остаётся текстом.
  const _cell = (raw: string): string =>
    ((value) =>
      /[";\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value)(
      /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
    );

  // CSV для Excel: точка с запятой, BOM — кириллица открывается сразу.
  const csvOf = (
    items: readonly Submission[],
    language: ManagerLanguage
  ): string =>
    ((labels, head) =>
      `\uFEFF${[
        [...head.slice(0, 4), ...labels, ...head.slice(4)],
        ...items.map((item) => [
          String(item.id),
          item.createdAt,
          item.formTitle,
          item.status,
          ...labels.map(
            (label) => item.values.find((_) => _.label === label)?.value ?? ''
          ),
          item.context.url,
          new URLSearchParams(item.context.utm).toString(),
          item.ip,
        ]),
      ]
        .map((row) => row.map(_cell).join(';'))
        .join('\r\n')}\r\n`)(
      [...new Set(items.flatMap((_) => _.values.map((value) => value.label)))],
      _CSV_HEAD[language]
    );

  const kitState = (entry: KitComponent): KitState =>
    ((element) =>
      element === null
        ? 'missing'
        : [entry.source, ...(entry.translations ?? [])].includes(element.source)
          ? 'installed'
          : 'changed')(design.elements.get('component', entry.name));

  // Компонент и то, без чего он не работает; зависимости — первыми, каждая один раз.
  const kitClosure = (name: string): KitComponent[] =>
    ((entry) =>
      entry
        ? [
            ...new Map(
              [...entry.requires.flatMap(kitClosure), entry].map((_) => [
                _.name,
                _,
              ])
            ).values(),
          ]
        : fail('manager.kit_not_found', `No kit component "${name}"`))(
      kit().find((_) => _.name === name)
    );

  // Свой исходник на сайте заменяется только по явной просьбе; зависимости, что уже есть, не трогаем.
  const installKit = (name: string, replace: boolean): string[] =>
    ((closure) => {
      const target = closure.at(-1)!;
      const conflict = kitState(target) === 'changed' && !replace;
      const steps = closure.filter(
        (_) =>
          kitState(_) === 'missing' ||
          (_ === target && kitState(_) === 'changed')
      );
      return conflict
        ? fail(
            'manager.kit_changed',
            `Component "${name}" was changed on the site`
          )
        : (steps.forEach((_) => void design.components.save(_.name, _.source)),
          steps.map((_) => _.name));
    })(kitClosure(name));

  // Имя файла копии: название сайта и момент — «Мой сайт 2026-10-30 1205.db»; латиницей — запасное.
  const backupFile = (extension: string): string =>
    ((stamp) =>
      `attachment; filename="site-${stamp.replace(' ', '-')}.${extension}"; filename*=UTF-8''${encodeURIComponent(
        `${site.settings.get().name || 'site'} ${stamp}.${extension}`
      )}`)(
      new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '')
    );

  const richFields = (): ReadonlySet<string> =>
    new Set(
      content.fields
        .list()
        .filter((_) => _.type === 'richtext')
        .map((_) => _.name)
    );

  const cleanFields = (values: FieldValues): FieldValues =>
    ((rich) =>
      Object.fromEntries(
        Object.entries(values).map(({ 0: name, 1: value }) => [
          name,
          rich.has(name) && typeof value === 'string'
            ? sanitizeHtml(value)
            : value,
        ])
      ))(richFields());

  // Право писать любой HTML — у человека с правом на код. Агенту и ключу API — нет, даже администраторскому:
  // хитро составленная заявка или текст страницы не вставят через агента скрипт на сайт (ADR 0034).
  const codeAllowed = ({ user, agent }: Pick<Context, 'user' | 'agent'>) =>
    !agent && user !== null && can(user.role, 'design.edit');

  // Без права на код (domain/content-policy.ts): HTML страницы, анонса и полей чистится, а типы, которые
  // браузер исполняет, не выбрать и не править. Сменил тип на HTML — чистится и прежний текст страницы.
  const guardPage = <T extends PageChanges & { fields?: FieldValues }>(
    code: boolean,
    current: { contentType: string; content: string } | null,
    input: T
  ): T =>
    code
      ? input
      : ((type) =>
          !inertType(type) &&
          (input.contentType !== undefined || input.content !== undefined)
            ? fail(
                'manager.type_not_allowed',
                `Content type ${type} needs the design permission`
              )
            : {
                ...input,
                ...(typeof input.introText === 'string' && {
                  introText: sanitizeHtml(input.introText),
                }),
                ...(isHtmlType(type) &&
                  (typeof input.content === 'string' ||
                    (current !== null && !isHtmlType(current.contentType))) && {
                    content: sanitizeHtml(
                      String(input.content ?? current?.content ?? '')
                    ),
                  }),
                ...(input.fields && { fields: cleanFields(input.fields) }),
              })(
          String(input.contentType ?? current?.contentType ?? 'text/html')
        );

  // Генерация тратит ключ владельца: у каждого не больше двух запросов разом и 120 в час.
  const generating = new Map<number, { running: number; recent: number[] }>();
  const _HOUR = 3_600_000;

  const withQuota = <T>(userId: number, run: () => Promise<T>): Promise<T> => {
    const now = Date.now();
    const slot = generating.get(userId) ?? { running: 0, recent: [] };
    const recent = slot.recent.filter((_) => now - _ < _HOUR);
    return slot.running >= 2 || recent.length >= 120
      ? Promise.reject(
          domainError('assistant.busy', 'Too many AI requests, wait a little')
        )
      : (generating.set(userId, {
          running: slot.running + 1,
          recent: [...recent, now],
        }),
        run().finally(
          () =>
            void ((current) =>
              current &&
              generating.set(userId, {
                ...current,
                running: current.running - 1,
              }))(generating.get(userId))
        ));
  };

  // Подробность сбоя ИИ (ответ стороннего сервиса) видит администратор в «Проверить»; остальным — общее.
  const _AI_FAILURES = [
    'assistant.failed',
    'assistant.unreachable',
    'assistant.empty',
  ];

  const aiFailure =
    (user: UserView) =>
    (error: unknown): never => {
      throw !can(user.role, 'site.edit') &&
        isDomainError(error) &&
        _AI_FAILURES.includes(error.code)
        ? (console.error(error),
          domainError('assistant.unavailable', 'The AI service failed'))
        : error;
    };

  // Сбой ИИ в потоке разговора — строкой {error}, как в JSON-ответе: подробность — только администратору.
  const aiError =
    (user: UserView) =>
    (error: unknown): { readonly code: string; readonly message: string } =>
      attempt(
        () => aiFailure(user)(error),
        (shown) =>
          isDomainError(shown)
            ? { code: shown.code, message: shown.message }
            : (console.error(shown),
              { code: 'manager.internal', message: 'Internal Server Error' })
      );

  // Удачная правка страницы попадает в журнал «Обзора». id новой страницы или копии — из ответа.
  const logged =
    (action: (context: Context) => PageAction | undefined, handler: Handler) =>
    (context: Context): Promise<Response> =>
      Promise.resolve(context)
        .then(handler)
        .then((response) =>
          ((done) =>
            done
              ? (response.status === 201
                  ? response
                      .clone()
                      .json()
                      .then((_) => (_ as { id: number }).id)
                  : Promise.resolve(Number(context.params.id))
                ).then(
                  (pageId) => (
                    activity.record({
                      pageId,
                      action: done,
                      userId: context.user!.id,
                      userName: context.user!.name,
                      at: new Date().toISOString(),
                    }),
                    response
                  )
                )
              : response)(response.ok ? action(context) : undefined)
        );

  const appearanceOf = (userId: number) =>
    appearance.get(userId) ?? DEFAULT_APPEARANCE;

  // Автор правки для истории страницы: имя — на момент правки, как в журнале.
  const authorOf = (user: UserView): Author => ({
    id: user.id,
    name: user.name,
  });

  const fieldsOf = (template: string) =>
    content.fields.list().filter((_) => _.templates.includes(template));

  // Наследуемое поле без своего значения берёт его у ближайшего предка, у которого оно задано.
  const ancestorValue = (
    id: number | null,
    name: string
  ): { value: FieldValue; from: { id: number; title: string } } | null =>
    id === null
      ? null
      : ((parent: Page) =>
          parent.fields[name] === undefined
            ? ancestorValue(parent.parentId, name)
            : {
                value: parent.fields[name]!,
                from: { id: parent.id, title: parent.title },
              })(content.drafts.page(id));

  // Что подставится в пустое наследуемое поле — редактор видит значение и раздел, откуда оно.
  const inheritedOf = (page: Page, fields: readonly Field[]) =>
    Object.fromEntries(
      fields
        .filter((_) => _.inherit && page.fields[_.name] === undefined)
        .map((_) => [_.name, ancestorValue(page.parentId, _.name)] as const)
        .filter((_) => _[1] !== null)
    );

  const pageDetails = (id: number) => {
    const page = content.drafts.page(id);
    const fields = fieldsOf(page.template);
    return {
      page,
      view: content.drafts.view(id),
      fields,
      inherited: inheritedOf(page, fields),
      oldPaths: content.pages.oldPaths(id),
      translations: content.drafts.translations(id),
    };
  };

  const elementSet = (kind: string) =>
    Object.hasOwn(_ELEMENT_KINDS, kind)
      ? design[_ELEMENT_KINDS[kind as ElementKind]]
      : null;

  const elementKind = (raw: string | undefined): ElementKind =>
    Object.hasOwn(_ELEMENT_KINDS, raw ?? '')
      ? (raw as ElementKind)
      : fail('design.element_not_found', `Unknown kind "${raw}"`);

  // If-None-Match: * — «только создать»: новый элемент с занятым именем не затрёт существующий.
  const createOnly = (request: Request): boolean =>
    request.headers.get('if-none-match') === '*';

  const refuseExisting = (
    request: Request,
    exists: boolean,
    code: string,
    name: string
  ): void =>
    void (
      createOnly(request) &&
      exists &&
      fail(code, `"${name}" already exists`)
    );

  // Где элемент используется: страницы (шаблон или тег в тексте) и элементы, которые его импортируют
  // или подключают скрипт вызовом script('name').
  const pagesOf: Readonly<Record<ElementKind, (name: string) => PageRef[]>> = {
    template: (_) => content.usage.template(_),
    component: (_) => content.usage.component(_),
    script: () => [],
  };

  const elementUsage = (kind: ElementKind, name: string) => ({
    pages: pagesOf[kind](name),
    elements: kind === 'template' ? [] : design.elements.importers(name, kind),
  });

  // Правки страниц и элементов: их зовут маршруты и принятие предложений агента (ADR 0054).
  const ops: Operations = {
    createPage: (actor, input, reserved) =>
      content.pages.create(
        guardPage(codeAllowed(actor), null, input),
        reserved
      ),
    editPage: (actor, id, changes) =>
      content.pages.edit(
        id,
        guardPage(codeAllowed(actor), content.drafts.page(id), changes),
        authorOf(actor.user!)
      ),
    setFields: (actor, id, values) =>
      content.pages.setFields(
        id,
        codeAllowed(actor) ? values : cleanFields(values),
        authorOf(actor.user!)
      ),
    movePage: (id, parentId) => content.pages.move(id, parentId),
    pageAction: (id, action) => content.pages[action](id),
    saveElement: (kind, name, source, batch) =>
      design[_ELEMENT_KINDS[kind]].save(name, source, batch),
    guardPage,
    cleanFields,
  };

  const reviewing = reviewApi({
    review,
    content,
    design,
    identity,
    media,
    activity,
    ops,
  });

  const routes: readonly Route[] = [
    [
      'GET',
      '/session',
      'public',
      ({ user }) =>
        _json(200, {
          user,
          setup: identity.setup.token() !== null,
          appearance: user ? appearanceOf(user.id) : null,
          // Подключён ли ИИ: у полей появляется «Сгенерировать с ИИ». Адрес и ключ — только в настройках.
          ai: user !== null && assistant.connection.status().connected,
          // Модель видит картинки: описанию картинки не нужно «ИИ её не видит».
          aiVision: user !== null && assistant.connection.status().vision,
          // Название сайта видно и до входа: экран входа говорит, куда входишь (оно и так на сайте).
          site: ((settings) => ({
            name: settings.name,
            url: settings.siteUrl,
          }))(site.settings.get()),
          version,
          // «Забыли пароль?» — только когда письмо есть чем отправить.
          passwordReset: resetReady(),
          // Новая версия программы — только тем, кто ведёт сайт: им её и ставить.
          update:
            user && can(user.role, 'site.edit')
              ? upkeep.updates.latest()
              : null,
        }),
    ],
    [
      'POST',
      '/session',
      'public',
      ({ request, body, client }) =>
        body()
          .then((_) =>
            identity.login(
              String(_.email ?? ''),
              String(_.password ?? ''),
              client
            )
          )
          .then(_signedIn(request)),
    ],
    [
      'PUT',
      '/session/password',
      'user',
      ({ request, body, user, client }) =>
        body()
          .then((_) =>
            identity.account.changePassword(
              user!.id,
              String(_.current ?? ''),
              String(_.password ?? ''),
              client
            )
          )
          .then(_signedIn(request)),
    ],
    [
      'DELETE',
      '/session',
      'public',
      ({ request }) => {
        const token = sessionToken(request);
        void (token && identity.logout(token));
        return _json(
          200,
          { user: null },
          { 'set-cookie': _cookie(request, '', 0) }
        );
      },
    ],
    // Сброс пароля: ответ одинаковый, есть такая почта или нет; письмо уходит в фоне, чтобы и время
    // ответа ничего не выдавало. Ссылка — только в письме: ни в очереди, ни в журнале её нет.
    [
      'POST',
      '/password/forgot',
      'public',
      ({ request, body, client }) =>
        body().then((_) =>
          resetReady()
            ? ((link) => (
                void (
                  link &&
                  notify.email
                    .send(
                      link.user.email,
                      _resetLetter(
                        languageOf(request),
                        link.user.name,
                        _managerLink(
                          request,
                          _originOf(site.settings.get().siteUrl)!,
                          `reset?token=${link.token}`
                        )
                      )
                    )
                    .then(undefined, (error) =>
                      report({
                        kind: 'identity.reset_mail_failed',
                        severity: 'warning',
                        title: {
                          en: 'The password reset email was not sent',
                          de: 'Die E-Mail zum Zurücksetzen des Passworts wurde nicht gesendet',
                          ru: 'Не ушло письмо для сброса пароля',
                        },
                        detail: errorDetail(error),
                        key: errorKey('identity.reset_mail_failed', error),
                      })
                    )
                ),
                _json(202, {})
              ))(identity.recovery.request(String(_.email ?? ''), client))
            : fail(
                'manager.reset_unavailable',
                'Password reset by email is not configured'
              )
        ),
    ],
    [
      'POST',
      '/password/check',
      'public',
      ({ body }) =>
        body().then((_) =>
          _json(200, { valid: identity.recovery.check(String(_.token ?? '')) })
        ),
    ],
    [
      'POST',
      '/password/reset',
      'public',
      ({ body }) =>
        body()
          .then((_) =>
            identity.recovery.reset(
              String(_.token ?? ''),
              String(_.password ?? '')
            )
          )
          // Почта — тому, у кого ссылка из её же ящика: вход откроется с ней.
          .then((user) => _json(200, { email: user.email })),
    ],
    [
      'POST',
      '/setup',
      'public',
      ({ request, body }) =>
        body()
          .then((_) =>
            identity.setup.complete(String(_.token ?? ''), {
              email: String(_.email ?? ''),
              name: _.name,
              password: String(_.password ?? ''),
            })
          )
          .then(_signedIn(request)),
    ],
    [
      'PUT',
      '/appearance',
      'user',
      ({ user, body }) =>
        body().then((_) => {
          // Что не прислали — остаётся прежним: язык меняется из меню, не трогая цвета.
          const next = parseAppearance({
            ...appearanceOf(user!.id),
            ...(_ ?? {}),
          });
          appearance.save(user!.id, next);
          return _json(200, next);
        }),
    ],
    [
      'GET',
      '/pages',
      'content.edit',
      // Язык узла — уже с языком сайта: по нему менеджер собирает адрес из заголовка, как сервер.
      () =>
        ((language) =>
          _json(
            200,
            content.drafts
              .tree()
              .map((_) => ({ ..._, language: _.language || language }))
          ))(site.settings.get().language),
    ],
    [
      'GET',
      '/assistant',
      'site.edit',
      () => _json(200, assistant.connection.status()),
    ],
    [
      'PUT',
      '/assistant',
      'site.edit',
      ({ body }) =>
        body().then((_) => _json(200, assistant.connection.save(_ ?? {}))),
    ],
    [
      'DELETE',
      '/assistant',
      'site.edit',
      () => (assistant.connection.remove(), _json(200, {})),
    ],
    [
      'POST',
      '/assistant/test',
      'site.edit',
      () => assistant.connection.test().then((reply) => _json(200, { reply })),
    ],
    [
      'POST',
      '/assistant/generate',
      'content.edit',
      ({ user, body }) =>
        body().then(
          (_: { target?: Record<string, unknown>; request?: unknown }) =>
            // Код шаблонов, компонентов и плагинов генерирует тот, кому можно его править.
            isCode(assistant.target(_.target ?? {}).kind) &&
            !can(user!.role, 'design.edit')
              ? _error(403, 'identity.forbidden', 'Not allowed for your role')
              : withQuota(user!.id, () =>
                  assistant.generate(_.target ?? {}, _.request)
                )
                  .then((text) => _json(200, { text }))
                  .then(undefined, aiFailure(user!))
        ),
    ],
    [
      // Разговор с агентом: шаги идут строками NDJSON по мере работы, последняя — ответ или ошибка.
      'POST',
      '/assistant/agent',
      'content.edit',
      ({ user, body, request }) =>
        body().then((_: { messages?: unknown; place?: unknown }) =>
          // Ассистента ведёт человек в менеджере: его правки применяются сразу, проверка — для MCP и ключей.
          _ndjson(
            (send, session = defineAgentSession({ channel: 'assistant' })) =>
              withQuota(user!.id, () =>
                assistant.agent({
                  turns: _.messages,
                  user: { name: user!.name, role: user!.role },
                  language: languageOf(request),
                  place: typeof _.place === 'string' ? _.place : '',
                  tools: {
                    specs: toolbox.list(user!).map((tool) => ({
                      name: tool.name,
                      description: tool.description,
                      parameters: tool.input,
                    })),
                    execute: (name, args) =>
                      ((tool) =>
                        tool
                          ? toolbox.run(user!, tool, args, session)
                          : Promise.resolve({
                              text: `Unknown tool "${name}"`,
                              ok: false,
                            }))(toolbox.find(name)),
                  },
                  onStep: (step) => send({ step }),
                })
              ).then(
                (reply) => send({ reply }),
                (error) => send({ error: aiError(user!)(error) })
              )
          )
        ),
    ],
    [
      'GET',
      '/backup',
      'site.edit',
      ({ request }) =>
        new URL(request.url).searchParams.get('format') === 'json'
          ? new Response(JSON.stringify(backup.archive(), null, 2), {
              headers: {
                'content-type': 'application/json; charset=utf-8',
                'content-disposition': backupFile('json'),
                'cache-control': 'no-store',
              },
            })
          : backup.database().then(
              (bytes) =>
                new Response(bytes, {
                  headers: {
                    'content-type': 'application/vnd.sqlite3',
                    'content-disposition': backupFile('db'),
                    'cache-control': 'no-store',
                  },
                })
            ),
    ],
    [
      'POST',
      '/backup',
      'site.edit',
      ({ bytes }) =>
        bytes()
          .then(backup.restore)
          .then((_) => _json(200, _)),
    ],
    [
      'GET',
      '/activity',
      'content.edit',
      ({ request }) =>
        _json(
          200,
          activity.recent(
            Math.min(
              Number(new URL(request.url).searchParams.get('limit')) || 20,
              _ACTIVITY_LIMIT
            )
          )
        ),
    ],
    [
      // Журнал целиком, страницами: правки от offset и сколько их всего (журнал хранит последнюю тысячу).
      'GET',
      '/activity/page',
      'content.edit',
      ({ request }) =>
        ((params) =>
          _json(200, {
            items: activity.page(
              Math.max(Number(params.get('offset')) || 0, 0),
              Math.min(Math.max(Number(params.get('limit')) || 50, 1), 200)
            ),
            total: activity.count(),
          }))(new URL(request.url).searchParams),
    ],
    [
      'POST',
      '/pages',
      'content.edit',
      logged(
        () => 'created',
        ({ user, body, agent }) =>
          body().then((_: CreatePageInput) =>
            _json(201, { id: ops.createPage({ user, agent }, _) })
          )
      ),
    ],
    [
      'GET',
      '/pages/:id',
      'content.edit',
      ({ params }) => _json(200, pageDetails(Number(params.id))),
    ],
    [
      'PATCH',
      '/pages/:id',
      'content.edit',
      logged(
        () => 'edited',
        ({ params, user, body, agent }) =>
          body().then((_: PageChanges) =>
            _json(
              200,
              pageDetails(ops.editPage({ user, agent }, Number(params.id), _))
            )
          )
      ),
    ],
    [
      'PUT',
      '/pages/:id/fields',
      'content.edit',
      logged(
        () => 'edited',
        ({ params, user, body, agent }) =>
          body().then((_: FieldValues) =>
            _json(
              200,
              pageDetails(ops.setFields({ user, agent }, Number(params.id), _))
            )
          )
      ),
    ],
    [
      'POST',
      '/pages/:id/move',
      'content.edit',
      logged(
        () => 'moved',
        ({ params, body }) =>
          body().then((_: { parentId: number | null }) =>
            _json(
              200,
              pageDetails(ops.movePage(Number(params.id), _.parentId ?? null))
            )
          )
      ),
    ],
    [
      'GET',
      '/pages/:id/revisions',
      'content.edit',
      ({ params }) => _json(200, content.revisions.list(Number(params.id))),
    ],
    [
      'GET',
      '/pages/:id/revisions/:revision',
      'content.edit',
      ({ params }) =>
        _json(
          200,
          content.revisions.get(Number(params.id), Number(params.revision))
        ),
    ],
    [
      // Возврат — та же правка: у кого нет права на код, тому HTML версии чистится, как при сохранении.
      'POST',
      '/pages/:id/revisions/:revision/restore',
      'content.edit',
      logged(
        () => 'edited',
        ({ params, user, agent }) =>
          _json(
            200,
            pageDetails(
              content.revisions.restore(
                Number(params.id),
                Number(params.revision),
                {
                  author: authorOf(user!),
                  prepare: (input) =>
                    (({ fields = {}, ...changes }) => ({ changes, fields }))(
                      guardPage(
                        codeAllowed({ user, agent }),
                        content.drafts.page(Number(params.id)),
                        {
                          ...input.changes,
                          fields: input.fields,
                        }
                      )
                    ),
                }
              )
            )
          )
      ),
    ],
    [
      'DELETE',
      '/pages/:id/old-paths',
      'content.edit',
      ({ params, body }) =>
        body().then((_: { path?: string }) =>
          content.pages.movedFrom(String(_.path ?? '')) === Number(params.id)
            ? (content.pages.forgetOldPath(String(_.path ?? '')),
              _json(200, pageDetails(Number(params.id))))
            : _error(
                404,
                'content.old_path_not_found',
                'This page has no such old path'
              )
        ),
    ],
    [
      'POST',
      '/pages/:id/duplicate',
      'content.edit',
      logged(
        () => 'duplicated',
        ({ params, body }) =>
          body().then((_: { title?: string } | null) =>
            _json(201, {
              id: content.pages.duplicate(Number(params.id), _?.title),
            })
          )
      ),
    ],
    [
      'POST',
      '/pages/:id/place',
      'content.edit',
      logged(
        () => 'moved',
        ({ params, body }) =>
          body().then((_: { parentId: number | null; index: number }) =>
            _json(
              200,
              pageDetails(
                content.pages.place(
                  Number(params.id),
                  _.parentId ?? null,
                  Number(_.index)
                )
              )
            )
          )
      ),
    ],
    [
      'POST',
      '/pages/:id/:action',
      'content.edit',
      logged(
        ({ params }) => _LOGGED_ACTIONS[params.action ?? ''],
        ({ params }) => {
          const action =
            _PAGE_ACTIONS[params.action as keyof typeof _PAGE_ACTIONS];
          return action
            ? _json(200, pageDetails(ops.pageAction(Number(params.id), action)))
            : _error(
                404,
                'manager.not_found',
                `Unknown action "${params.action}"`
              );
        }
      ),
    ],
    [
      'GET',
      '/pages/:id/preview',
      'content.edit',
      ({ params }) => {
        const view = content.drafts.view(Number(params.id));
        return view
          ? preview(view).then(
              (_) =>
                new Response(_.body, {
                  headers: {
                    'content-type': _.contentType,
                    'x-content-type-options': 'nosniff',
                    // Песочница без allow-same-origin: скрипт черновика живёт в чужом, пустом origin —
                    // без cookie менеджера и без доступа к его API.
                    'content-security-policy':
                      'sandbox allow-scripts allow-popups allow-forms',
                  },
                })
            )
          : _error(
              404,
              'content.page_not_found',
              `Page ${params.id} not found`
            );
      },
    ],
    [
      'DELETE',
      '/trash',
      'content.purge',
      () => _json(200, { removed: content.trash.empty() }),
    ],
    [
      'GET',
      '/templates',
      'content.edit',
      () =>
        _json(
          200,
          design.elements
            .list()
            .filter((_) => _.kind === 'template')
            .map((_) => _.name)
        ),
    ],
    [
      'GET',
      '/templates/:name/fields',
      'content.edit',
      ({ params }) => _json(200, fieldsOf(params.name!)),
    ],
    [
      'GET',
      '/components',
      'content.edit',
      () => _json(200, design.components.catalog()),
    ],
    [
      'GET',
      '/elements',
      'design.edit',
      () => _json(200, design.elements.list()),
    ],
    [
      'GET',
      '/inbox/summary',
      'inbox.read',
      () =>
        _json(200, {
          ...forms.inbox.stats(),
          latest: forms.inbox.list({ limit: 5 }).map(rowOf),
        }),
    ],
    [
      'GET',
      '/inbox',
      'inbox.read',
      ({ request }) =>
        _json(200, forms.inbox.list(inboxQuery(request, 50)).map(rowOf)),
    ],
    [
      // Страница входящих с номером: заявки от offset и сколько их всего под фильтром — для пейджера.
      'GET',
      '/inbox/page',
      'inbox.read',
      ({ request }) =>
        ((params) =>
          ((query) =>
            _json(200, {
              items: forms.inbox.list(query).map(rowOf),
              total: forms.inbox.count(query),
            }))({
            ...inboxQuery(
              request,
              Math.min(Math.max(Number(params.get('limit')) || 50, 1), 200)
            ),
            before: undefined,
            offset: Math.max(Number(params.get('offset')) || 0, 0),
          }))(searchOf(request)),
    ],
    [
      'GET',
      '/inbox.csv',
      'inbox.read',
      ({ request }) =>
        new Response(
          csvOf(
            forms.inbox.list(inboxQuery(request, 10_000)),
            managerLanguageOf(searchOf(request).get('lang'))
          ),
          {
            headers: {
              'content-type': 'text/csv; charset=utf-8',
              'content-disposition': `attachment; filename="submissions-${new Date().toISOString().slice(0, 10)}.csv"`,
              'cache-control': 'no-store',
            },
          }
        ),
    ],
    [
      'GET',
      '/inbox/:id',
      'inbox.read',
      ({ params, user }) =>
        ((submission) =>
          _json(200, {
            ...submission,
            deliveries: notify.outbox
              .bySource(`submission:${submission.id}`)
              .map(deliveryOf),
            // Письмо отправителю — отдельно: «отправить ещё раз» уведомлений его не повторяет.
            confirmations: notify.outbox
              .bySource(`confirmation:${submission.id}`)
              .map(deliveryOf),
            webhook: ((delivery) =>
              delivery && {
                url: delivery.url,
                status: delivery.status,
                attempts: delivery.attempts,
                lastError: delivery.lastError,
                deliveredAt: delivery.deliveredAt,
              })(forms.webhooks.of(submission.id)),
            files: forms.inbox.files(submission.id),
          }))(forms.inbox.open(Number(params.id), user!.id)),
    ],
    [
      'GET',
      '/inbox/:id/files/:file',
      'inbox.read',
      // Файл посетителя — только скачиванием и как набор байтов: ни HTML, ни SVG не откроются на адресе
      // менеджера.
      ({ params }) =>
        ((file) =>
          new Response(file.bytes, {
            headers: {
              'content-type': 'application/octet-stream',
              'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
              'content-security-policy': "default-src 'none'; sandbox",
              'x-content-type-options': 'nosniff',
              'cache-control': 'private, no-store',
            },
          }))(forms.inbox.file(Number(params.id), Number(params.file))),
    ],
    [
      'PATCH',
      '/inbox/:id',
      'inbox.read',
      ({ params, body }) =>
        body().then((_) =>
          _json(200, forms.inbox.change(Number(params.id), _ ?? {}))
        ),
    ],
    [
      'DELETE',
      '/inbox/:id',
      'inbox.delete',
      ({ params }) => (forms.inbox.remove(Number(params.id)), _json(200, {})),
    ],
    [
      'POST',
      '/inbox/:id/resend',
      // Повтор отправки — не чтение: редактор видит заявки, но заново слать доставки может администратор.
      'inbox.delete',
      ({ params }) =>
        ((deliveries) =>
          deliveries.length === 0
            ? _error(409, 'forms.no_deliveries', 'Nothing was sent for it')
            : (deliveries.forEach((_) => void notify.outbox.retry(_.id)),
              _json(200, { resent: deliveries.length })))(
          notify.outbox.bySource(`submission:${Number(params.id)}`)
        ),
    ],
    [
      'POST',
      '/inbox/:id/webhook',
      // Повторный вызов вебхука — тоже администратору, не всякому, кто читает заявки.
      'inbox.delete',
      ({ params }) => (
        forms.webhooks.retry(Number(params.id)),
        _json(200, { resent: 1 })
      ),
    ],
    ['GET', '/forms', 'inbox.read', () => _json(200, forms.forms.list())],
    [
      'GET',
      '/forms/sources',
      'forms.edit',
      () =>
        _json(200, {
          sources: forms.forms.sources,
          fields: content.fields.list().map((_) => _.name),
        }),
    ],
    [
      'POST',
      '/forms/fields',
      'forms.edit',
      ({ body }) =>
        body().then((_: { source?: unknown }) =>
          _json(200, forms.forms.fieldsOf(String(_?.source ?? '')))
        ),
    ],
    [
      'POST',
      '/forms/preview',
      'forms.edit',
      ({ body }) =>
        body().then((_) =>
          ((rendered) =>
            new Response(
              `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${rendered.head}<style>body{margin:1.5rem;font:16px/1.5 system-ui,sans-serif;color:#1d2430}</style></head><body>${rendered.body}</body></html>`,
              {
                headers: {
                  'content-type': 'text/html; charset=utf-8',
                  'x-content-type-options': 'nosniff',
                  // Предпросмотр без скриптов и без origin менеджера.
                  'content-security-policy': 'sandbox',
                  'cache-control': 'no-store',
                },
              }
            ))(forms.forms.preview(_ ?? {}))
        ),
    ],
    [
      'GET',
      '/forms/:name',
      'forms.edit',
      ({ params }) =>
        ((form) =>
          form
            ? _json(200, form)
            : _error(404, 'forms.form_not_found', `No form "${params.name}"`))(
          forms.forms.get(params.name!)
        ),
    ],
    [
      'PUT',
      '/forms/:name',
      'forms.edit',
      ({ params, body, request }) =>
        body().then(
          (_) => (
            refuseExisting(
              request,
              forms.forms.exists(params.name!),
              'forms.form_exists',
              params.name!
            ),
            _json(200, forms.forms.save(params.name!, _ ?? {}))
          )
        ),
    ],
    [
      'GET',
      '/forms/:name/usage',
      'forms.edit',
      ({ params }) =>
        _json(200, { pages: content.usage.module('Form', params.name!) }),
    ],
    [
      'DELETE',
      '/forms/:name',
      'forms.edit',
      ({ params }) => (forms.forms.remove(params.name!), _json(200, {})),
    ],
    [
      'GET',
      '/upkeep',
      'site.edit',
      () =>
        _json(200, {
          backups: upkeep.backups.status(),
          updates: upkeep.updates.status(),
          offsite: upkeep.offsite.status(),
          database: upkeep.database.status(),
          // Связанные папки в копию базы не входят: экран копий говорит об этом прямо (ADR 0065).
          linked: media.links.list().map((_) => ({
            prefix: _.prefix,
            dir: _.dir,
            present: _.present,
            files: _.files,
            bytes: _.bytes,
          })),
        }),
    ],
    [
      'PUT',
      '/upkeep/offsite',
      'site.edit',
      ({ body }) =>
        body().then((_) => _json(200, upkeep.offsite.configure(_ ?? {}))),
    ],
    [
      'POST',
      '/upkeep/offsite/check',
      'site.edit',
      ({ body }) =>
        body()
          .then((_) => upkeep.offsite.check(_ ?? {}))
          .then(() => _json(200, { ok: true })),
    ],
    [
      'POST',
      '/upkeep/offsite/key',
      'site.edit',
      () => _json(200, upkeep.offsite.rotate()),
    ],
    [
      'GET',
      '/upkeep/offsite/copies',
      'site.edit',
      () => upkeep.offsite.copies().then((_) => _json(200, { copies: _ })),
    ],
    [
      'POST',
      '/upkeep/offsite/restore',
      'site.edit',
      ({ body }) =>
        body().then((_) =>
          ((temp) =>
            upkeep.offsite
              .fetch(String(_?.name ?? ''), temp)
              .then(
                () => backup.restoreFile(temp),
                (error) => (
                  rmSync(temp, { force: true }),
                  Promise.reject(error)
                )
              )
              .then((report) => _json(200, report)))(tempPath())
        ),
    ],
    [
      'POST',
      '/upkeep/compact',
      'site.edit',
      () => (upkeep.database.compact(), _json(200, upkeep.database.status())),
    ],
    [
      'PUT',
      '/upkeep/backups',
      'site.edit',
      ({ body }) =>
        body().then((_) => _json(200, upkeep.backups.configure(_ ?? {}))),
    ],
    [
      'POST',
      '/upkeep/backups/run',
      'site.edit',
      () =>
        upkeep.backups
          .run(true)
          .then(() => _json(200, upkeep.backups.status())),
    ],
    [
      'PUT',
      '/upkeep/updates',
      'site.edit',
      ({ body }) =>
        body().then((_) =>
          _json(200, upkeep.updates.configure(_?.enabled === true))
        ),
    ],
    [
      'POST',
      '/upkeep/updates/check',
      'site.edit',
      () => upkeep.updates.check().then((_) => _json(200, _)),
    ],
    ['GET', '/cache', 'site.edit', () => _json(200, pageCache.stats())],
    // Отчёт статистики: последние дни (days) или свои даты (from, to), строк в разрезе — limit.
    [
      'GET',
      '/stats',
      'stats.read',
      ({ request }) =>
        ((params) =>
          _json(
            200,
            stats.report({
              days: params.get('days') ?? undefined,
              from: params.get('from') ?? undefined,
              to: params.get('to') ?? undefined,
              limit: params.get('limit') ?? undefined,
            })
          ))(searchOf(request)),
    ],
    [
      'GET',
      '/stats/settings',
      'site.edit',
      () => _json(200, stats.settings.get()),
    ],
    [
      'PUT',
      '/stats/settings',
      'site.edit',
      ({ body, agent }) =>
        body().then((_) =>
          agent &&
          Object.keys(_ ?? {}).some(
            (key) =>
              key.startsWith('replay') ||
              (key === 'enabled' && stats.settings.get().replay)
          )
            ? _error(
                403,
                'identity.session_required',
                'Sign in to change recording settings'
              )
            : _json(200, stats.settings.save(_ ?? {}))
        ),
    ],
    ...replayApi(stats.replays, replayFrame),
    [
      'GET',
      '/diagnostics',
      'site.edit',
      ({ request }) =>
        _json(
          200,
          diagnostics.report(
            searchOf(request).has('fresh'),
            languageOf(request)
          )
        ),
    ],
    [
      'GET',
      '/redirects',
      'site.edit',
      () =>
        ((titles) =>
          _json(200, {
            rules: redirects.rules.list(),
            // Прежние адреса страниц: с них сайт сам отвечает 301 на новые.
            moved: content.pages.allOldPaths().map((_) => ({
              ..._,
              title: titles.get(_.pageId) ?? '',
            })),
          }))(new Map(content.drafts.tree().map((_) => [_.id, _.title]))),
    ],
    [
      'POST',
      '/redirects',
      'site.edit',
      ({ body }) =>
        body().then((_) => _json(201, redirects.rules.create(_ ?? {}))),
    ],
    [
      'GET',
      '/redirects/export',
      'site.edit',
      () =>
        new Response(redirects.rules.export(), {
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="redirects-${new Date().toISOString().slice(0, 10)}.csv"`,
            'cache-control': 'no-store',
          },
        }),
    ],
    [
      'POST',
      '/redirects/import',
      'site.edit',
      ({ body }) =>
        body().then((_) =>
          _json(200, redirects.rules.import(String(_?.csv ?? '')))
        ),
    ],
    [
      'POST',
      '/redirects/forget',
      'site.edit',
      ({ body }) =>
        body().then(
          (_) => (
            content.pages.forgetOldPath(String(_?.path ?? '')),
            _json(200, {})
          )
        ),
    ],
    [
      'PUT',
      '/redirects/:id',
      'site.edit',
      ({ params, body }) =>
        body().then((_) =>
          _json(200, redirects.rules.edit(Number(params.id), _ ?? {}))
        ),
    ],
    [
      'DELETE',
      '/redirects/:id',
      'site.edit',
      ({ params }) => (
        redirects.rules.remove(Number(params.id)),
        _json(200, {})
      ),
    ],
    ['DELETE', '/cache', 'site.edit', () => _json(200, pageCache.clear())],
    ['GET', '/https', 'site.edit', () => _json(200, https())],
    [
      'GET',
      '/notify',
      'site.edit',
      () => _json(200, notifyView(notify.settings.status())),
    ],
    [
      'PUT',
      '/notify',
      'site.edit',
      ({ body }) =>
        body().then((_) =>
          _json(200, notifyView(notify.settings.save(_ ?? {})))
        ),
    ],
    [
      'POST',
      '/notify/gateway/tokens',
      'site.edit',
      ({ body }) =>
        body().then((_: { label?: unknown } | null) =>
          _json(201, notify.gateway.tokens.issue(_?.label))
        ),
    ],
    [
      'DELETE',
      '/notify/gateway/tokens/:id',
      'site.edit',
      ({ params }) => (
        notify.gateway.tokens.revoke(params.id!),
        _json(200, notifyView(notify.settings.status()))
      ),
    ],
    [
      'POST',
      '/notify/gateway/test',
      'site.edit',
      ({ user }) =>
        notify.gateway
          .test(user!.email)
          .then(() => _json(200, { ok: true, to: user!.email })),
    ],
    [
      'POST',
      '/notify/test',
      'site.edit',
      ({ body }) =>
        body()
          .then((_: { channel?: string }) =>
            notify.test(String(_?.channel ?? '') as ChannelKind)
          )
          .then(() => _json(200, { ok: true })),
    ],
    [
      'POST',
      '/notify/telegram/bot',
      'site.edit',
      ({ body }) =>
        body()
          .then((_) => notify.telegram.me(_ ?? {}))
          .then((bot) => _json(200, { bot })),
    ],
    [
      'POST',
      '/notify/telegram/chats',
      'site.edit',
      ({ body }) =>
        body()
          .then((_) => notify.telegram.chats(_ ?? {}))
          .then((chats) => _json(200, chats)),
    ],
    [
      'GET',
      '/notify/incidents',
      'site.edit',
      // Журнал — на языке того, кто его читает, а не того, на котором ушло уведомление.
      ({ request }) =>
        ((language) =>
          _json(
            200,
            notify.incidents.list().map((_) => ({
              ..._,
              title: textIn(_.title, language),
              detail: textIn(_.detail, language),
            }))
          ))(languageOf(request)),
    ],
    [
      'GET',
      '/notify/outbox',
      'site.edit',
      () => _json(200, notify.outbox.recent()),
    ],
    [
      'POST',
      '/notify/outbox/:id/retry',
      'site.edit',
      ({ params }) => (
        notify.outbox.retry(Number(params.id)),
        _json(200, { ok: true })
      ),
    ],
    [
      'GET',
      '/kit',
      'design.edit',
      () =>
        _json(
          200,
          kit().map((_) => ({
            name: _.name,
            description: _kitDescription(_.source),
            requires: _.requires,
            state: kitState(_),
          }))
        ),
    ],
    [
      'POST',
      '/kit/:name',
      'design.edit',
      ({ params, body }) =>
        body().then((_: { replace?: boolean } | null) =>
          _json(200, {
            installed: installKit(params.name!, _?.replace === true),
          })
        ),
    ],
    [
      'GET',
      '/elements/:kind/:name',
      'design.edit',
      ({ params }) =>
        ((element) =>
          element
            ? _json(
                200,
                // У скрипта — и адрес текущей версии: его подключает шаблон.
                element.kind === 'script'
                  ? { ...element, url: design.scripts.url(element.name) }
                  : element
              )
            : _error(
                404,
                'design.element_not_found',
                `No ${params.kind} "${params.name}"`
              ))(design.elements.get(elementKind(params.kind), params.name!)),
    ],
    [
      'GET',
      '/elements/:kind/:name/usage',
      'design.edit',
      ({ params }) =>
        _json(
          200,
          elementUsage(
            design.elements.get(elementKind(params.kind), params.name!)?.kind ??
              fail(
                'design.element_not_found',
                `No ${params.kind} "${params.name}"`
              ),
            params.name!
          )
        ),
    ],
    [
      'DELETE',
      '/elements/:kind/:name',
      'design.edit',
      ({ params }) =>
        ((kind) =>
          ((usage) =>
            usage.pages.length > 0
              ? fail(
                  'design.element_in_use',
                  `Used by pages ${usage.pages.map((_) => _.id).join(', ')}`
                )
              : (design.elements.remove(kind, params.name!), _json(200, {})))(
            elementUsage(kind, params.name!)
          ))(elementKind(params.kind)),
    ],
    [
      'PUT',
      '/elements/:kind/:name',
      'design.edit',
      ({ params, body, request }) => {
        const set = elementSet(params.kind!);
        return set
          ? body().then(
              (_: { source: string; scripts?: unknown }) => (
                refuseExisting(
                  request,
                  design.elements.get(
                    elementKind(params.kind),
                    params.name!
                  ) !== null,
                  'design.element_exists',
                  params.name!
                ),
                // Со скриптом — куски той же сборки: все одним шагом, ссылки между ними в любом порядке.
                params.kind === 'script' && _.scripts !== undefined
                  ? design.scripts.saveAll(
                      new Map([
                        ...parseScriptBatch(_.scripts),
                        [params.name!, String(_.source ?? '')],
                      ])
                    )
                  : ops.saveElement(
                      elementKind(params.kind),
                      params.name!,
                      String(_.source ?? '')
                    ),
                _json(
                  200,
                  design.elements.get(elementKind(params.kind), params.name!)
                )
              )
            )
          : _error(
              404,
              'design.element_not_found',
              `Unknown kind "${params.kind}"`
            );
      },
    ],
    [
      'GET',
      '/plugins',
      'design.edit',
      () => _json(200, extensions.plugins.list()),
    ],
    [
      'GET',
      '/plugins/:name',
      'design.edit',
      ({ params }) => _json(200, extensions.plugins.get(params.name!)),
    ],
    [
      'PUT',
      '/plugins/:name',
      'design.edit',
      ({ params, body, request }) =>
        body().then((_: { source?: string; enabled?: boolean }) =>
          _json(
            200,
            _.source === undefined
              ? extensions.plugins.setEnabled(params.name!, _.enabled !== false)
              : (refuseExisting(
                  request,
                  extensions.plugins.list().some((p) => p.name === params.name),
                  'extensions.plugin_exists',
                  params.name!
                ),
                extensions.plugins.save(params.name!, String(_.source)))
          )
        ),
    ],
    [
      'DELETE',
      '/plugins/:name',
      'design.edit',
      ({ params }) => (extensions.plugins.remove(params.name!), _json(200, {})),
    ],
    ['GET', '/media', 'content.edit', () => _json(200, media.files.list())],
    [
      'POST',
      '/media',
      'content.edit',
      // Тип с границей — до чтения тела: у запроса из FormData Bun после чтения его уже не отдаёт.
      (context) =>
        ((type) =>
          context.spooled().then((body) =>
            Promise.resolve(body)
              .then(
                pipe(
                  (_: BodyBytes) =>
                    _formParts(_, type) ??
                    fail('manager.invalid_form', 'Expected a multipart form'),
                  (parts) => _mediaUpload(body, parts),
                  (_) => (reviewing.assertNewMedia(context, _.path), _),
                  (_) => media.files.save(_),
                  (_) => _json(201, _)
                )
              )
              .finally(body.close)
          ))(context.request.headers.get('content-type') ?? ''),
    ],
    [
      // Какие файлы медиатеки стоят на страницах, в полях или картинкой для соцсетей — все разом: для
      // фильтра «не используется». Исходный путь файла связанной папки тоже в счёт.
      'GET',
      '/media-used',
      'content.edit',
      () =>
        ((references, social) =>
          _json(200, {
            used: media.files
              .list()
              .filter(
                (_) =>
                  !/@\d+\.[a-z0-9]+$/.test(_.path) &&
                  (references.has(_.path) ||
                    _.path === social ||
                    ((original) =>
                      original !== null && references.has(original))(
                      media.files.original(_.path)
                    ))
              )
              .map((_) => _.path),
          }))(content.usage.mediaReferences(), site.settings.get().socialImage),
    ],
    [
      'GET',
      '/media-usage/*path',
      'content.edit',
      ({ params }) =>
        _json(200, {
          pages: content.usage.media(
            params.path!,
            attempt(
              () => media.files.original(params.path!),
              () => null
            ) ?? undefined
          ),
          site: site.settings.get().socialImage === params.path,
        }),
    ],
    [
      'PATCH',
      '/media/*path',
      'content.edit',
      ({ params, body }) =>
        body().then((_: { alt?: string }) =>
          _json(200, media.files.describe(params.path!, String(_.alt ?? '')))
        ),
    ],
    [
      'DELETE',
      '/media/*path',
      'content.edit',
      ({ params }) => (media.files.remove(params.path!), _json(200, {})),
    ],
    ['GET', '/fields', 'site.edit', () => _json(200, content.fields.list())],
    [
      'PUT',
      '/fields/:name',
      'site.edit',
      ({ params, body, request }) =>
        body().then(
          (_: NewField) => (
            refuseExisting(
              request,
              content.fields.list().some((f) => f.name === params.name),
              'content.field_exists',
              params.name!
            ),
            _json(200, {
              name: content.fields.save({ ..._, name: params.name! }),
            })
          )
        ),
    ],
    [
      'GET',
      '/fields/:name/usage',
      'site.edit',
      ({ params }) => _json(200, { pages: content.fields.usage(params.name!) }),
    ],
    [
      'DELETE',
      '/fields/:name',
      'site.edit',
      ({ params }) => (content.fields.remove(params.name!), _json(200, {})),
    ],
    [
      'GET',
      '/translations',
      'content.edit',
      () => _json(200, site.translations.list()),
    ],
    [
      'PUT',
      '/translations/:key',
      'site.edit',
      ({ params, body }) =>
        body().then(
          (_: { values?: Record<string, unknown> }) => (
            site.translations.save(params.key!, _.values ?? {}),
            _json(200, site.translations.list())
          )
        ),
    ],
    // Много ключей разом, одной транзакцией: так переводы ставит агент — словарь сайта в один вызов.
    [
      'PATCH',
      '/translations',
      'site.edit',
      ({ body }) =>
        body().then(
          (_: {
            translations?: Record<string, Record<string, unknown> | null>;
          }) => (
            site.translations.update(_.translations ?? {}),
            _json(200, site.translations.list())
          )
        ),
    ],
    [
      'DELETE',
      '/translations/:key',
      'site.edit',
      ({ params }) => (
        site.translations.remove(params.key!),
        _json(200, site.translations.list())
      ),
    ],
    [
      'GET',
      '/custom-settings',
      'content.edit',
      () => _json(200, site.customSettings.list()),
    ],
    [
      'PUT',
      '/custom-settings/:key',
      'site.edit',
      ({ params, body }) =>
        body().then(
          (_: { value?: unknown; note?: unknown }) => (
            site.customSettings.save(params.key!, _.value ?? '', _.note),
            _json(200, site.customSettings.list())
          )
        ),
    ],
    [
      'DELETE',
      '/custom-settings/:key',
      'site.edit',
      ({ params }) => (
        site.customSettings.remove(params.key!),
        _json(200, site.customSettings.list())
      ),
    ],
    ['GET', '/settings', 'user', () => _json(200, site.settings.get())],
    [
      'GET',
      '/tokens',
      'user',
      ({ user }) => _json(200, identity.apiTokens.list(user!.id)),
    ],
    [
      'POST',
      '/tokens',
      'user',
      ({ user, body }) =>
        body().then((_: { name?: unknown }) =>
          _json(201, identity.apiTokens.issue(user!.id, _.name))
        ),
    ],
    [
      // Отметка ключа «правки ждут проверки» (ADR 0054): только своему ключу и только войдя в менеджер.
      'PATCH',
      '/tokens/:id',
      'user',
      ({ user, params, body }) =>
        body().then((_: { review?: unknown }) =>
          _json(
            200,
            identity.apiTokens.setReview(
              user!.id,
              Number(params.id),
              _?.review === true
            )
          )
        ),
    ],
    [
      'DELETE',
      '/tokens/:id',
      'user',
      ({ user, params }) => (
        identity.apiTokens.revoke(user!.id, Number(params.id)),
        _json(200, {})
      ),
    ],
    [
      'PATCH',
      '/settings',
      'site.edit',
      ({ body, agent }) =>
        body().then((_: Partial<SiteSettings>) =>
          agent && _HUMAN_SETTINGS.some((key) => key in (_ ?? {}))
            ? fail(
                'manager.settings_restricted',
                'The site address, robots.txt, AI bot rules and the page cache are changed only by a person in the manager'
              )
            : (site.settings.update(_), _json(200, site.settings.get()))
        ),
    ],
    ['GET', '/users', 'users.manage', () => _json(200, identity.users.list())],
    [
      'POST',
      '/users',
      'users.manage',
      ({ body }) =>
        body()
          .then((_) =>
            identity.users.create({
              email: String(_.email ?? ''),
              name: _.name,
              role: _.role,
              password: String(_.password ?? ''),
            })
          )
          .then((_) => _json(201, _)),
    ],
    [
      'PATCH',
      '/users/:id',
      'users.manage',
      // Свой пароль — только с текущим, через `PUT /session/password`: угнанный сеанс не меняет его молча.
      ({ params, user, body }) =>
        body()
          .then((_: { role?: string; password?: string }) =>
            _.password === undefined
              ? identity.users.setRole(Number(params.id), String(_.role ?? ''))
              : Number(params.id) === user!.id
                ? fail(
                    'identity.own_password',
                    'Change your own password with the current one'
                  )
                : identity.users.setPassword(Number(params.id), _.password)
          )
          .then((_) => _json(200, _)),
    ],
    [
      'DELETE',
      '/users/:id',
      'users.manage',
      ({ params }) => (
        identity.users.remove(Number(params.id)),
        _json(200, {})
      ),
    ],
    ...reviewing.routes(() => site.settings.get().siteUrl),
    ...analyticsApi(analytics).routes,
  ];
  return { routes, handlerOf: reviewing.handlerOf };
};

const _allowed = (access: Access, user: UserView | null): boolean =>
  access === 'public' ||
  (user !== null && (access === 'user' || can(user.role, access)));

// Браузер шлёт Origin с изменяющими запросами: чужой Origin — подделка запроса с другого сайта.
// Свой — адрес запроса или адрес сайта из настроек: за TLS-прокси без --trust-proxy запрос приходит
// по http, а браузер шлёт Origin https.
const _foreign = (request: Request, siteUrl: string): boolean => {
  const origin = request.headers.get('origin');
  return (
    _UNSAFE.includes(request.method) &&
    origin !== null &&
    origin !== new URL(request.url).origin &&
    origin !== _originOf(siteUrl)
  );
};

const _originOf = (url: string): string | null =>
  attempt(
    () => (url ? new URL(url).origin : null),
    () => null
  );

/** Ссылка на страницу менеджера для письма: адрес сайта из настроек, иначе адрес запроса. */
// Адрес — только из настроек: Host запроса подделывается, и ссылка с токеном ушла бы на чужой сайт.
const _managerLink = (request: Request, origin: string, page: string): string =>
  `${origin}${new URL(request.url).pathname.replace(/\/api\/.*$/, '')}/${page}`;

// Письмо — на языке страницы, с которой попросили сброс: её человек только что читал.
const _RESET_LETTER: Readonly<
  Record<
    ManagerLanguage,
    {
      readonly title: string;
      readonly text: (name: string) => string;
      readonly link: string;
    }
  >
> = {
  en: {
    title: 'New password for the site manager',
    text: (name) =>
      `Hello, ${name}! Someone — hopefully you — asked to reset the password for the site manager. The link below is valid for 30 minutes and works only once.\n\nIf it wasn’t you, do nothing: your password stays the same.`,
    link: 'Set a new password',
  },
  de: {
    title: 'Neues Passwort für den Website-Manager',
    text: (name) =>
      `Hallo ${name}, jemand – hoffentlich Sie – hat ein neues Passwort für den Manager der Website angefordert. Der Link unten ist 30 Minuten gültig und funktioniert nur einmal.\n\nWenn Sie das nicht waren, müssen Sie nichts tun: Ihr Passwort bleibt unverändert.`,
    link: 'Neues Passwort festlegen',
  },
  ru: {
    title: 'Новый пароль для менеджера',
    text: (name) =>
      `Здравствуйте, ${name}! Кто-то — надеемся, вы — попросил сбросить пароль к менеджеру сайта. Ссылка ниже действует 30 минут и сработает один раз.\n\nЕсли это были не вы, ничего не делайте: пароль останется прежним.`,
    link: 'Задать новый пароль',
  },
};

const _resetLetter = (language: ManagerLanguage, name: string, link: string) =>
  ((letter) =>
    message({
      topic: 'account',
      title: letter.title,
      text: letter.text(name),
      link: { label: letter.link, url: link },
    }))(_RESET_LETTER[language]);

// Заголовки выгрузки заявок; подписи полей встают между статусом и страницей.
const _CSV_HEAD: Readonly<Record<ManagerLanguage, readonly string[]>> = {
  en: ['No.', 'Date', 'Form', 'Status', 'Page', 'UTM', 'IP'],
  de: ['Nr.', 'Datum', 'Formular', 'Status', 'Seite', 'UTM', 'IP'],
  ru: ['№', 'Дата', 'Форма', 'Статус', 'Страница', 'UTM', 'IP'],
};

const _API_BASE = '/manager/api';

/** JSON API менеджера под `/manager/api`. */
export var defineManagerApi = (services: ApiServices) => {
  // Инструменты агента зовут те же маршруты от имени пользователя: права, чистка HTML и журнал — общие.
  const toolbox = defineToolbox((user, request, session) =>
    as(user, request, session)
  );
  const { routes, handlerOf } = _routes(services, toolbox);

  // Агент в запросе: ключ из заголовка или сеанс MCP; ассистента в менеджере ведёт человек — он не агент
  // для проверки правок.
  const channelOf = (
    login: TokenLogin | null,
    agent: AgentSession | null
  ): AgentChannel | null =>
    login
      ? {
          key: { id: login.token.id, name: login.token.name },
          group: `key:${login.token.id}`,
        }
      : agent?.channel === 'mcp'
        ? { key: agent.key, group: `session:${agent.id}` }
        : null;

  const reviewedFor = (channel: AgentChannel | null): boolean =>
    channel !== null &&
    services.review.required(
      channel.key !== null &&
        services.identity.apiTokens.reviewed(channel.key.id)
    );

  const dispatch = (
    request: Request,
    path: string,
    client: string,
    actor: UserView | null = null,
    agentSession: AgentSession | null = null
  ): Promise<Response> => {
    const session =
      actor === null
        ? services.identity.authenticate(sessionToken(request))
        : null;
    const login =
      actor === null && session === null
        ? services.identity.apiTokens.login(bearerToken(request))
        : null;
    const key = login?.user ?? null;
    const user = actor ?? session ?? key;
    const channel = channelOf(login, agentSession);
    const reviewed = reviewedFor(channel);
    const found = routes
      .filter(({ 0: method }) => method === request.method)
      .map((route) => ({ route, params: _match(route[1], path) }))
      .find((_) => _.params !== null);
    return found === undefined
      ? Promise.resolve(_error(404, 'manager.not_found', 'Unknown endpoint'))
      : !_allowed(found.route[2], user)
        ? Promise.resolve(
            user === null
              ? _error(401, 'identity.unauthorized', 'Sign in first')
              : _error(403, 'identity.forbidden', 'Not allowed for your role')
          )
        : session === null &&
            (found.route[1].startsWith('/stats/replay') ||
              _SESSION_ONLY.has(`${found.route[0]} ${found.route[1]}`))
          ? Promise.resolve(
              _error(
                403,
                'identity.session_required',
                'Sign in to the manager for this: an API token cannot do it'
              )
            )
          : ((limit) =>
              (_RAW_BODY.has(`${found.route[0]} ${found.route[1]}`)
                ? Promise.resolve(request)
                : _buffered(request, limit)
              ).then(
                pipe(
                  (buffered) => ({
                    request: buffered,
                    client,
                    user,
                    params: found.params!,
                    body: () => buffered.json().catch(() => ({})),
                    bytes: () =>
                      readBody(buffered, limit, () => _tooLarge(limit)),
                    spooled: () =>
                      _spooled(buffered, limit, services.media.uploads.spool()),
                    agent: actor !== null || key !== null,
                    channel,
                    reviewed,
                  }),
                  reviewed
                    ? handlerOf(
                        `${found.route[0]} ${found.route[1]}`,
                        request.method,
                        found.route[3]
                      )
                    : found.route[3]
                )
              ))(_limitOf(found.route)).then(
              undefined,
              _failure(services.report, request, client)
            );
  };

  // Тот же маршрут от имени пользователя, без сеанса и cookie: так работают инструменты агента. Язык
  // ответов — английский: их читает модель.
  const as = (
    user: UserView,
    tool: ToolRequest,
    session: AgentSession | null = null
  ): Promise<Response> =>
    ((request) =>
      Promise.resolve()
        .then(() => dispatch(request, tool.path, '', user, session))
        .then(undefined, _failure(services.report, request, '')))(
      new Request(
        `${services.site.settings.get().siteUrl.replace(/\/$/, '') || 'http://localhost'}${_API_BASE}${tool.path}${tool.query && Object.keys(tool.query).length > 0 ? `?${new URLSearchParams(tool.query)}` : ''}`,
        {
          method: tool.method,
          headers: {
            'accept-language': 'en',
            ...(tool.body === undefined || tool.body instanceof FormData
              ? {}
              : { 'content-type': 'application/json' }),
          },
          ...(tool.body === undefined
            ? {}
            : {
                body:
                  tool.body instanceof FormData
                    ? tool.body
                    : JSON.stringify(tool.body),
              }),
        }
      )
    );

  return {
    handle: (request: Request, path: string, client = ''): Promise<Response> =>
      _foreign(request, services.site.settings.get().siteUrl)
        ? Promise.resolve(
            _error(403, 'manager.foreign_origin', 'Cross-site request')
          )
        : Promise.resolve()
            .then(() => dispatch(request, path, client))
            .then(undefined, _failure(services.report, request, client)),
    toolbox,
    /** Ждут ли правки сеанса MCP проверки: так агент узнаёт о режиме в instructions. */
    reviewed: (session: AgentSession): boolean =>
      reviewedFor(channelOf(null, session)),
  };
};

export type ManagerApi = ReturnType<typeof defineManagerApi>;
