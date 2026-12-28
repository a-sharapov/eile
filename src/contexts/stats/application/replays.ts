import { attempt, fail } from '../../../shared/kernel/errors.ts';
import { heatmapOf } from '../domain/heatmap.ts';
import {
  allowsReplay,
  REPLAY_LIMITS,
  type ReplayBatch,
  replayFilter,
  type ReplayQuery,
  type ReplayStore,
  sampled,
} from '../domain/replay.ts';
import {
  DEFAULT_STATS_SETTINGS,
  type StatsSettings,
} from '../domain/settings.ts';
import {
  addDays,
  countableBeacon,
  type Day,
  type Header,
} from '../domain/visit.ts';

type View = {
  readonly path: string;
  readonly opened: number;
  readonly records: Set<string>;
  allowance: number;
  minute: number;
  received: number;
};

// Допуск выдаётся только на тот путь, который сервер действительно отдал посетителю.
const _MAX_VIEWS = 8192;
const _MAX_BATCHES_PER_MINUTE = 30;
const _missing = (): never =>
  fail('stats.replay_not_found', 'This recording is no longer available');

export var defineReplays = ({
  store,
  clock,
  today,
  identify,
  pageKey,
  visitKey,
}: {
  store: ReplayStore;
  clock: () => Date;
  today: () => Day;
  identify: (client: string, agent: string) => string | null;
  pageKey: (path: string) => string;
  visitKey: (session: string, day: Day) => string;
}) => {
  let settings = DEFAULT_STATS_SETTINGS;
  let configured = false;
  let lastExpiry = '';
  const opened = new Map<string, View>();
  const removed = new Map<string, number>();
  const enabled = () => settings.enabled && settings.replay;
  const timeZone = () =>
    settings.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const expire = () => {
    const before = addDays(today(), 1 - settings.replayDays);
    void (
      lastExpiry !== before && (store.expire(before), (lastExpiry = before))
    );
  };

  const observe = (visitor: string, path: string, header: Header): void => {
    if (enabled() && allowsReplay(header) && path.length <= 1024) {
      const key = `${visitor}:${pageKey(path)}`;
      const now = clock().getTime();
      const last = opened.get(key);
      const current =
        last && last.opened + REPLAY_LIMITS.idle >= now ? last : null;
      opened.delete(key);
      void (
        opened.size >= _MAX_VIEWS && opened.delete(opened.keys().next().value!)
      );
      opened.set(key, {
        path,
        opened: now,
        records: current?.records ?? new Set(),
        allowance: Math.min(REPLAY_LIMITS.pages, (current?.allowance ?? 0) + 1),
        minute: current?.minute ?? 0,
        received: current?.received ?? 0,
      });
    }
  };

  const accept = (part: ReplayBatch, client: string, header: Header): void => {
    const visitor =
      enabled() &&
      allowsReplay(header) &&
      countableBeacon(header) &&
      sampled(part.session, settings.replaySample)
        ? identify(client, header('user-agent') ?? '')
        : null;
    const view = visitor ? opened.get(`${visitor}:${part.page}`) : null;
    const now = clock().getTime();
    if (view && now - view.opened <= REPLAY_LIMITS.idle) {
      const day = today();
      const visit = visitKey(part.session, day);
      const record = `${visit}:${part.position}`;
      const minute = Math.floor(now / 60_000);
      void (
        minute !== view.minute && ((view.minute = minute), (view.received = 0))
      );
      const known = view.records.has(record);
      if (
        !removed.has(visit) &&
        ++view.received <= _MAX_BATCHES_PER_MINUTE &&
        (known ||
          (view.records.size < REPLAY_LIMITS.pages &&
            (view.allowance > 0 ||
              (part.position >= 2 &&
                view.records.size > 0 &&
                store.returned(visit, part.position, view.path)))))
      ) {
        void (
          !known &&
          (view.allowance > 0 && view.allowance--, view.records.add(record))
        );
        store.write({
          ...part,
          visit,
          day,
          path: view.path,
          started: Math.max(view.opened, now - part.duration),
        });
      }
    }
  };

  const forgetViews = () => opened.clear();
  return {
    enabled,
    observe,
    accept,
    configure: (next: StatsSettings) => {
      void (
        (!next.enabled ||
          !next.replay ||
          settings.replayConsent !== next.replayConsent ||
          settings.timeZone !== next.timeZone) &&
        opened.clear()
      );
      const shorter = configured && next.replayDays < settings.replayDays;
      settings = next;
      configured = true;
      void (shorter && expire());
    },
    tick: () => {
      const oldest = clock().getTime() - REPLAY_LIMITS.idle;
      // Вставки идут в порядке открытия, достаточно проверить начало очереди.
      while (opened.size && opened.values().next().value!.opened < oldest) {
        opened.delete(opened.keys().next().value!);
      }
      while (removed.size && removed.values().next().value! < oldest) {
        removed.delete(removed.keys().next().value!);
      }
      attempt(expire, (error) => console.error(error));
    },
    report: (query: ReplayQuery = {}) => {
      expire();
      const filter = replayFilter(query, today());
      const rows = store.visits(filter);
      return {
        ...filter,
        today: today(),
        timeZone: timeZone(),
        enabled: enabled(),
        days: settings.replayDays,
        sample: settings.replaySample,
        consent: settings.replayConsent,
        paths: store.paths(filter),
        visits: rows.slice(0, REPLAY_LIMITS.visitsPerPage),
        more: rows.length > REPLAY_LIMITS.visitsPerPage,
        limit: REPLAY_LIMITS.visitsPerPage,
      };
    },
    detail: (visit: string) => {
      expire();
      const pages = store.pages(visit);
      return pages.length
        ? {
            visit,
            timeZone: timeZone(),
            pages: pages.map((page) => ({
              ...page,
              parts: store.parts(page.id),
            })),
          }
        : _missing();
    },
    path: (page: number): string => (expire(), store.path(page) ?? _missing()),
    heatmap: (query: ReplayQuery) => {
      expire();
      const filter = replayFilter(query, today());
      return filter.path && filter.layout
        ? heatmapOf(store, filter)
        : fail(
            'stats.invalid_replay_filter',
            'Choose a page and a viewport size'
          );
    },
    remove: (visit: string): void => {
      void (!store.remove(visit) && _missing());
      // Поздняя пачка не должна вернуть удалённую запись даже после нового просмотра.
      void (
        removed.size >= _MAX_VIEWS &&
        removed.delete(removed.keys().next().value!)
      );
      removed.set(visit, clock().getTime());
    },
    forgetViews,
    clear: () => (store.clear(), forgetViews()),
  };
};
