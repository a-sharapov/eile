import type { Database } from '../../platform/database.ts';
import { defineReplays } from './application/replays.ts';
import {
  defineStatsService,
  type GoRequest,
  type StatsPorts,
  type VisitRequest,
} from './application/stats-service.ts';
import type { ViewedPage } from './domain/ports.ts';
import type { StatsSettings } from './domain/settings.ts';
import type { GoSources } from './domain/visit.ts';
import { beaconHtml } from './infrastructure/beacon.ts';
import { defineRecorder } from './infrastructure/recorder.ts';
import {
  defineReplayScript,
  REPLAY_PATH,
  REPLAY_SCRIPT_PATH,
  replayHtml,
  replayPageKey,
} from './infrastructure/replay-script.ts';
import { defineReplayStore } from './infrastructure/sqlite-replay.ts';
import {
  defineStatsReader,
  defineStatsSettingsRepository,
  defineStatsStore,
} from './infrastructure/sqlite-stats.ts';
import {
  defineBeaconHandler,
  defineReplayHandler,
} from './interface/beacon-handler.ts';

export type { StatsService } from './application/stats-service.ts';
export type { StatsEvent } from './domain/events.ts';
export type { Recorder } from './domain/ports.ts';
export type {
  Heatmap,
  ReplayPage,
  ReplayPart,
  ReplayQuery,
  ReplayVisit,
} from './domain/replay.ts';
export type {
  GoalKind,
  GoalReport,
  GoalSlice,
  OriginRow,
  Period,
  ReportQuery,
  Row,
  StatsReport,
  VisitFilter,
  VisitSums,
} from './domain/report.ts';
export type { StatsSettings } from './domain/settings.ts';
export type {
  Day,
  GoSources,
  RefererKind,
  VisitSource,
} from './domain/visit.ts';
export { GOAL_PATH } from './infrastructure/beacon.ts';
export {
  REPLAY_TABLES,
  STATS_SERVER_TABLES,
  statsMigrations,
} from './infrastructure/migrations.ts';
export {
  REPLAY_PATH,
  REPLAY_SCRIPT_PATH,
} from './infrastructure/replay-script.ts';

// Таймер сервера: буфер счётчика — в базу, смена суток — без посетителей тоже.
const _FLUSH_MS = 15_000;

/**
 * Счётчик статистики — один на процесс, как кэш медиатеки: соль дня и буфер прибавок переживают пересборку
 * контекстов. Создаёт его корень приложения и отдаёт каждой сборке `defineStats`.
 */
export var defineStatsRecorder = ({
  db,
  clock,
}: {
  db: Database;
  clock: () => Date;
}) => {
  const recorder = defineRecorder({ store: defineStatsStore(db), clock });
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const replays = defineReplays({
    store: defineReplayStore(db),
    clock,
    today: recorder.today,
    identify: recorder.identify,
    pageKey: replayPageKey,
    visitKey: (session, day) =>
      new Bun.CryptoHasher('sha256', salt)
        .update(day)
        .update(session)
        .digest('hex')
        .slice(0, 24),
  });
  return {
    ...recorder,
    replays,
    configure: (settings: StatsSettings) => (
      recorder.configure(settings),
      replays.configure(settings)
    ),
    /** Фон сервера: запись буфера и смена суток по таймеру; остановка пишет остаток. */
    start: (): (() => void) =>
      ((timer) => () => (clearInterval(timer), recorder.flush()))(
        setInterval(() => (recorder.tick(), replays.tick()), _FLUSH_MS)
      ),
  };
};

export type StatsRecorder = ReturnType<typeof defineStatsRecorder>;

/**
 * Контекст stats: счёт посетителей без cookie, цели, отчёт и маячок ссылок-целей; для аналитики — источники
 * перехода (`go`), посетители периода (`visits`) и с какого дня они есть (`since`).
 */
export var defineStats = ({
  db,
  bus,
  recorder,
  siteUrl,
  forms,
  links,
}: Pick<StatsPorts, 'bus' | 'siteUrl' | 'forms' | 'links'> & {
  db: Database;
  recorder: StatsRecorder;
}) => {
  const service = defineStatsService({
    settings: defineStatsSettingsRepository(db),
    reader: defineStatsReader(db),
    recorder,
    bus,
    siteUrl,
    forms,
    links,
  });
  recorder.configure(service.settings.get());
  const { replays } = recorder;
  const goal = defineBeaconHandler(service, siteUrl);
  const record = defineReplayHandler(replays, siteUrl);
  const script = defineReplayScript();
  return {
    ...service,
    replays,
    /** Просмотр страницы из ответа сайта. */
    view: (
      request: Request,
      client: string,
      page: ViewedPage,
      url?: URL
    ): void => {
      if (service.settings.get().enabled) {
        const info = {
          header: (name) => request.headers.get(name),
          url: url ?? new URL(request.url),
        } satisfies VisitRequest;
        const visitor = service.view(info, client, page);
        void (
          visitor &&
          replays.enabled() &&
          replays.observe(visitor, page.path, info.header)
        );
      }
    },
    /** Источники метки перехода `link` и цели `go:<код>` и `go:` посетителю дня (ADR 0072). */
    go: (link: string, request: Request, client: string): GoSources =>
      service.go(
        link,
        {
          header: (name) => request.headers.get(name),
          url: new URL(request.url),
          method: request.method,
        } satisfies GoRequest,
        client
      ),
    /** Маячок для конца `<body>` страниц; выключен — пусто. */
    beacon: (path: string): string =>
      beaconHtml(service.beaconLinks()) +
      replayHtml(service.settings.get(), path),
    handle: (
      request: Request,
      client: string,
      path: string
    ): Promise<Response> =>
      path === REPLAY_PATH
        ? record(request, client)
        : path === REPLAY_SCRIPT_PATH
          ? Promise.resolve(
              !replays.enabled()
                ? new Response(null, {
                    status: 404,
                    headers: { 'cache-control': 'no-store' },
                  })
                : request.method === 'GET' || request.method === 'HEAD'
                  ? script(request)
                  : new Response(null, {
                      status: 405,
                      headers: { allow: 'GET, HEAD' },
                    })
            )
          : goal(request, client),
  };
};

export type Stats = ReturnType<typeof defineStats>;
export { statsSettingsIntact } from './infrastructure/sqlite-stats.ts';
