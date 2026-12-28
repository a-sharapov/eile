import { Database } from 'bun:sqlite';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  watch,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { type App, createApp } from '../app.ts';
import { LETS_ENCRYPT, parseDomains } from '../contexts/certificates/index.ts';
import type { Finding } from '../contexts/diagnostics/index.ts';
import type { UserView } from '../contexts/identity/index.ts';
import { defineAgentSession } from '../contexts/manager/index.ts';
import {
  type LinkView,
  mediaCacheDir,
  type SkippedFile,
} from '../contexts/media/index.ts';
import {
  defineReleases,
  GITHUB_API,
  parseReleasesUrl,
  updateProgram,
  type UpdateResult,
} from '../contexts/upkeep/index.ts';
import { importEvo } from '../evo-import/import.ts';
import { parseDump } from '../evo-import/sql-dump.ts';
import { writePrivate } from '../platform/private-file.ts';
import { errorLine } from '../platform/request-url.ts';
import { PRODUCT, REPOSITORY } from '../product.ts';
import { type Scaffold, WELCOME, WELCOME_EN } from '../scaffolds/index.ts';
import { attempt, isDomainError } from '../shared/kernel/errors.ts';
import { pipe } from '../shared/kernel/pipe.ts';
import {
  agentsGuide,
  type CarriedFolder,
  carryFolders,
  CLAUDE_MD,
  type Files,
  type KeptFile,
  linkMedia,
  type MediaLinkReport,
  type MediaPushReport,
  parseInto,
  type Problem,
  pull,
  push,
  pushMedia,
  type PushReport,
  readFolder,
  readMediaFolder,
  relinkMedia,
  unlinkMedia,
} from '../workspace/index.ts';
import { runAnalytics } from './analytics.ts';
import type { Options } from './args.ts';
import {
  type CliError,
  cliError,
  type Context,
  isCliError,
} from './context.ts';
import {
  backupRemote,
  backupServer,
  compact,
  restoreRemote,
  restoreServer,
} from './copies.ts';
import { runDomain } from './domain.ts';
import { runEvents } from './events.ts';
import { commandHelp, COMMANDS, overview, unknownText } from './help.ts';
import { httpsUrl, type ServeBase, serveSecure } from './https.ts';
import type { Language } from './language.ts';
import { motd, pages } from './motd.ts';
import { padEnd, type Paint } from './paint.ts';
import { named, PROGRAM } from './program.ts';
import { promptHidden, readStdin } from './prompt.ts';
import { runRedirects } from './redirects.ts';
import { runNew, runScaffold } from './scaffolds.ts';
import {
  defineHost,
  restartReport,
  restartServices,
  runService,
  type ServiceRestart,
} from './service.ts';
import { VERSION } from './version.ts';
import { runImportWp } from './wp-import.ts';

export {
  type CliError,
  type Context,
  cliError,
  isCliError,
} from './context.ts';

const _reject = (message: string): Promise<never> =>
  Promise.reject(cliError(message));

// Ошибки контекстов — на языке справки, а не «Password must be at least 10 characters».
const _DOMAIN: Readonly<Record<Language, Readonly<Record<string, string>>>> = {
  ru: {
    'identity.weak_password': 'Пароль — не короче 10 символов.',
    'identity.email_taken': 'С этой почтой уже есть пользователь.',
    'identity.invalid_email': 'Это не похоже на адрес почты.',
    'identity.invalid_role': 'Такой роли нет: admin или editor.',
    'identity.last_admin':
      'Это последний администратор: сначала добавьте другого — cms users add <почта> --role admin.',
    'evo.no_site_content':
      'В дампе нет таблицы site_content — это точно дамп сайта Evo?',
    'wp.not_wordpress':
      'В дампе нет таблиц WordPress (posts, postmeta, options) — это точно дамп сайта WordPress?',
    'wp.evo_dump': 'Это дамп сайта Evo: cms import-evo <dump.sql>',
    'wp.not_wxr':
      'Это XML, но не экспорт WordPress: нужен файл из «Инструменты → Экспорт».',
    'wp.not_empty':
      'В базе уже есть страницы или элементы. Перенос — в новую базу (--db new-site.db) или под пустую страницу: --into <id>.',
    'wp.into_missing':
      'Страницы с этим id нет: --into — id страницы из дерева.',
    'wp.into_not_empty':
      'У этой страницы уже есть вложенные: перенос ложится только под пустую страницу.',
    'backup.invalid': 'Это не копия сайта: нужен файл .db или JSON из backup.',
    'backup.foreign': `Это база SQLite, но не сайта на ${PRODUCT}.`,
    'backup.newer': `Копия сделана более новой версией ${PRODUCT} — обновите программу.`,
    'upkeep.not_binary':
      'cms update заменяет установленный бинарник, а этот cms запущен из исходников: обновите репозиторий.',
    'upkeep.unsupported_platform':
      'Для этой системы сборок нет: нужны Linux, macOS или Windows на x64 или arm64.',
    'upkeep.releases_unavailable':
      'Страница релизов не ответила — проверьте сеть и попробуйте позже.',
    'upkeep.download_failed':
      'Новая версия не скачалась — проверьте сеть и попробуйте ещё раз.',
    'upkeep.asset_missing':
      'В новом выпуске нет сборки для этой системы — обновите позже или установщиком.',
    'upkeep.checksum_mismatch':
      'Контрольная сумма не совпала: файл повреждён или подменён. Установленный cms не тронут.',
    'upkeep.binary_broken':
      'Новая версия не запускается на этой системе — установленный cms не тронут.',
    'upkeep.no_write':
      'Нет прав на запись в каталог cms: запустите cms update через sudo, на Windows — в окне администратора.',
    'upkeep.invalid_releases_url':
      'CMS_RELEASES_URL — адрес API релизов вида https://mirror.example/api, без логина, пароля, query и #.',
    'upkeep.insecure_releases_url':
      'CMS_RELEASES_URL — только https; http — для этой машины (localhost, 127.0.0.1) или вместе с CMS_RELEASES_INSECURE=1.',
    'upkeep.insecure_download':
      'Выпуск отдаёт файл по http: бинарник и его сумму по пути подменит кто угодно. Нужен https; своему зеркалу в своей сети — CMS_RELEASES_INSECURE=1.',
    'diagnostics.not_sitemap':
      'Это XML, но не sitemap: нужен <urlset> или <sitemapindex>. Список адресов — текстом, по одному в строке.',
    'diagnostics.sitemap_depth':
      'Индекс sitemap ведёт на индексы глубже двух уровней — так sitemap не строят.',
    'certificates.invalid_domain':
      'Это не домен для сертификата: нужно имя вроде example.com — без *, IP и localhost.',
    'certificates.no_domain': 'Нужен домен: --domain example.com',
    'backup.corrupt': 'Копия повреждена или неполна. Выберите другую копию.',
    'media.invalid_prefix':
      'Приставка — латиница в нижнем регистре, цифры и ._-, части через /: --into assets',
    'media.reserved_prefix':
      'Эту приставку занимает сервер (manager, media, _cms): выберите другую, например --into assets',
    'media.prefix_overlap':
      'Приставка вкладывается в приставку другой связанной папки: путь файла принадлежал бы двум папкам',
    'media.no_folder': 'Такой папки нет.',
    'media.no_link': 'Связанной папки с этой приставкой нет. Список — cms info',
    'database.newer': `Эту базу уже вела более новая версия ${PRODUCT}: в ней миграции, которых эта программа не знает, и на ней сайт работал бы с ошибками. Обновите cms (cms update) или верните копию базы, снятую до обновления (site.db.before-<версия> рядом с базой).`,
    'service.no_mode':
      'Выберите, как служба встречает посетителей: --domain example.com — сама держит HTTPS, или --trust-proxy — за nginx или Caddy.',
    'service.both_modes':
      '--domain и --trust-proxy вместе не ставятся: с доменом HTTPS держит сама служба, за прокси — прокси.',
    'service.invalid_port': 'Порт — целое число от 1 до 65535.',
    'service.invalid_name':
      'Имя службы — строчные латинские буквы, цифры, - и _, до 64 знаков: cms, shop, blog-2.',
    'service.invalid_email':
      "Это не похоже на адрес почты для писем Let's Encrypt.",
    'service.invalid_host':
      'Адрес для --host — IP этой машины: 127.0.0.1, ::1 или 0.0.0.0.',
    'service.domain_only':
      '--email, --https-port и --acme-staging — только вместе с --domain.',
    'service.proxy_only':
      '--host — только с --trust-proxy: с доменом служба слушает все адреса.',
    'service.invalid_binary':
      'Путь к cms идёт в юнит как есть: без пробелов и особых знаков, например /usr/local/bin/cms.',
    'service.no_source': 'Нет файла базы для --from.',
    'service.not_database':
      'Для --from нужен файл базы сайта (.db). Копию JSON сначала соберите в базу: cms restore site.json --db site.db',
    'service.has_database':
      'У службы уже есть своя база site.db, --from её не заменит. Сайт в работающую службу переносит менеджер: «Резервные копии» → «Восстановить из копии».',
    'seal.not_sealed': 'Это не запечатанный файл Eile.',
    'seal.unsupported':
      'Файл запечатан форматом новее этой программы — обновите cms.',
    'seal.other_content':
      'Это не тот файл: копия сайта и файл настроек сервера — разные вещи.',
    'seal.wrong_passphrase': 'Пароль не подходит к этому файлу.',
    'seal.wrong_secret':
      'Файл запечатан не тем, чем его открывают: копию открывает ключ восстановления, файл настроек — пароль.',
    'seal.damaged':
      'Файл повреждён или изменён: проверка не прошла, ничего не восстановлено.',
    'seal.invalid_recovery_key':
      'Это не ключ восстановления: 55 букв и цифр группами по 5.',
    'settings.invalid': 'Это не файл настроек сервера.',
    'settings.weak_passphrase':
      'Пароль файла настроек — не короче 12 символов: в файле пароль почты и ключи.',
    'upkeep.offsite_not_configured':
      'Хранилище копий не настроено: укажите --bucket, --access-key, при необходимости --endpoint и --region, а секрет — в S3_SECRET_ACCESS_KEY.',
    'upkeep.offsite_denied':
      'Хранилище не пустило: проверьте ключ доступа и его секрет.',
    'upkeep.offsite_no_bucket': 'В хранилище нет такого бакета.',
    'upkeep.offsite_not_found': 'В хранилище нет такой копии.',
    'upkeep.offsite_unreachable':
      'Хранилище не отвечает: проверьте адрес (--endpoint) и сеть.',
    'upkeep.offsite_timeout':
      'Хранилище не ответило вовремя — попробуйте ещё раз позже.',
    'upkeep.invalid_copy_name':
      'Это не имя копии: список копий — cms restore --remote',
    'upkeep.no_disk_space':
      'На диске мало места для сжатия: нужно вдвое больше, чем занимают данные базы.',
    'package.sha256_required':
      'Пакет по адресу ставится только с --sha256 <сумма>: её даёт автор пакета. Без неё по адресу может лежать что угодно, и завтра — другое. Ничего не скачано.',
    'package.invalid_sha256':
      '--sha256 — 64 шестнадцатеричные цифры, как их печатает sha256sum.',
    'package.insecure_url':
      'Пакет скачивается только по https; http — только с этой машины (localhost, 127.0.0.1).',
    'package.checksum_mismatch':
      'SHA-256 пакета не совпала: файл повреждён или подменён. Сайт не тронут.',
    'package.no_checksums':
      'В выпуске нет суммы для этого пакета (SHA256SUMS): ставить его нечем проверить.',
    'package.download_failed': 'Пакет не скачался — проверьте адрес и сеть.',
    'package.too_large': 'Пакет больше 64 МБ — так много в каркас не кладут.',
    'package.sha256_folder':
      'У папки нет SHA-256: соберите архив (cms scaffold pack) или уберите --sha256.',
    'package.not_found': 'Нет такого файла или папки пакета.',
    'analytics.disabled':
      'Приём событий выключен — загрузка тоже ничего не принимает. Включите его в менеджере: «Настройки → Статистика».',
    'analytics.sender_required':
      'Отправителей на сайте несколько: назовите отправителя файла — --sender <код>.',
    'analytics.no_sender':
      'На сайте нет действующего отправителя: создайте его в менеджере, «Статистика → Настройка → Отправители».',
    'analytics.sender_not_found':
      'Такого отправителя на сайте нет — проверьте код в --sender.',
    'analytics.sender_inactive':
      'Отправитель в архиве или выключен: его событий сайт не принимает ни по сети, ни из файла.',
    'analytics.invalid_code':
      'Код отправителя — латиница в нижнем регистре, цифры, _ и -, до 20 знаков.',
  },
  en: {
    'identity.weak_password': 'A password needs at least 10 characters.',
    'identity.email_taken': 'There is already a user with this email.',
    'identity.invalid_email': 'This does not look like an email address.',
    'identity.invalid_role': 'No such role: admin or editor.',
    'identity.last_admin':
      'This is the last administrator: add another one first (cms users add <email> --role admin).',
    'evo.no_site_content':
      'The dump has no site_content table. Is it really a dump of an Evo site?',
    'wp.not_wordpress':
      'The dump has no WordPress tables (posts, postmeta, options) — is it really a WordPress dump?',
    'wp.evo_dump': 'This is an Evo dump: cms import-evo <dump.sql>',
    'wp.not_wxr':
      'This is XML, but not a WordPress export: use the file from “Tools → Export”.',
    'wp.not_empty':
      'The database already has pages or elements. Import into a new database (--db new-site.db) or under an empty page: --into <id>.',
    'wp.into_missing':
      'There is no page with this id: --into takes a page id from the tree.',
    'wp.into_not_empty':
      'This page already has child pages: the import goes only under an empty page.',
    'backup.invalid':
      'This is not a site copy: use a .db or JSON file made by backup.',
    'backup.foreign': `This is an SQLite database, but not a ${PRODUCT} site.`,
    'backup.newer': `The copy was made by a newer ${PRODUCT}: update the program first.`,
    'upkeep.not_binary':
      'cms update replaces the installed binary, and this cms runs from source: update the repository instead.',
    'upkeep.unsupported_platform':
      'There are no builds for this system: Linux, macOS or Windows on x64 or arm64 only.',
    'upkeep.releases_unavailable':
      'The releases page did not answer. Check the network and try again later.',
    'upkeep.download_failed':
      'The new version did not download. Check the network and try again.',
    'upkeep.asset_missing':
      'The new release has no build for this system. Update later or with the installer.',
    'upkeep.checksum_mismatch':
      'The checksum does not match: the file is damaged or replaced. The installed cms is untouched.',
    'upkeep.binary_broken':
      'The new version does not run on this system. The installed cms is untouched.',
    'upkeep.no_write':
      'No write access to the cms directory: run cms update with sudo, on Windows from an administrator window.',
    'upkeep.invalid_releases_url':
      'CMS_RELEASES_URL is a releases API address like https://mirror.example/api, without user, password, query or #.',
    'upkeep.insecure_releases_url':
      'CMS_RELEASES_URL must be https; http only on this machine (localhost, 127.0.0.1) or together with CMS_RELEASES_INSECURE=1.',
    'upkeep.insecure_download':
      'The release offers its file over http: anyone on the way could swap the binary and its checksum. Use https; for your own mirror on your own network, CMS_RELEASES_INSECURE=1.',
    'diagnostics.not_sitemap':
      'This is XML but not a sitemap: <urlset> or <sitemapindex> is needed. A list of addresses goes as text, one per line.',
    'diagnostics.sitemap_depth':
      'The sitemap index leads to indexes more than two levels deep, sitemaps are not built like that.',
    'certificates.invalid_domain':
      'This is not a domain for a certificate: use a name like example.com, without *, IP addresses or localhost.',
    'certificates.no_domain': 'A domain is needed: --domain example.com',
    'backup.corrupt':
      'The backup is damaged or incomplete. Choose another backup.',
    'database.newer': `A newer version of ${PRODUCT} has already run this database: it has migrations this program does not know, and the site would break on it. Update cms (cms update) or put back the copy taken before the update (site.db.before-<version> next to the database).`,
    'service.no_mode':
      'Choose how the service meets visitors: --domain example.com to hold HTTPS itself, or --trust-proxy behind nginx or Caddy.',
    'service.both_modes':
      '--domain and --trust-proxy do not go together: with a domain the service holds HTTPS itself, behind a proxy the proxy does.',
    'service.invalid_port': 'A port is a whole number from 1 to 65535.',
    'service.invalid_name':
      'A service name has lowercase Latin letters, digits, - and _, up to 64 characters: cms, shop, blog-2.',
    'service.invalid_email':
      "This does not look like an email address for Let's Encrypt notices.",
    'service.invalid_host':
      'The --host address is an IP of this machine: 127.0.0.1, ::1 or 0.0.0.0.',
    'service.domain_only':
      '--email, --https-port and --acme-staging go only with --domain.',
    'service.proxy_only':
      '--host goes only with --trust-proxy: with a domain the service listens on all addresses.',
    'service.invalid_binary':
      'The path to cms goes into the unit as is: no spaces or special characters, for example /usr/local/bin/cms.',
    'service.no_source': 'There is no database file for --from.',
    'service.not_database':
      'For --from, use a site database file (.db). Turn a JSON copy into a database first: cms restore site.json --db site.db',
    'service.has_database':
      'The service already has its own site.db, and --from will not replace it. To move a site into a running service, use the manager: Backups → Restore from a backup.',
    'seal.not_sealed': 'This is not a sealed Eile file.',
    'seal.unsupported':
      'The file is sealed in a format newer than this program: update cms.',
    'seal.other_content':
      'Wrong file: a site copy and a server settings file are different things.',
    'seal.wrong_passphrase': 'The passphrase does not open this file.',
    'seal.wrong_secret':
      'The file is sealed differently: a copy opens with a recovery key, a settings file with a passphrase.',
    'seal.damaged':
      'The file is damaged or was changed: the check failed, nothing was restored.',
    'seal.invalid_recovery_key':
      'This is not a recovery key: 55 letters and digits in groups of 5.',
    'settings.invalid': 'This is not a server settings file.',
    'settings.weak_passphrase':
      'The settings file passphrase needs at least 12 characters: the file holds the mail password and keys.',
    'upkeep.offsite_not_configured':
      'Backup storage is not set up: pass --bucket, --access-key, if needed --endpoint and --region, and the secret in S3_SECRET_ACCESS_KEY.',
    'upkeep.offsite_denied':
      'The storage refused access: check the access key and its secret.',
    'upkeep.offsite_no_bucket': 'The storage has no such bucket.',
    'upkeep.offsite_not_found': 'The storage has no such copy.',
    'upkeep.offsite_unreachable':
      'The storage does not answer: check the address (--endpoint) and the network.',
    'upkeep.offsite_timeout':
      'The storage did not answer in time: try again later.',
    'upkeep.invalid_copy_name':
      'This is not a copy name: list the copies with cms restore --remote',
    'upkeep.no_disk_space':
      'Not enough disk space to compact: it needs twice the size of the data in the database.',
    'package.sha256_required':
      'A package from an address installs only with --sha256 <hash> from its author. Without it the address can serve anything, and something else tomorrow. Nothing was downloaded.',
    'package.invalid_sha256':
      '--sha256 takes 64 hex digits, as sha256sum prints them.',
    'package.insecure_url':
      'Packages download over https only; http only from this machine (localhost, 127.0.0.1).',
    'package.checksum_mismatch':
      'The package SHA-256 does not match: the file is damaged or replaced. The site is untouched.',
    'package.no_checksums':
      'The release has no checksum for this package (SHA256SUMS): nothing to verify it with.',
    'package.download_failed':
      'The package did not download: check the address and the network.',
    'package.too_large':
      'The package is over 64 MB: a scaffold does not take that much.',
    'package.sha256_folder':
      'A folder has no SHA-256: pack it (cms scaffold pack) or drop --sha256.',
    'package.not_found': 'No such package file or folder.',
    'analytics.disabled':
      'Event intake is off, so an import accepts nothing either. Turn it on in the manager: Settings → Statistics.',
    'analytics.sender_required':
      'The site has several senders: name the sender of the file with --sender <code>.',
    'analytics.no_sender':
      'The site has no active sender: create one in the manager, Statistics → Setup → Senders.',
    'analytics.sender_not_found':
      'The site has no such sender: check the code in --sender.',
    'analytics.sender_inactive':
      'The sender is archived or turned off: the site accepts its events neither over the network nor from a file.',
    'analytics.invalid_code':
      'A sender code is lowercase Latin letters, digits, _ and -, up to 20 characters.',
  },
};

export var explain = (error: unknown, language: Language): string =>
  isCliError(error)
    ? error.message
    : isDomainError(error)
      ? (_DOMAIN[language][error.code] ?? error.message)
      : error instanceof Error
        ? error.message
        : String(error);

const _SAY = {
  ru: {
    kb: 'КБ',
    mb: 'МБ',
    decimal: ',',
    noDb: (db: string) =>
      `Нет базы ${db}. Укажите файл: --db site.db (новую создаёт cms serve).`,
    issued: (date: string) => `Сертификат HTTPS до ${date}:`,
    notIssued: (error: string) => `Сертификат HTTPS не выпущен: ${error}`,
    retry:
      'Следующая попытка — через час; подробности — в журнале сбоев менеджера.',
    pages: 'Страницы',
    elements: 'Элементы',
    fields: 'Поля',
    templates: (n: number) => `шаблонов ${n}`,
    components: (n: number) => `компонентов ${n}`,
    scripts: (n: number) => `скриптов ${n}`,
    plugins: (n: number) => `плагинов ${n}`,
    fieldCount: (n: number) => `полей ${n}`,
    forms: (n: number) => `форм ${n}`,
    values: (n: number) => `значений ${n}`,
    run: 'Запуск:',
    site: 'Сайт',
    siteLine: (name: string) => `«${name}»`,
    language: (language: string) => `язык ${language}`,
    published: (n: number) => `опубликовано ${n}`,
    trashed: (n: number) => `в корзине ${n}`,
    media: 'Медиатека',
    files: (n: number) => `файлов ${n}`,
    users: 'Пользователи',
    admins: (n: number) => `администраторов ${n}`,
    db: 'База',
    free: (size: string, share: number) => `свободно ${size} (${share} %)`,
    compactHint: ' — сжать: cms compact',
    schema: 'Схема',
    migrations: (n: number) => `миграций ${n}`,
    last: 'последняя',
    roles: { admin: 'администратор', editor: 'редактор' } as Readonly<
      Record<string, string>
    >,
    noUsers: 'Пользователей нет. Новый:',
    email: '<почта>',
    columns: ['почта', 'имя', 'роль'] as readonly [string, string, string],
    newPassword: 'Новый пароль: ',
    again: 'Ещё раз:      ',
    cancelled: 'Отменено.',
    mismatch: 'Пароли не совпали.',
    noTerminal:
      'Нет терминала для скрытого ввода. Передайте пароль через --password-stdin.',
    needEmail: (usage: string) => `Нужна почта: ${usage}`,
    added: (who: string, role: string) => `${who} — ${role}. Вход: /manager`,
    noUser: (email: string) =>
      `Нет пользователя с почтой ${email}. Список — cms users`,
    passwordSet: (email: string) =>
      `Пароль ${email} сменён, все его сеансы закрыты.`,
    userRemoved: (email: string) =>
      `${email} удалён, его сеансы закрыты. Его правки в истории остаются.`,
    noSubcommand: (name: string | undefined) =>
      `Нет подкоманды users ${name}. Есть: add, password, remove — cms help users`,
    exists: (file: string) => `Файл ${file} уже есть — выберите другое имя.`,
    copied: 'Копия сайта:',
    needCopy: 'Нужен файл копии: cms restore <файл> --db site.db',
    noFile: (file: string) => `Нет файла ${file}.`,
    restored: 'Сайт восстановлен в',
    before: 'Прежнее состояние:',
    needDump: 'Нужен файл дампа: cms import-evo <dump.sql> --db site.db',
    hasPages: (db: string) =>
      `В базе ${db} уже есть страницы. Перенос — в новую базу: --db new-site.db`,
    imported: 'Перенесено в',
    snippets: 'Сниппеты',
    snippetsLeft: (names: string) => `${names} — вызовы остались комментариями`,
    warnings: (n: number) => `Предупреждения (${n}):`,
    current: (version: string) =>
      `Установлена последняя версия: ${PRODUCT} ${version}`,
    available: 'Доступна',
    installed: (version: string) => ` · установлена ${version}`,
    updateWith: 'Обновить:',
    updated: `${PRODUCT} обновлена:`,
    feed: 'Релизы',
    previous: 'Прежняя',
    alias: 'Второе имя',
    pulled: 'Элементы сайта — в папке',
    written: (n: number) => `записано файлов ${n}`,
    unchanged: (n: number) => `без изменений ${n}`,
    agentsMd: 'правила CMS и этого сайта для ИИ-агентов',
    onlyInFolder: 'Только в папке',
    pushed: (n: number) => `В сайт — файлов ${n}`,
    inSync: 'Папка и сайт совпадают',
    checked: (n: number) => `Всё в порядке; при отправке изменится файлов ${n}`,
    notInFolder: 'Нет в папке, в сайте остались',
    pruneHint: 'удалить из сайта — --prune',
    notSaved: (n: number) => `Ничего не сохранено: ошибок ${n}`,
    found: (n: number) => `Найдено ошибок: ${n}`,
    noElementsCommand: (name: string | undefined) =>
      `Нет подкоманды elements ${name ?? ''}. Есть: pull, check, push — cms help elements`,
    noFolder: (dir: string) =>
      `Нет папки ${dir}. Выложить в неё элементы: cms elements pull ${dir}`,
    watching: (dir: string) =>
      `Слежу за ${dir}: сохранённый файл уходит в сайт. Остановить — Ctrl+C`,
    mediaPushed: (n: number) => `В медиатеку — файлов ${n}`,
    mediaInSync: 'Папка и медиатека совпадают',
    mediaChecked: (n: number) =>
      `Всё в порядке; при отправке изменится файлов ${n}`,
    sameFiles: (n: number) => `без изменений ${n}`,
    variantsMade: (n: number) => `вариантов картинок ${n}`,
    altOnly: 'описание',
    keptTitle: 'Нет в папке, но остались — на них ссылаются:',
    keptPages: (ids: string) => `страницы ${ids}`,
    keptSite: 'картинка сайта для соцсетей',
    notInMediaFolder: 'Нет в папке, в медиатеке остались',
    mediaPruneHint: 'удалить из медиатеки — --prune',
    mediaPartly: (n: number) =>
      `Сохранено не всё: ошибок ${n}. Повторите команду — совпавшие файлы она пропустит`,
    noMediaCommand: (name: string | undefined) =>
      `Нет подкоманды media ${name ?? ''}. Есть: push, link, unlink, variants — cms help media`,
    variantsState: (
      inBase: number,
      bytes: string,
      inCache: number,
      pending: number
    ) =>
      `Варианты размеров: в базе — ${inBase} (${bytes}), в кэше на диске — ${inCache}; ждут — ${pending}`,
    variantsRebuilt: (images: number, made: number) =>
      `Заново в кэш: картинок ${images}, вариантов сделано ${made}`,
    variantsNothing: 'В базе нет вариантов, которые можно сделать заново',
    variantsNoCache:
      'Кэша медиатеки на диске нет или в него не записать — варианты остаются в базе',
    variantsHint: 'перенести их в кэш — cms media variants --rebuild',
    noMediaFolder: (dir: string) => `Нет папки ${dir}.`,
    gb: 'ГБ',
    linked: (dir: string, prefix: string) =>
      `Папка ${dir} — в медиатеке под ${prefix}/`,
    linkedSite: (dir: string, prefix: string) =>
      `Папка ${dir} — сайт по адресу /${prefix}/`,
    linkSiteChecked: (dir: string, prefix: string) =>
      `Проверка: папка ${dir} — сайт по адресу /${prefix}/, ничего не записано`,
    skippedSite: (n: number, list: string) =>
      `Не отдаются — тип не для статического сайта: ${n} (${list})`,
    siteFiles:
      'Файлы папки-сайта ищутся на диске на каждый запрос: новые и изменённые видны сразу, повторять команду не нужно',
    unlinkedSite: (prefix: string) =>
      `Папка-сайт ${prefix}/ отвязана: её адреса больше не отвечают; на диске всё осталось`,
    unlinkSiteChecked: (prefix: string) =>
      `Проверка: отвязка папки-сайта ${prefix}/ — её адреса перестанут отвечать`,
    linkSite: 'сайт',
    linkChecked: (dir: string, prefix: string) =>
      `Проверка: папка ${dir} под ${prefix}/, ничего не записано`,
    linkSame: (dir: string, prefix: string) =>
      `Папка ${dir} и медиатека (${prefix}/) совпадают`,
    linkCounts: (added: number, changed: number, removed: number) =>
      `добавлено ${added} · изменено ${changed} · убрано ${removed}`,
    linkDescribed: (n: number) => `описаний ${n}`,
    hashed: (n: number) => `прочитано ради хэша ${n}`,
    skippedType: (n: number, list: string) =>
      `Пропущено — тип не принимает медиатека: ${n} (${list})`,
    skippedEmpty: (n: number) => `Пропущено пустых файлов: ${n}`,
    skippedOutside: (n: number) => `Пропущено ссылок за пределы папки: ${n}`,
    skippedUnreadable: (n: number) => `Не читаются (права?), пропущены: ${n}`,
    servesOriginal: (prefix: string) =>
      `Исходные адреса /${prefix}/… отдаются как есть, без переадресации`,
    notInBackup:
      'Связанная папка не входит в копию базы (cms backup, автокопии): копируйте её отдельно',
    noLinks:
      'Связанных папок нет. Связать: cms media link <папка> --into <приставка>',
    noLinkDir: (dir: string) =>
      `Нет папки ${dir}. Связать: cms media link <папка> --into <приставка>`,
    needPrefix: 'Нужна приставка: cms media unlink <приставка>',
    unlinked: (prefix: string, files: number, variants: number) =>
      `Папка ${prefix}/ отвязана: из медиатеки ушло файлов ${files} и вариантов ${variants}; на диске всё осталось`,
    unlinkChecked: (prefix: string, files: number, variants: number) =>
      `Проверка: отвязка ${prefix}/ уберёт из медиатеки файлов ${files} и вариантов ${variants}`,
    unlinkAlts:
      'Описания картинок папки уходят вместе с ними; страницы с её файлами покажут пустые места',
    linkRow: 'Папка',
    linkLine: (prefix: string, dir: string) => `${prefix}/ ← ${dir}`,
    linkMissing: 'нет на диске',
    linkNotInCopy: 'не в копии базы',
    copyLinks:
      'Связанные папки не входят в копию: скопируйте их отдельно, рядом с копией базы, или снимите копию с ними — cms backup <папка> --folders:',
    copiedWithFolders: 'Копия сайта с папками:',
    bundleExists: (dir: string) =>
      `Папка ${dir} не пуста — выберите другую или новую.`,
    folderCarried: (prefix: string, to: string) => `${prefix}/ → ${to}`,
    folderKept: (prefix: string, to: string) =>
      `${prefix}/ → ${to}: папка уже была, её не трогали`,
    healthy: 'Диагностика ничего не нашла',
    andMore: (n: number) => `и ещё ${n}`,
    siteErrors: (n: number) => `На сайте ошибок: ${n}`,
    noDiagnoseCommand: (name: string) =>
      `Нет подкоманды diagnose ${name}. Есть: redirects, domain — cms help diagnose`,
    noAgentUser:
      'Агент работает от имени пользователя, а их нет. Создайте администратора: cms users add <почта> --role admin',
    mcpReady: (site: string, who: string, role: string) =>
      `MCP: сайт «${site}», агент работает как ${who} (${role}). Сообщения — в stdin, ответы — в stdout.`,
  },
  en: {
    kb: 'KB',
    mb: 'MB',
    decimal: '.',
    noDb: (db: string) =>
      `No database ${db}. Name the file: --db site.db (cms serve creates a new one).`,
    issued: (date: string) => `HTTPS certificate until ${date}:`,
    notIssued: (error: string) => `HTTPS certificate not issued: ${error}`,
    retry: 'Next try in an hour; details are in the manager’s error log.',
    pages: 'Pages',
    elements: 'Elements',
    fields: 'Fields',
    templates: (n: number) => `templates ${n}`,
    components: (n: number) => `components ${n}`,
    scripts: (n: number) => `scripts ${n}`,
    plugins: (n: number) => `plugins ${n}`,
    fieldCount: (n: number) => `fields ${n}`,
    forms: (n: number) => `forms ${n}`,
    values: (n: number) => `values ${n}`,
    run: 'Run:',
    site: 'Site',
    siteLine: (name: string) => `“${name}”`,
    language: (language: string) => `language ${language}`,
    published: (n: number) => `published ${n}`,
    trashed: (n: number) => `in trash ${n}`,
    media: 'Media',
    files: (n: number) => `files ${n}`,
    users: 'Users',
    admins: (n: number) => `administrators ${n}`,
    db: 'Database',
    free: (size: string, share: number) => `${size} free (${share}%)`,
    compactHint: ' (compact: cms compact)',
    schema: 'Schema',
    migrations: (n: number) => `migrations ${n}`,
    last: 'last',
    roles: { admin: 'administrator', editor: 'editor' } as Readonly<
      Record<string, string>
    >,
    noUsers: 'No users. Add one:',
    email: '<email>',
    columns: ['email', 'name', 'role'] as readonly [string, string, string],
    newPassword: 'New password: ',
    again: 'Once more:    ',
    cancelled: 'Cancelled.',
    mismatch: 'The passwords do not match.',
    noTerminal:
      'No terminal for hidden input. Pass the password with --password-stdin.',
    needEmail: (usage: string) => `An email is needed: ${usage}`,
    added: (who: string, role: string) =>
      `${who}, ${role}. Sign in at /manager`,
    noUser: (email: string) =>
      `No user with the email ${email}. List them: cms users`,
    passwordSet: (email: string) =>
      `Password of ${email} changed, all of its sessions are closed.`,
    userRemoved: (email: string) =>
      `${email} removed, their sessions are closed. Their edits stay in the history.`,
    noSubcommand: (name: string | undefined) =>
      `No subcommand users ${name}. There are: add, password, remove (cms help users)`,
    exists: (file: string) => `${file} already exists. Choose another name.`,
    copied: 'Site copy:',
    needCopy: 'A copy file is needed: cms restore <file> --db site.db',
    noFile: (file: string) => `No file ${file}.`,
    restored: 'Site restored into',
    before: 'Previous state:',
    needDump: 'A dump file is needed: cms import-evo <dump.sql> --db site.db',
    hasPages: (db: string) =>
      `${db} already has pages. Import into a new database: --db new-site.db`,
    imported: 'Imported into',
    snippets: 'Snippets',
    snippetsLeft: (names: string) => `${names}: their calls stay as comments`,
    warnings: (n: number) => `Warnings (${n}):`,
    current: (version: string) =>
      `The latest version is installed: ${PRODUCT} ${version}`,
    available: 'Available:',
    installed: (version: string) => ` · installed ${version}`,
    updateWith: 'Update:',
    updated: `${PRODUCT} updated:`,
    feed: 'Releases',
    previous: 'Previous',
    alias: 'Second name',
    pulled: 'Site elements are in',
    written: (n: number) => `${n} files written`,
    unchanged: (n: number) => `${n} unchanged`,
    agentsMd: 'CMS and site rules for AI agents',
    onlyInFolder: 'Only in the folder',
    pushed: (n: number) => `${n} files saved to the site`,
    inSync: 'The folder matches the site',
    checked: (n: number) => `All good; a push would change ${n} files`,
    notInFolder: 'Not in the folder, kept on the site',
    pruneHint: 'delete them from the site with --prune',
    notSaved: (n: number) => `Nothing saved; problems found: ${n}`,
    found: (n: number) => `Problems found: ${n}`,
    noElementsCommand: (name: string | undefined) =>
      `No subcommand elements ${name ?? ''}. There are pull, check, push: cms help elements`,
    noFolder: (dir: string) =>
      `No folder ${dir}. Put the elements there first: cms elements pull ${dir}`,
    watching: (dir: string) =>
      `Watching ${dir}: a saved file goes to the site. Stop with Ctrl+C`,
    mediaPushed: (n: number) => `${n} files saved to the media library`,
    mediaInSync: 'The folder matches the media library',
    mediaChecked: (n: number) => `All good; a push would change ${n} files`,
    sameFiles: (n: number) => `${n} unchanged`,
    variantsMade: (n: number) => `${n} image variants`,
    altOnly: 'description',
    keptTitle: 'Not in the folder but kept, because they are in use:',
    keptPages: (ids: string) => `pages ${ids}`,
    keptSite: 'the site’s social image',
    notInMediaFolder: 'Not in the folder, kept in the media library',
    mediaPruneHint: 'delete them from the library with --prune',
    mediaPartly: (n: number) =>
      `Not everything was saved; problems: ${n}. Run the command again: it skips the files that match`,
    noMediaCommand: (name: string | undefined) =>
      `No subcommand media ${name ?? ''}. There are push, link, unlink, variants: cms help media`,
    variantsState: (
      inBase: number,
      bytes: string,
      inCache: number,
      pending: number
    ) =>
      `Image sizes: in the database ${inBase} (${bytes}), in the disk cache ${inCache}; waiting ${pending}`,
    variantsRebuilt: (images: number, made: number) =>
      `Into the cache again: ${images} images, ${made} variants made`,
    variantsNothing: 'No variants in the database to make again',
    variantsNoCache:
      'There is no writable media cache on disk: the variants stay in the database',
    variantsHint: 'move them to the cache: cms media variants --rebuild',
    noMediaFolder: (dir: string) => `No folder ${dir}.`,
    gb: 'GB',
    linked: (dir: string, prefix: string) =>
      `The folder ${dir} is in the media library under ${prefix}/`,
    linkChecked: (dir: string, prefix: string) =>
      `Check: the folder ${dir} under ${prefix}/, nothing written`,
    linkSame: (dir: string, prefix: string) =>
      `The folder ${dir} matches the media library (${prefix}/)`,
    linkCounts: (added: number, changed: number, removed: number) =>
      `added ${added} · changed ${changed} · removed ${removed}`,
    linkDescribed: (n: number) => `descriptions ${n}`,
    hashed: (n: number) => `read for the hash ${n}`,
    skippedType: (n: number, list: string) =>
      `Skipped, a type the media library does not take: ${n} (${list})`,
    skippedEmpty: (n: number) => `Skipped empty files: ${n}`,
    skippedOutside: (n: number) =>
      `Skipped links that lead out of the folder: ${n}`,
    skippedUnreadable: (n: number) =>
      `Cannot be read (permissions?), skipped: ${n}`,
    servesOriginal: (prefix: string) =>
      `The original addresses /${prefix}/… are served as they are, without a redirect`,
    linkedSite: (dir: string, prefix: string) =>
      `The folder ${dir} is a site at /${prefix}/`,
    linkSiteChecked: (dir: string, prefix: string) =>
      `Check: the folder ${dir} as a site at /${prefix}/, nothing written`,
    skippedSite: (n: number, list: string) =>
      `Not served, a type a static site does not serve: ${n} (${list})`,
    siteFiles:
      'The files of a static site are looked up on disk on every request: new and changed ones show at once, no need to run the command again',
    unlinkedSite: (prefix: string) =>
      `The static site ${prefix}/ is unlinked: its addresses no longer answer; nothing on disk changed`,
    unlinkSiteChecked: (prefix: string) =>
      `Check: unlinking the static site ${prefix}/ stops its addresses from answering`,
    linkSite: 'site',
    notInBackup:
      'A linked folder is not part of the database copy (cms backup, automatic backups): copy it separately',
    noLinks:
      'No linked folders. Link one: cms media link <folder> --into <prefix>',
    noLinkDir: (dir: string) =>
      `No folder ${dir}. Link one: cms media link <folder> --into <prefix>`,
    needPrefix: 'A prefix is needed: cms media unlink <prefix>',
    unlinked: (prefix: string, files: number, variants: number) =>
      `The folder ${prefix}/ is unlinked: ${files} files and ${variants} variants left the media library; nothing on disk changed`,
    unlinkChecked: (prefix: string, files: number, variants: number) =>
      `Check: unlinking ${prefix}/ removes ${files} files and ${variants} variants from the media library`,
    unlinkAlts:
      'The image descriptions of the folder go with them; pages with its files will show empty spots',
    linkRow: 'Folder',
    linkLine: (prefix: string, dir: string) => `${prefix}/ ← ${dir}`,
    linkMissing: 'missing on disk',
    linkNotInCopy: 'not in the database copy',
    copyLinks:
      'Linked folders are not part of the copy: copy them separately, next to the database copy, or take a copy with them (cms backup <folder> --folders):',
    copiedWithFolders: 'Site copy with folders:',
    bundleExists: (dir: string) =>
      `The folder ${dir} is not empty. Choose another or a new one.`,
    folderCarried: (prefix: string, to: string) => `${prefix}/ → ${to}`,
    folderKept: (prefix: string, to: string) =>
      `${prefix}/ → ${to}: the folder was already there and was left as is`,
    healthy: 'Diagnostics found nothing',
    andMore: (n: number) => `and ${n} more`,
    siteErrors: (n: number) => `Errors on the site: ${n}`,
    noDiagnoseCommand: (name: string) =>
      `No subcommand diagnose ${name}. There are redirects and domain: cms help diagnose`,
    noAgentUser:
      'The agent works as a user, and there are none. Add an administrator: cms users add <email> --role admin',
    mcpReady: (site: string, who: string, role: string) =>
      `MCP: site "${site}", the agent works as ${who} (${role}). Messages go to stdin, answers come from stdout.`,
  },
} satisfies Record<Language, unknown>;

type _Say = (typeof _SAY)['ru'];

const _say = (ctx: Pick<Context, 'language'>): _Say => _SAY[ctx.language];

// У работающего сервера свежие данные ещё в журнале WAL рядом с базой: считаем и его.
const _dbSize = (db: string): number =>
  Bun.file(db).size + Bun.file(`${db}-wal`).size;

const _size = (bytes: number, say: _Say): string =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} ${say.kb}`
    : bytes < 1024 ** 3
      ? `${(bytes / 1024 / 1024).toFixed(1).replace('.', say.decimal)} ${say.mb}`
      : `${(bytes / 1024 ** 3).toFixed(1).replace('.', say.decimal)} ${say.gb}`;

// Команды, которые читают сайт, не создают новую пустую базу по опечатке в пути.
const _existingDb = (ctx: Context): Promise<string> =>
  Bun.file(ctx.options.db)
    .exists()
    .then((exists) =>
      exists ? ctx.options.db : _reject(_say(ctx).noDb(ctx.options.db))
    );

// Свой каталог кэша медиатеки — тем командам, что его трогают: сервер, восстановление, агент по MCP.
const _mediaCache = (ctx: Context): { mediaCache?: string } =>
  ctx.options.mediaCache ? { mediaCache: ctx.options.mediaCache } : {};

const _withApp = <T>(
  ctx: Context,
  run: (app: App) => T | Promise<T>
): Promise<T> =>
  _existingDb(ctx).then((path) => {
    const app = createApp({ databasePath: path, ..._mediaCache(ctx) });
    return Promise.resolve()
      .then(() => run(app))
      .finally(() => app.close());
  });

const _row = (paint: Paint, label: string, value: string): string =>
  `  ${padEnd(paint.dim(label), 14)}${value}`;

const _dot = (paint: Paint): string => paint.dim(' · ');

// --- serve ---------------------------------------------------------------

const _BASE: ServeBase = {
  // Восстановление сайта из копии приходит одним телом: база с медиатекой бывает большой. Потолок
  // каждого маршрута API строже и проверяется после входа (manager/interface/api.ts `_BODY_LIMIT`).
  maxRequestBodySize: 2 * 1024 ** 3,
  // Страница ошибки Bun в режиме разработки показывает исходник и пути — посетителю она не нужна.
  development: false,
  // Ошибку — строкой со стеком: объект Bun печатает с куском минифицированного исходника на килобайты.
  error: (error) => (
    console.error(errorLine(error)),
    new Response('Internal Server Error', { status: 500 })
  ),
};

// Каталог ACME: свой (стенд) → тестовый Let's Encrypt → боевой.
const _directory = (options: Options): string =>
  options.acmeDirectory ??
  (options.acmeStaging ? LETS_ENCRYPT.staging : LETS_ENCRYPT.production);

// За прокси на той же машине сервер слушает только её (--host 127.0.0.1): мимо прокси X-Forwarded-* не подделать.
const _base = (options: Options): ServeBase =>
  options.host ? { ..._BASE, hostname: options.host } : _BASE;

// С --domain сервер сам держит HTTPS: HTTP-порт — для проверки и переадресации, сертификат — от Let's Encrypt.
const _listen = (
  ctx: Context,
  app: App,
  domains: readonly string[] | null
): { url: () => string; stop: () => void } =>
  domains
    ? ((httpsPort) =>
        ((secure) => ({
          url: () =>
            secure.secured()
              ? httpsUrl(domains, httpsPort)
              : `http://${domains[0]}${secure.http.port === 80 ? '' : `:${secure.http.port}`}/`,
          stop: secure.stop,
        }))(
          serveSecure({
            app,
            domains,
            port: Number(ctx.options.port),
            httpsPort,
            base: _base(ctx.options),
            issued: (certificate) =>
              ctx.out(
                `${ctx.paint.ok('✓')} ${_say(ctx).issued(certificate.notAfter.slice(0, 10))} ${ctx.paint.path(httpsUrl(domains, httpsPort))}`
              ),
            failed: (error) =>
              ctx.out(
                `${ctx.paint.error('✗')} ${_say(ctx).notIssued(String(error))}\n  ${ctx.paint.dim(_say(ctx).retry)}`
              ),
          })
        ))(Number(ctx.options.httpsPort ?? '443'))
    : ((server) => ({
        url: () => server.url.href,
        stop: () => void server.stop(),
      }))(
        Bun.serve({
          ..._base(ctx.options),
          port: Number(ctx.options.port),
          fetch: app.fetch,
        })
      );

// Новая база встречает на языке системы: приветствие и язык сайта.
const _WELCOME: Readonly<Record<Language, Scaffold>> = {
  ru: WELCOME,
  en: WELCOME_EN,
};

// CMS_RELEASES_URL — уже проверенным; не задан — GitHub.
const _releasesUrl = (options: Options): string =>
  options.releasesUrl
    ? parseReleasesUrl(options.releasesUrl, options.releasesInsecure === true)
    : GITHUB_API;

// Остановка с записью остатка статистики и закрытием базы. На Windows SIGTERM не приходит: там Ctrl+C,
// Ctrl+Break и закрытое окно консоли (SIGHUP), обёртки служб вроде NSSM и WinSW шлют Ctrl+C.
const _STOP_SIGNALS: Readonly<Record<string, readonly NodeJS.Signals[]>> = {
  win32: ['SIGINT', 'SIGBREAK', 'SIGHUP', 'SIGTERM'],
  _: ['SIGINT', 'SIGTERM'],
};

const _serve = (ctx: Context): Promise<void> =>
  Bun.file(ctx.options.db)
    .exists()
    .then((existed) => {
      const domains = ctx.options.domain
        ? parseDomains(ctx.options.domain)
        : null;
      const releasesUrl = _releasesUrl(ctx.options);
      const app = createApp({
        databasePath: ctx.options.db,
        ..._mediaCache(ctx),
        scaffold: _WELCOME[ctx.language],
        trustProxy: ctx.options.trustProxy,
        background: true,
        releasesUrl,
        ...(domains
          ? {
              https: {
                domains,
                email: ctx.options.email ?? '',
                directory: _directory(ctx.options),
              },
            }
          : {}),
      });
      const server = _listen(ctx, app, domains);
      const shutdown = () => (server.stop(), app.close(), process.exit(0));
      (_STOP_SIGNALS[process.platform] ?? _STOP_SIGNALS._!).forEach(
        (signal) => void process.on(signal, shutdown)
      );
      const tree = app.content.drafts.tree();
      const token = app.identity.setup.token();
      const https = app.certificates.status();
      ctx.out(
        motd(
          ctx.paint,
          {
            version: VERSION,
            url: server.url(),
            db: ctx.options.db,
            fresh: !existed,
            pages: tree.length,
            published: tree.filter((_) => _.published && !_.trashed).length,
            trashed: tree.filter((_) => _.trashed).length,
            setupUrl: token
              ? new URL(`/manager/setup?token=${token}`, server.url()).href
              : null,
            ...(https
              ? { https: { notAfter: https.notAfter, staging: https.staging } }
              : {}),
          },
          ctx.language
        )
      );
    });

// --- info ----------------------------------------------------------------

const _schema = (db: string): { count: number; last: string } => {
  const sqlite = new Database(db, { readonly: true });
  const row = sqlite
    .query<{ count: number; last: string | null }, []>(
      'SELECT count(*) AS count, (SELECT id FROM _migrations ORDER BY applied_at DESC, id DESC LIMIT 1) AS last FROM _migrations'
    )
    .get();
  sqlite.close();
  return { count: row?.count ?? 0, last: row?.last ?? '—' };
};

const _VARIANT = /@\d+\.[a-z0-9]+$/;

// Связанная папка в сводке: где лежит, сколько в ней, и что в копию базы она не входит.
const _linkRow = (paint: Paint, say: _Say, link: LinkView): string =>
  _row(
    paint,
    say.linkRow,
    [
      say.linkLine(link.prefix, paint.path(link.dir)),
      ...(link.staticSite ? [say.linkSite] : []),
      say.files(link.files),
      _size(link.bytes, say),
      link.present
        ? paint.warn(say.linkNotInCopy)
        : paint.error(say.linkMissing),
    ].join(_dot(paint))
  );

const _info = (ctx: Context): Promise<void> =>
  _withApp(ctx, (app) => {
    const { paint } = ctx;
    const say = _say(ctx);
    const tree = app.content.drafts.tree();
    const elements = app.design.elements.list();
    const users = app.identity.users.list();
    const settings = app.site.settings.get();
    const kinds = (kind: string) =>
      elements.filter((_) => _.kind === kind).length;
    const links = app.media.links.list();
    return {
      space: app.upkeep.database.status(),
      facts: {
        site: { name: settings.name, language: settings.language },
        pages: {
          total: tree.length,
          published: tree.filter((_) => _.published && !_.trashed).length,
          trashed: tree.filter((_) => _.trashed).length,
        },
        elements: {
          templates: kinds('template'),
          components: kinds('component'),
          scripts: kinds('script'),
          plugins: app.extensions.plugins.list().length,
          fields: app.content.fields.list().length,
        },
        media: app.media.files.list().filter((_) => !_VARIANT.test(_.path))
          .length,
        links: links.map((_) => ({
          prefix: _.prefix,
          dir: _.dir,
          root: _.root,
          present: _.present,
          serveOriginal: _.serveOriginal,
          staticSite: _.staticSite,
          files: _.files,
          bytes: _.bytes,
          syncedAt: _.syncedAt,
          inBackup: false,
        })),
        users: {
          total: users.length,
          admins: users.filter((_) => _.role === 'admin').length,
        },
      },
      lines: [
        _row(
          paint,
          say.site,
          `${say.siteLine(settings.name)}${_dot(paint)}${say.language(settings.language)}`
        ),
        _row(
          paint,
          say.pages,
          [
            pages(tree.length, ctx.language),
            `${paint.ok('●')} ${say.published(tree.filter((_) => _.published && !_.trashed).length)}`,
            say.trashed(tree.filter((_) => _.trashed).length),
          ].join(_dot(paint))
        ),
        _row(
          paint,
          say.elements,
          [
            say.templates(kinds('template')),
            say.components(kinds('component')),
            say.scripts(kinds('script')),
            say.plugins(app.extensions.plugins.list().length),
            say.fieldCount(app.content.fields.list().length),
          ].join(_dot(paint))
        ),
        _row(
          paint,
          say.media,
          say.files(
            app.media.files.list().filter((_) => !_VARIANT.test(_.path)).length
          )
        ),
        ...links.map((_) => _linkRow(paint, say, _)),
        _row(
          paint,
          say.users,
          `${users.length}${_dot(paint)}${say.admins(users.filter((_) => _.role === 'admin').length)}`
        ),
      ],
    };
  }).then(({ facts, lines, space }) =>
    Promise.resolve(_schema(ctx.options.db)).then((schema) =>
      ((say) =>
        ctx.out(
          ctx.options.json
            ? JSON.stringify(
                {
                  db: {
                    path: ctx.options.db,
                    bytes: _dbSize(ctx.options.db),
                    free: space.free,
                    migrations: schema.count,
                    last: schema.last,
                  },
                  ...facts,
                },
                null,
                2
              )
            : [
                '',
                _row(
                  ctx.paint,
                  say.db,
                  `${ctx.paint.path(ctx.options.db)}${_dot(ctx.paint)}${_size(_dbSize(ctx.options.db), say)}${
                    space.free > 0
                      ? `${_dot(ctx.paint)}${say.free(_size(space.free, say), Math.round((space.free / space.size) * 100))}${space.worth ? ctx.paint.dim(say.compactHint) : ''}`
                      : ''
                  }`
                ),
                _row(
                  ctx.paint,
                  say.schema,
                  `${say.migrations(schema.count)}${_dot(ctx.paint)}${say.last} ${ctx.paint.dim(schema.last)}`
                ),
                ...lines,
                '',
              ].join('\n')
        ))(_say(ctx))
    )
  );

// --- users ---------------------------------------------------------------

const _role = (say: _Say, role: string): string => say.roles[role] ?? role;

const _list = (ctx: Context): Promise<void> =>
  _withApp(ctx, (app) => app.identity.users.list()).then((users) =>
    ((say) =>
      ctx.out(
        ctx.options.json
          ? JSON.stringify(users, null, 2)
          : users.length === 0
            ? `${say.noUsers} ${ctx.paint.bold(PROGRAM)} ${ctx.paint.command('users add')} ${ctx.paint.dim(say.email)}`
            : [
                ctx.paint.dim(
                  `  ${padEnd('id', 5)}${padEnd(say.columns[0], 30)}${padEnd(say.columns[1], 22)}${say.columns[2]}`
                ),
                ...users.map(
                  (_) =>
                    `  ${padEnd(String(_.id), 5)}${padEnd(_.email, 30)}${padEnd(_.name, 22)}${
                      _.role === 'admin'
                        ? ctx.paint.accent(_role(say, _.role))
                        : _role(say, _.role)
                    }`
                ),
              ].join('\n')
      ))(_say(ctx))
  );

// Пароль: из stdin для скриптов, в терминале — скрыто и дважды, иначе — объясняем, как передать.
const _password = (ctx: Context): Promise<string> =>
  ((say) =>
    ctx.options.passwordStdin
      ? readStdin()
          .text()
          .then((_) => _.replace(/\r?\n$/, ''))
      : ctx.tty
        ? promptHidden(say.newPassword, say.cancelled).then((first) =>
            promptHidden(say.again, say.cancelled).then((second) =>
              first === second ? first : _reject(say.mismatch)
            )
          )
        : _reject(say.noTerminal))(_say(ctx));

const _email = (ctx: Context, usage: string): Promise<string> =>
  ctx.args[1]
    ? Promise.resolve(ctx.args[1])
    : _reject(_say(ctx).needEmail(usage));

const _add = (ctx: Context): Promise<void> =>
  _email(ctx, `cms users add ${_say(ctx).email}`).then((email) =>
    _existingDb(ctx).then(
      pipe(
        () => _password(ctx),
        (password) =>
          _withApp(ctx, (app) =>
            app.identity.users.create({
              email,
              name: ctx.options.name,
              role:
                ctx.options.role ??
                (app.identity.users.list().length === 0 ? 'admin' : 'editor'),
              password,
            })
          ),
        (user) =>
          ctx.out(
            `${ctx.paint.ok('✓')} ${_say(ctx).added(`${user.name} <${user.email}>`, _role(_say(ctx), user.role))}`
          )
      )
    )
  );

const _setPassword = (ctx: Context): Promise<void> =>
  _email(ctx, `cms users password ${_say(ctx).email}`).then((email) =>
    _withApp(ctx, (app) =>
      app.identity.users
        .list()
        .find((_) => _.email === email.trim().toLowerCase())
    ).then(
      pipe(
        (user) => user ?? _reject(_say(ctx).noUser(email)),
        (user) =>
          _password(ctx).then((password) =>
            _withApp(ctx, (app) =>
              app.identity.users.setPassword(user.id, password)
            )
          ),
        (user) =>
          ctx.out(`${ctx.paint.ok('✓')} ${_say(ctx).passwordSet(user.email)}`)
      )
    )
  );

const _removeUser = (ctx: Context): Promise<void> =>
  _email(ctx, `cms users remove ${_say(ctx).email}`).then((email) =>
    _withApp(ctx, (app) =>
      ((user) =>
        user === undefined
          ? _reject(_say(ctx).noUser(email))
          : (app.identity.users.remove(user.id), user))(
        app.identity.users
          .list()
          .find((_) => _.email === email.trim().toLowerCase())
      )
    ).then((user) =>
      ctx.out(`${ctx.paint.ok('✓')} ${_say(ctx).userRemoved(user.email)}`)
    )
  );

const _USERS: Readonly<Record<string, (ctx: Context) => Promise<void>>> = {
  list: _list,
  add: _add,
  password: _setPassword,
  remove: _removeUser,
};

const _users = (ctx: Context): Promise<void> =>
  (
    _USERS[ctx.args[0] ?? 'list'] ??
    (() => _reject(_say(ctx).noSubcommand(ctx.args[0])))
  )(ctx);

// --- elements ------------------------------------------------------------

const _folderOf = (ctx: Context): string => ctx.args[1] ?? '.';

const _folder = (ctx: Context, dir: string): Promise<Files> =>
  readFolder(dir).then(undefined, () => _reject(_say(ctx).noFolder(dir)));

const _where = (problem: Problem): string =>
  problem.line === undefined
    ? problem.file
    : `${problem.file}:${problem.line}:${problem.column ?? 1}`;

const _pushLines = (ctx: Context, report: PushReport): string[] =>
  ((say, paint, count) => [
    ...(report.problems.length > 0
      ? report.problems.map(
          (_) =>
            `${paint.error('✗')} ${paint.path(_where(_))}  ${_.message.replace(/\s*\n\s*/g, ' ')} ${paint.dim(_.code)}`
        )
      : [
          `${paint.ok('✓')} ${count === 0 ? say.inSync : report.saved ? say.pushed(count) : say.checked(count)}`,
          ...report.added.map((_) => `  ${paint.ok('+')} ${_}`),
          ...report.changed.map((_) => `  ${paint.warn('~')} ${_}`),
          ...report.removed.map((_) => `  ${paint.error('-')} ${_}`),
        ]),
    ...(report.missing.length > 0
      ? [
          `  ${paint.dim(`${say.notInFolder}: ${report.missing.join(', ')}; ${say.pruneHint}`)}`,
        ]
      : []),
  ])(
    _say(ctx),
    ctx.paint,
    report.added.length + report.changed.length + report.removed.length
  );

// Ошибки — в stdout вместе с итогом, код выхода 1: так их видят и человек, и агент.
const _reported =
  (ctx: Context, dryRun: boolean) =>
  (report: PushReport): Promise<void> => (
    ctx.out(
      ctx.options.json
        ? JSON.stringify(report, null, 2)
        : _pushLines(ctx, report).join('\n')
    ),
    report.problems.length > 0
      ? _reject(
          (dryRun ? _say(ctx).found : _say(ctx).notSaved)(
            report.problems.length
          )
        )
      : Promise.resolve()
  );

const _send = (ctx: Context, dryRun: boolean): Promise<void> =>
  ((dir) =>
    _withApp(ctx, (app) =>
      _folder(ctx, dir).then((folder) =>
        push(app, folder, { prune: ctx.options.prune, dryRun })
      )
    ).then(_reported(ctx, dryRun)))(_folderOf(ctx));

// Сохранённый файл — в сайт; молчим, если отправлять нечего. Сервер на той же базе подхватит сам.
const _watching = (ctx: Context): Promise<void> =>
  ((dir) =>
    _existingDb(ctx).then((path) =>
      _folder(ctx, dir).then(
        () =>
          new Promise<void>(() => {
            const app = createApp({ databasePath: path });
            let timer: ReturnType<typeof setTimeout> | undefined;
            const run = (): Promise<void> =>
              readFolder(dir)
                .then(
                  (folder) => (app.follow(), push(app, folder, ctx.options))
                )
                .then(
                  (report) =>
                    void (
                      (report.problems.length > 0 ||
                        report.added.length +
                          report.changed.length +
                          report.removed.length >
                          0) &&
                      ctx.out(
                        [
                          ctx.paint.dim(new Date().toLocaleTimeString()),
                          ..._pushLines(ctx, report),
                        ].join('\n')
                      )
                    ),
                  (error) => ctx.out(explain(error, ctx.language))
                );
            ctx.out(_say(ctx).watching(dir));
            void run();
            watch(dir, { recursive: true }, () => {
              clearTimeout(timer);
              timer = setTimeout(run, 150);
            });
          })
      )
    ))(_folderOf(ctx));

const _pull = (ctx: Context): Promise<void> =>
  ((dir) =>
    _withApp(ctx, (app) =>
      Bun.file(join(dir, 'CLAUDE.md'))
        .exists()
        .then((claude) =>
          pull(
            app,
            dir,
            new Map([
              [
                'AGENTS.md',
                agentsGuide(app, {
                  db: relative(resolve(dir), resolve(ctx.options.db)),
                  program: PROGRAM,
                }),
              ],
              ...(claude ? [] : [['CLAUDE.md', CLAUDE_MD] as const]),
            ])
          )
        )
    ).then((report) =>
      ((say, paint) =>
        ctx.out(
          ctx.options.json
            ? JSON.stringify(report, null, 2)
            : [
                `${paint.ok('✓')} ${say.pulled} ${paint.path(dir)}: ${say.written(report.written.length)}${_dot(paint)}${say.unchanged(report.same)}`,
                `  ${paint.bold('AGENTS.md')} ${paint.dim(`— ${say.agentsMd}`)}`,
                ...(report.extra.length > 0
                  ? [
                      `  ${paint.dim(`${say.onlyInFolder}: ${report.extra.join(', ')}`)}`,
                    ]
                  : []),
              ].join('\n')
        ))(_say(ctx), ctx.paint)
    ))(_folderOf(ctx));

const _ELEMENTS: Readonly<Record<string, (ctx: Context) => Promise<void>>> = {
  pull: _pull,
  check: (ctx) => _send(ctx, true),
  // push --dry-run — то же, что check: с --prune видно, что удалится, ничего не записано.
  push: (ctx) =>
    ctx.options.watch
      ? _watching(ctx)
      : _send(ctx, ctx.options.dryRun === true),
};

const _elements = (ctx: Context): Promise<void> =>
  (
    _ELEMENTS[ctx.args[0] ?? ''] ??
    (() => _reject(_say(ctx).noElementsCommand(ctx.args[0])))
  )(ctx);

// --- media -----------------------------------------------------------------

const _keptLine = (say: _Say, kept: KeptFile): string =>
  `    ${kept.path} — ${[
    ...(kept.pages.length > 0
      ? [say.keptPages(kept.pages.map((_) => _.id).join(', '))]
      : []),
    ...(kept.site ? [say.keptSite] : []),
    ...kept.elements,
  ].join('; ')}`;

const _mediaLines = (ctx: Context, report: MediaPushReport): string[] =>
  ((say, paint, count) => [
    ...(report.problems.length > 0
      ? report.problems.map(
          (_) =>
            `${paint.error('✗')} ${paint.path(_where(_))}  ${_.message.replace(/\s*\n\s*/g, ' ')} ${paint.dim(_.code)}`
        )
      : [
          `${paint.ok('✓')} ${count === 0 ? say.mediaInSync : report.saved ? say.mediaPushed(count) : say.mediaChecked(count)}${[
            ...(report.variants > 0 ? [say.variantsMade(report.variants)] : []),
            ...(report.same > 0 && count > 0
              ? [say.sameFiles(report.same)]
              : []),
          ]
            .map((_) => `${_dot(paint)}${paint.dim(_)}`)
            .join('')}`,
          ...report.added.map((_) => `  ${paint.ok('+')} ${_}`),
          ...report.changed.map((_) => `  ${paint.warn('~')} ${_}`),
          ...report.described.map(
            (_) => `  ${paint.warn('~')} ${_} ${paint.dim(`(${say.altOnly})`)}`
          ),
          ...report.removed.map((_) => `  ${paint.error('-')} ${_}`),
        ]),
    ...(report.kept.length > 0
      ? [
          `  ${paint.dim(say.keptTitle)}`,
          ...report.kept.map((_) => paint.dim(_keptLine(say, _))),
        ]
      : []),
    ...(report.missing.length > 0
      ? [
          `  ${paint.dim(`${say.notInMediaFolder}: ${report.missing.join(', ')}; ${say.mediaPruneHint}`)}`,
        ]
      : []),
  ])(
    _say(ctx),
    ctx.paint,
    report.added.length +
      report.changed.length +
      report.described.length +
      report.removed.length
  );

// Ошибки папки — ничего не записано; сбой записи посреди отправки — записано не всё, повтор доделает.
const _mediaReported =
  (ctx: Context) =>
  (report: MediaPushReport): Promise<void> => (
    ctx.out(
      ctx.options.json
        ? JSON.stringify(report, null, 2)
        : _mediaLines(ctx, report).join('\n')
    ),
    report.problems.length === 0
      ? Promise.resolve()
      : _reject(
          (report.added.length + report.changed.length > 0 &&
            !ctx.options.dryRun
            ? _say(ctx).mediaPartly
            : ctx.options.dryRun
              ? _say(ctx).found
              : _say(ctx).notSaved)(report.problems.length)
        )
  );

const _mediaPush = (ctx: Context): Promise<void> =>
  ((dir) =>
    Promise.resolve(ctx.options.into ?? '')
      .then(parseInto)
      .then((into) =>
        attempt(
          () => statSync(dir).isDirectory(),
          () => false
        )
          ? _withApp(ctx, (app) =>
              readMediaFolder(dir, into).then((folder) =>
                pushMedia(app, folder, {
                  prune: ctx.options.prune,
                  dryRun: ctx.options.dryRun,
                })
              )
            )
          : _reject(_say(ctx).noMediaFolder(dir))
      )
      .then(_mediaReported(ctx)))(_folderOf(ctx));

// Список изменений — по файлу, пока он короткий; первая связка тысяч файлов — только числами.
const _LISTED = 20;

const _skippedLines = (
  say: _Say,
  paint: Paint,
  skipped: readonly SkippedFile[],
  staticSite = false
): string[] =>
  ((types, empty, outside, unreadable) =>
    [
      ...(types.length > 0
        ? [
            (staticSite ? say.skippedSite : say.skippedType)(
              types.length,
              [
                ...types
                  .map((_) =>
                    _.file.includes('.')
                      ? `.${_.file.slice(_.file.lastIndexOf('.') + 1).toLowerCase()}`
                      : _.file.slice(_.file.lastIndexOf('/') + 1)
                  )
                  .reduce(
                    (counts, _) => counts.set(_, (counts.get(_) ?? 0) + 1),
                    new Map<string, number>()
                  ),
              ]
                .toSorted((a, b) => b[1] - a[1])
                .slice(0, 6)
                .map(({ 0: kind, 1: n }) => `${kind} ${n}`)
                .join(', ')
            ),
          ]
        : []),
      ...(empty > 0 ? [say.skippedEmpty(empty)] : []),
      ...(outside > 0 ? [say.skippedOutside(outside)] : []),
      ...(unreadable > 0 ? [say.skippedUnreadable(unreadable)] : []),
    ].map((_) => `  ${paint.dim(_)}`))(
    skipped.filter((_) => _.reason === 'type'),
    skipped.filter((_) => _.reason === 'empty').length,
    skipped.filter((_) => _.reason === 'outside').length,
    skipped.filter((_) => _.reason === 'unreadable').length
  );

const _linkLines = (ctx: Context, report: MediaLinkReport): string[] =>
  ((say, paint, count) => [
    ...(report.problems.length > 0
      ? report.problems.map(
          (_) =>
            `${paint.error('✗')} ${paint.path(_where(_))}  ${_.message} ${paint.dim(_.code)}`
        )
      : [
          `${paint.ok('✓')} ${
            report.staticSite
              ? (report.saved ? say.linkedSite : say.linkSiteChecked)(
                  report.dir,
                  report.prefix
                )
              : !report.saved
                ? say.linkChecked(report.dir, report.prefix)
                : count === 0 && !report.created
                  ? say.linkSame(report.dir, report.prefix)
                  : say.linked(report.dir, report.prefix)
          }${[
            say.files(report.files),
            _size(report.bytes, say),
            ...(report.variants > 0 ? [say.variantsMade(report.variants)] : []),
          ]
            .map((_) => `${_dot(paint)}${paint.dim(_)}`)
            .join('')}`,
          ...(count > 0
            ? [
                `  ${say.linkCounts(report.added.length, report.changed.length, report.removed.length)}${[
                  ...(report.described.length > 0
                    ? [say.linkDescribed(report.described.length)]
                    : []),
                  ...(report.same > 0 ? [say.sameFiles(report.same)] : []),
                  ...(report.hashed > 0 ? [say.hashed(report.hashed)] : []),
                ]
                  .map((_) => `${_dot(paint)}${paint.dim(_)}`)
                  .join('')}`,
              ]
            : []),
          ...(count <= _LISTED
            ? [
                ...report.added.map((_) => `  ${paint.ok('+')} ${_}`),
                ...report.changed.map((_) => `  ${paint.warn('~')} ${_}`),
                ...report.described.map(
                  (_) =>
                    `  ${paint.warn('~')} ${_} ${paint.dim(`(${say.altOnly})`)}`
                ),
                ...report.removed.map((_) => `  ${paint.error('-')} ${_}`),
              ]
            : []),
          ..._skippedLines(say, paint, report.skipped, report.staticSite),
          ...(report.serveOriginal
            ? [`  ${paint.dim(say.servesOriginal(report.prefix))}`]
            : []),
          ...(report.staticSite && report.created && report.saved
            ? [`  ${paint.dim(say.siteFiles)}`]
            : []),
          ...(report.created && report.saved
            ? [`  ${paint.warn('!')} ${say.notInBackup}`]
            : []),
        ]),
  ])(
    _say(ctx),
    ctx.paint,
    report.added.length +
      report.changed.length +
      report.described.length +
      report.removed.length
  );

const _linkReported =
  (ctx: Context) =>
  (reports: readonly MediaLinkReport[]): Promise<void> =>
    ((problems) => (
      ctx.out(
        ctx.options.json
          ? JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2)
          : reports.length === 0
            ? _say(ctx).noLinks
            : reports.flatMap((_) => _linkLines(ctx, _)).join('\n')
      ),
      problems > 0
        ? _reject(
            (ctx.options.dryRun ? _say(ctx).found : _say(ctx).notSaved)(
              problems
            )
          )
        : Promise.resolve()
    ))(reports.reduce((sum, _) => sum + _.problems.length, 0));

// С папкой — связать её или сверить; без папки — сверить все связанные (или одну, --into) там, где они записаны.
const _mediaLink = (ctx: Context): Promise<void> =>
  ((dir, options) =>
    (dir === undefined
      ? _withApp(ctx, (app) => relinkMedia(app, options))
      : attempt(
            () => statSync(dir).isDirectory(),
            () => false
          )
        ? _withApp(ctx, (app) => linkMedia(app, dir, options).then((_) => [_]))
        : _reject(_say(ctx).noLinkDir(dir))
    ).then(_linkReported(ctx)))(ctx.args[1], {
    ...(ctx.options.into ? { into: ctx.options.into } : {}),
    ...(ctx.options.serveOriginal === undefined
      ? {}
      : { serveOriginal: ctx.options.serveOriginal }),
    ...(ctx.options.staticSite ? { staticSite: true } : {}),
    ...(ctx.options.dryRun ? { dryRun: true } : {}),
  });

const _mediaUnlink = (ctx: Context): Promise<void> =>
  (ctx.args[1] ? Promise.resolve(ctx.args[1]) : _reject(_say(ctx).needPrefix))
    .then((prefix) =>
      _withApp(ctx, (app) =>
        unlinkMedia(app, prefix, { dryRun: ctx.options.dryRun })
      )
    )
    .then(
      (report) =>
        void ctx.out(
          ctx.options.json
            ? JSON.stringify(report, null, 2)
            : report.staticSite
              ? `${ctx.paint.ok('✓')} ${(report.saved ? _say(ctx).unlinkedSite : _say(ctx).unlinkSiteChecked)(report.prefix)}`
              : [
                  `${ctx.paint.ok('✓')} ${(report.saved ? _say(ctx).unlinked : _say(ctx).unlinkChecked)(report.prefix, report.removed.length, report.variants)}`,
                  `  ${ctx.paint.dim(_say(ctx).unlinkAlts)}`,
                ].join('\n')
        )
    );

// Где лежат варианты размеров: в базе (сделаны до кэша или загружены своими) и в кэше на диске.
const _variantsState = (app: App) =>
  ((variants) => ({
    inBase: variants.filter((_) => _.linked === undefined),
    inCache: variants.filter((_) => _.linked !== undefined).length,
    pending: app.media.variants.pending(),
  }))(app.media.files.list().filter((_) => /@\d+\.[a-z0-9]+$/.test(_.path)));

// cms media variants [--rebuild]: сводка; с --rebuild — варианты из базы заново сервером, в кэш.
const _mediaVariants = (ctx: Context): Promise<void> =>
  _withApp(ctx, (app) =>
    ((queued) =>
      ((queued ?? 0) > 0 ? app.media.variants.run() : Promise.resolve(0)).then(
        (made) => ({ queued, made, state: _variantsState(app) })
      ))(ctx.options.rebuild ? app.media.variants.rebuild() : null)
  ).then(({ queued, made, state }) =>
    ((say, paint) =>
      ctx.out(
        [
          ...(queued === null
            ? []
            : [
                queued > 0
                  ? `${paint.ok('✓')} ${say.variantsRebuilt(queued, made)}`
                  : `${paint.warn('!')} ${state.inBase.length > 0 ? say.variantsNoCache : say.variantsNothing}`,
              ]),
          `  ${say.variantsState(
            state.inBase.length,
            _size(
              state.inBase.reduce((sum, _) => sum + _.size, 0),
              say
            ),
            state.inCache,
            state.pending
          )}`,
          ...(queued === null && state.inBase.length > 0
            ? [`  ${paint.dim(say.variantsHint)}`]
            : []),
        ].join('\n')
      ))(_say(ctx), ctx.paint)
  );

const _MEDIA: Readonly<Record<string, (ctx: Context) => Promise<void>>> = {
  push: _mediaPush,
  link: _mediaLink,
  unlink: _mediaUnlink,
  variants: _mediaVariants,
};

const _media = (ctx: Context): Promise<void> =>
  (
    _MEDIA[ctx.args[0] ?? ''] ??
    (() => _reject(_say(ctx).noMediaCommand(ctx.args[0])))
  )(ctx);

// --- diagnose --------------------------------------------------------------

const _SEVERITY: Readonly<Record<string, (paint: Paint) => string>> = {
  error: (paint) => paint.error('✗'),
  warning: (paint) => paint.warn('!'),
  info: (paint) => paint.dim('i'),
};

const _ITEMS_SHOWN = 5;

const _findingLines = (paint: Paint, say: _Say, finding: Finding): string[] => [
  `${(_SEVERITY[finding.severity] ?? _SEVERITY.info!)(paint)} ${paint.bold(finding.title)}${finding.count > 1 ? paint.dim(` · ${finding.count}`) : ''}`,
  `  ${paint.dim(finding.hint)}`,
  ...finding.items
    .slice(0, _ITEMS_SHOWN)
    .map(
      (_) =>
        `  ${paint.dim('•')} ${_.label}${_.detail ? paint.dim(` — ${_.detail}`) : ''}`
    ),
  ...(finding.count > _ITEMS_SHOWN
    ? [`  ${paint.dim(say.andMore(finding.count - _ITEMS_SHOWN))}`]
    : []),
];

// Ошибки — код выхода 1: проверку можно поставить в CI или cron.
const _diagnoseSite = (ctx: Context): Promise<void> =>
  _withApp(ctx, (app) => app.diagnostics.report(true, ctx.language)).then(
    (report) =>
      ((say, errors) => (
        ctx.out(
          ctx.options.json
            ? JSON.stringify(report, null, 2)
            : report.findings.length === 0
              ? `${ctx.paint.ok('✓')} ${say.healthy}`
              : report.findings
                  .flatMap((_) => ['', ..._findingLines(ctx.paint, say, _)])
                  .slice(1)
                  .join('\n')
        ),
        errors > 0 ? _reject(say.siteErrors(errors)) : Promise.resolve()
      ))(
        _say(ctx),
        report.findings.filter((_) => _.severity === 'error').length
      )
  );

const _DIAGNOSE: Readonly<Record<string, (ctx: Context) => Promise<void>>> = {
  site: _diagnoseSite,
  redirects: (ctx) => runRedirects(ctx),
  domain: (ctx) => runDomain(ctx),
};

const _diagnose = (ctx: Context): Promise<void> =>
  (
    _DIAGNOSE[ctx.args[0] ?? 'site'] ??
    (() => _reject(_say(ctx).noDiagnoseCommand(ctx.args[0] ?? '')))
  )(ctx);

// --- mcp -------------------------------------------------------------------

// От чьего имени агент: --user, иначе первый администратор.
const _agentUser = (ctx: Context, app: App): Promise<UserView> =>
  ((users) =>
    ((user) =>
      user
        ? Promise.resolve(user)
        : _reject(
            ctx.options.user
              ? _say(ctx).noUser(ctx.options.user)
              : _say(ctx).noAgentUser
          ))(
      ctx.options.user
        ? users.find((_) => _.email === ctx.options.user!.trim().toLowerCase())
        : users.find((_) => _.role === 'admin')
    ))(app.identity.users.list());

// Сообщения MCP по stdio — строками JSON; кусок без перевода строки ждёт продолжения.
const _lines = (): TransformStream<string, string> => {
  let rest = '';
  return new TransformStream({
    transform: (chunk, controller) =>
      ((parts) => (
        (rest = parts.pop() ?? ''),
        parts
          .filter((_) => _.trim() !== '')
          .forEach((_) => void controller.enqueue(_))
      ))(`${rest}${chunk}`.split('\n')),
    flush: (controller) => void (rest.trim() && controller.enqueue(rest)),
  });
};

const _PARSE_ERROR = {
  jsonrpc: '2.0',
  id: null,
  error: { code: -32700, message: 'Parse error' },
};

// stdout — только ответы протокола: всё для человека идёт в stderr.
const _answer = (reply: unknown): void =>
  void (reply !== null && process.stdout.write(`${JSON.stringify(reply)}\n`));

const _mcp = (ctx: Context): Promise<void> =>
  _existingDb(ctx).then((path) => {
    const app = createApp({ databasePath: path, ..._mediaCache(ctx) });
    return (
      _agentUser(ctx, app)
        // Один процесс — один сеанс агента: прочитал заявки — код и настройки до конца процесса закрыты.
        .then((user) => ({ user, session: defineAgentSession() }))
        .then(
          ({ user, session }) => (
            process.stderr.write(
              `${named(PROGRAM)(_say(ctx).mcpReady(app.site.settings.get().name, user.email, user.role))}\n`
            ),
            Bun.stdin
              .stream()
              .pipeThrough(new TextDecoderStream())
              .pipeThrough(_lines())
              .pipeTo(
                new WritableStream({
                  write: (line) =>
                    ((message) =>
                      message === _PARSE_ERROR
                        ? _answer(_PARSE_ERROR)
                        : app.mcp(message, user, session).then(_answer))(
                      attempt(
                        () => JSON.parse(line) as unknown,
                        () => _PARSE_ERROR
                      )
                    ),
                })
              )
          )
        )
        .finally(() => app.close())
    );
  });

// --- backup и import-evo ---------------------------------------------------

const _today = (): string => new Date().toISOString().slice(0, 10);

const _backup = (ctx: Context): Promise<void> =>
  ctx.options.folders ? _backupFolders(ctx) : _backupFile(ctx);

const _backupFile = (ctx: Context): Promise<void> =>
  ((target) =>
    Bun.file(target)
      .exists()
      .then((exists) =>
        exists
          ? _reject(_say(ctx).exists(target))
          : _withApp(
              ctx,
              (app) =>
                // Имя с .json — записи текстом, иначе — файл базы.
                (
                  target.endsWith('.json')
                    ? writePrivate(
                        target,
                        JSON.stringify(app.archive(), null, 2)
                      )
                    : app.backup(target),
                  Promise.resolve(app.media.links.list())
                )
            )
      )
      .then((links) =>
        ((say, paint) =>
          ctx.out(
            [
              `${paint.ok('✓')} ${say.copied} ${paint.path(target)}${_dot(paint)}${_size(Bun.file(target).size, say)}`,
              // Байты связанных папок — на диске, в копии базы только их строки (ADR 0065).
              ...(links.length > 0
                ? [
                    `  ${paint.warn('!')} ${say.copyLinks}`,
                    ...links.map(
                      (_) =>
                        `    ${say.linkLine(_.prefix, paint.path(_.dir))}${_dot(paint)}${say.files(_.files)}${_dot(paint)}${_size(_.bytes, say)}`
                    ),
                  ]
                : []),
            ].join('\n')
          ))(_say(ctx), ctx.paint)
      ))(ctx.args[0] ?? `cms-${_today()}.db`);

// Перенесённые папки: куда легли, сколько в них, а уже лежавшие — как есть.
const _carriedLines = (
  ctx: Context,
  carried: readonly CarriedFolder[]
): string[] =>
  ((say, paint) =>
    carried.map((_) =>
      _.copied
        ? `  ${paint.ok('✓')} ${say.folderCarried(_.prefix, paint.path(_.to))}${_dot(paint)}${say.files(_.files)}${_dot(paint)}${_size(_.bytes, say)}`
        : `  ${paint.warn('!')} ${say.folderKept(_.prefix, paint.path(_.to))}`
    ))(_say(ctx), ctx.paint);

// Копия для переезда (`--folders`): в папке — site.db и связанные папки рядом с ней, записанные от неё.
// Кэш медиатеки копии не нужен: варианты сервер сделает на новом месте.
const _backupFolders = (ctx: Context): Promise<void> =>
  ((dir, copy) =>
    (existsSync(dir) && readdirSync(dir).length > 0
      ? _reject(_say(ctx).bundleExists(dir))
      : (mkdirSync(dir, { recursive: true }),
        _withApp(ctx, (app) => app.backup(copy)))
    )
      .then(() =>
        ((app) =>
          carryFolders(app, dirname(resolve(ctx.options.db)), dir).finally(
            () => (
              app.close(),
              ((cache) =>
                void (
                  cache && rmSync(cache, { recursive: true, force: true })
                ))(mediaCacheDir(copy))
            )
          ))(createApp({ databasePath: copy }))
      )
      .then((carried) =>
        ((say, paint) =>
          ctx.out(
            [
              `${paint.ok('✓')} ${say.copiedWithFolders} ${paint.path(dir)}${_dot(paint)}site.db ${_size(Bun.file(copy).size, say)}`,
              ..._carriedLines(ctx, carried),
            ].join('\n')
          ))(_say(ctx), ctx.paint)
      ))(
    resolve(ctx.args[0] ?? `cms-${_today()}`),
    join(resolve(ctx.args[0] ?? `cms-${_today()}`), 'site.db')
  );

// Восстановление: база может быть и новой — так сайт переезжает на другой сервер. Папка копии с
// `--folders` — база из неё, связанные папки — рядом с восстановленной базой.
const _restore = (ctx: Context): Promise<void> =>
  (ctx.args[0] ? Promise.resolve(ctx.args[0]) : _reject(_say(ctx).needCopy))
    .then((given) =>
      ((bundle) => ({
        file: bundle ? join(given, 'site.db') : given,
        bundle: bundle ? resolve(given) : null,
      }))(
        attempt(
          () => statSync(given).isDirectory(),
          () => false
        )
      )
    )
    .then(({ file, bundle }) =>
      Bun.file(file)
        .exists()
        .then((exists) =>
          exists ? Bun.file(file).bytes() : _reject(_say(ctx).noFile(file))
        )
        .then((bytes) => {
          const app = createApp({
            databasePath: ctx.options.db,
            ..._mediaCache(ctx),
          });
          return app
            .restore(bytes)
            .then((report) =>
              (bundle
                ? carryFolders(app, bundle, dirname(resolve(ctx.options.db)))
                : Promise.resolve([])
              ).then((carried) =>
                ctx.out(
                  [
                    `${ctx.paint.ok('✓')} ${_say(ctx).restored} ${ctx.paint.path(ctx.options.db)}${_dot(ctx.paint)}${pages(report.pages, ctx.language)}`,
                    ...(report.savedTo
                      ? [
                          `  ${ctx.paint.dim(_say(ctx).before)} ${ctx.paint.path(report.savedTo)}`,
                        ]
                      : []),
                    ..._carriedLines(ctx, carried),
                  ].join('\n')
                )
              )
            )
            .finally(() => app.close());
        })
    );

const _import = (ctx: Context): Promise<void> =>
  (ctx.args[0]
    ? Promise.resolve(ctx.args[0])
    : _reject(_say(ctx).needDump)
  ).then(
    pipe(
      (dump) =>
        Bun.file(dump)
          .exists()
          .then((exists) =>
            exists ? Bun.file(dump).text() : _reject(_say(ctx).noFile(dump))
          ),
      (sql) =>
        ((app) =>
          Promise.resolve()
            .then(() =>
              app.content.isEmpty()
                ? importEvo(app, parseDump(sql))
                : _reject(_say(ctx).hasPages(ctx.options.db))
            )
            .finally(() => app.close()))(
          createApp({ databasePath: ctx.options.db })
        ),
      (report) =>
        ((say) =>
          ctx.out(
            [
              `${ctx.paint.ok('✓')} ${say.imported} ${ctx.paint.path(ctx.options.db)}:`,
              _row(ctx.paint, say.pages, String(report.pages)),
              _row(
                ctx.paint,
                say.elements,
                `${say.templates(report.templates)}${_dot(ctx.paint)}${say.components(report.components)}`
              ),
              _row(
                ctx.paint,
                say.fields,
                `${report.fields}${_dot(ctx.paint)}${say.values(report.values)}`
              ),
              ...(report.snippets.length > 0
                ? [
                    _row(
                      ctx.paint,
                      ctx.paint.warn(say.snippets),
                      say.snippetsLeft(report.snippets.join(', '))
                    ),
                  ]
                : []),
              ...(report.warnings.length > 0
                ? [
                    '',
                    ctx.paint.warn(say.warnings(report.warnings.length)),
                    ...report.warnings.map(
                      (_) => `  ${ctx.paint.dim('•')} ${_}`
                    ),
                  ]
                : []),
              '',
              `${say.run} ${ctx.paint.bold(PROGRAM)} ${ctx.paint.flag('--db')} ${ctx.options.db}`,
            ].join('\n')
          ))(_say(ctx))
    )
  );

// --- справка ---------------------------------------------------------------

/** Нет такой команды: подсказка с ближайшей и путь к списку. */
export var unknownCommand = (name: string, language: Language): CliError =>
  cliError(unknownText(name, language));

export var helpFor = (
  paint: Paint,
  name: string | undefined,
  language: Language
): Promise<string> =>
  (name === undefined
    ? Promise.resolve(overview(paint, language))
    : ((help) =>
        help
          ? Promise.resolve(commandHelp(paint, help, language))
          : Promise.reject(unknownCommand(name, language)))(
        COMMANDS[language].find((_) => _.name === name)
      )
  ).then(named(PROGRAM));

// --- update ----------------------------------------------------------------

const _UPDATE: Readonly<
  Record<
    UpdateResult['status'],
    (paint: Paint, result: UpdateResult, say: _Say) => string
  >
> = {
  current: (paint, _, say) => `${paint.ok('✓')} ${say.current(_.current)}`,
  available: (paint, _, say) =>
    _.status === 'available'
      ? [
          `${say.available} ${paint.bold(`${PRODUCT} ${_.release.version}`)}${paint.dim(say.installed(_.current))}`,
          `  ${paint.path(_.release.url)}`,
          `  ${say.updateWith} ${paint.bold(PROGRAM)} ${paint.command('update')}`,
        ].join('\n')
      : '',
  updated: (paint, _, say) =>
    _.status === 'updated'
      ? [
          `${paint.ok('✓')} ${say.updated} ${_.current} → ${paint.bold(_.release.version)}`,
          `  ${padEnd(paint.dim(say.previous), 12)}${paint.path(_.previous)}`,
          ...(_.alias
            ? [`  ${padEnd(paint.dim(say.alias), 12)}${paint.path(_.alias)}`]
            : []),
        ].join('\n')
      : '',
};

// Новый бинарник на месте — его службы systemd перезапускаются на нём; не поднялись — откат на cms.old.
const _restarted = (
  ctx: Context,
  result: UpdateResult
): Promise<ServiceRestart> =>
  result.status === 'updated' && ctx.options.noRestart !== true
    ? restartServices({
        host: defineHost(),
        binary: result.binary,
        previous: result.previous,
        version: result.release.version,
        current: result.current,
      })
    : Promise.resolve({ status: 'none' });

// Итог обновления и служб; служба не поднялась на новой версии — откат уже сделан, код выхода 1.
// Лента не GitHub — её адрес первой строкой: видно, откуда пришла версия.
const _updated =
  (ctx: Context, result: UpdateResult, feed: string) =>
  (restart: ServiceRestart): Promise<void> =>
    ((report) => (
      ctx.out(
        [
          ...(feed === GITHUB_API
            ? []
            : [
                `${ctx.paint.dim(`${_say(ctx).feed}:`)} ${ctx.paint.path(feed)}`,
              ]),
          _UPDATE[result.status](ctx.paint, result, _say(ctx)),
          ...(report?.lines ?? []),
        ].join('\n')
      ),
      report?.error ? _reject(report.error) : Promise.resolve()
    ))(
      result.status === 'updated'
        ? restartReport(ctx.paint, ctx.language, restart, {
            version: result.release.version,
            current: result.current,
          })
        : null
    );

const _update = (ctx: Context): Promise<void> =>
  Promise.resolve(ctx.options)
    .then(_releasesUrl)
    .then((feed) =>
      updateProgram({
        releases: defineReleases({
          base: feed,
          repository: REPOSITORY,
          version: VERSION,
        }),
        current: VERSION,
        check: ctx.options.check === true,
        insecure: ctx.options.releasesInsecure === true,
      }).then((result) =>
        _restarted(ctx, result).then(_updated(ctx, result, feed))
      )
    );

export var RUN: Readonly<Record<string, (ctx: Context) => Promise<void>>> = {
  serve: _serve,
  new: runNew,
  scaffold: runScaffold,
  info: _info,
  users: _users,
  backup: (ctx) =>
    ctx.options.server
      ? backupServer(ctx)
      : ctx.options.remote
        ? backupRemote(ctx)
        : _backup(ctx),
  restore: (ctx) =>
    ctx.options.server
      ? restoreServer(ctx)
      : ctx.options.remote
        ? restoreRemote(ctx)
        : _restore(ctx),
  compact,
  'import-evo': _import,
  'import-wp': runImportWp,
  events: runEvents,
  analytics: runAnalytics,
  elements: _elements,
  media: _media,
  mcp: _mcp,
  diagnose: _diagnose,
  update: _update,
  service: (ctx) => runService(ctx),
  help: (ctx) => helpFor(ctx.paint, ctx.args[0], ctx.language).then(ctx.out),
  version: (ctx) => Promise.resolve(ctx.out(`${PRODUCT} ${VERSION}`)),
};
