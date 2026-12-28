import type { Database } from '../../../platform/database.ts';
import { storedSettings } from '../../../platform/stored-settings.ts';
import type { StatsReader, StatsSettingsRepository } from '../domain/ports.ts';
import type { DailyRow, GoalRow, Row, Totals } from '../domain/report.ts';
import {
  changeStatsSettings,
  DEFAULT_STATS_SETTINGS,
  type StatsSettings,
} from '../domain/settings.ts';
import type {
  Dimension,
  GoalDimension,
  GoalIncrement,
  Increment,
  Visitor,
} from '../domain/tally.ts';
import type { Day } from '../domain/visit.ts';

// Настройки читаются на каждом просмотре: в памяти, база — при сохранении и при сборке контекстов.
const _settings = (db: Database): StatsSettings | null => {
  const row = db
    .query<{ value: string }, []>(
      'SELECT value FROM stats_settings WHERE id = 1'
    )
    .get();
  return row
    ? storedSettings(
        DEFAULT_STATS_SETTINGS,
        () => JSON.parse(row.value),
        changeStatsSettings
      )
    : DEFAULT_STATS_SETTINGS;
};

export var statsSettingsIntact = (db: Database): boolean =>
  _settings(db) !== null;

export var defineStatsSettingsRepository = (
  db: Database
): StatsSettingsRepository => {
  const write = db.query(`
    INSERT INTO stats_settings (id, value, updated_at) VALUES (1, ?, ?)
    ON CONFLICT (id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  let cached: StatsSettings | null = null;
  return {
    // Повреждённые настройки не должны включать сбор данных.
    get: () => (cached ??= _settings(db) ?? DEFAULT_STATS_SETTINGS),
    save: (settings) => (
      write.run(JSON.stringify(settings), new Date().toISOString()),
      void (cached = settings)
    ),
  };
};

export var defineStatsReader = (db: Database): StatsReader => {
  const daily = db.query<DailyRow, [Day, Day]>(`
    SELECT day, visitors, views FROM stats_daily
    WHERE dimension = 'total' AND day BETWEEN ? AND ? ORDER BY day`);
  const totals = db.query<Totals, [Day, Day]>(`
    SELECT coalesce(sum(visitors), 0) AS visitors, coalesce(sum(views), 0) AS views
    FROM stats_daily WHERE dimension = 'total' AND day BETWEEN ? AND ?`);
  const sums = db.query<Row, [string, Day, Day]>(`
    SELECT value, sum(visitors) AS visitors, sum(views) AS views FROM stats_daily
    WHERE dimension = ? AND day BETWEEN ? AND ? GROUP BY value`);
  const visitors = db.query<
    { visitors: number },
    [Dimension, string, Day, Day]
  >(`
    SELECT coalesce(sum(visitors), 0) AS visitors FROM stats_daily
    WHERE dimension = ? AND value = ? AND day BETWEEN ? AND ?`);
  // Строки origin — для аналитики: отчёту статистики они не нужны, и читать их ради него незачем.
  const goals = db.query<GoalRow, [Day, Day]>(`
    SELECT goal, dimension, value, sum(visitors) AS visitors, sum(events) AS events
    FROM stats_goals WHERE day BETWEEN ? AND ? AND dimension <> 'origin'
    GROUP BY goal, dimension, value`);
  const reached = db.query<
    { value: string; visitors: number },
    [string, GoalDimension, Day, Day]
  >(`
    SELECT value, sum(visitors) AS visitors FROM stats_goals
    WHERE goal = ? AND dimension = ? AND day BETWEEN ? AND ? GROUP BY value`);
  const since = db.query<{ day: Day | null }, [Dimension]>(
    'SELECT min(day) AS day FROM stats_daily WHERE dimension = ?'
  );
  return {
    daily: ({ from, to }) => daily.all(from, to),
    totals: ({ from, to }) => totals.get(from, to)!,
    sums: (dimension, { from, to }) => sums.all(dimension, from, to),
    visitors: (dimension, value, { from, to }) =>
      visitors.get(dimension, value, from, to)!.visitors,
    goals: ({ from, to }) => goals.all(from, to),
    reached: (goal, dimension, { from, to }) =>
      reached.all(goal, dimension, from, to),
    since: (dimension) => since.get(dimension)?.day ?? null,
  };
};

/** Запись счётчика: сводки дня прибавками, посетители дня, уборка. */
export type StatsStore = {
  readonly visitor: (day: Day, id: string) => Visitor | null;
  /** Прибавки и посетители одного дня — одной транзакцией. */
  readonly write: (
    day: Day,
    traffic: readonly Increment[],
    goals: readonly GoalIncrement[],
    visitors: readonly (readonly [string, Visitor])[]
  ) => void;
  /** Забыть посетителей: их хэши без соли дня ничего не значат. */
  readonly forgetVisitors: () => void;
  /** Удалить сводки раньше дня. */
  readonly purgeBefore: (day: Day) => void;
};

export var defineStatsStore = (db: Database): StatsStore => {
  const visitor = db.query<{ visit: string }, [Day, string]>(
    'SELECT visit FROM stats_visitors WHERE day = ? AND id = ?'
  );
  const traffic = db.query<unknown, [Day, string, string, number, number]>(`
    INSERT INTO stats_daily (day, dimension, value, visitors, views) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (day, dimension, value) DO UPDATE SET
      visitors = visitors + excluded.visitors, views = views + excluded.views`);
  const goal = db.query<
    unknown,
    [Day, string, string, string, number, number]
  >(`
    INSERT INTO stats_goals (day, goal, dimension, value, visitors, events) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (day, goal, dimension, value) DO UPDATE SET
      visitors = visitors + excluded.visitors, events = events + excluded.events`);
  const remember = db.query<unknown, [Day, string, string]>(`
    INSERT INTO stats_visitors (day, id, visit) VALUES (?, ?, ?)
    ON CONFLICT (day, id) DO UPDATE SET visit = excluded.visit`);
  const forget = db.query('DELETE FROM stats_visitors');
  const purgeDaily = db.query<unknown, [Day]>(
    'DELETE FROM stats_daily WHERE day < ?'
  );
  const purgeGoals = db.query<unknown, [Day]>(
    'DELETE FROM stats_goals WHERE day < ?'
  );
  const write = db.transaction(
    (
      day: Day,
      increments: readonly Increment[],
      goals: readonly GoalIncrement[],
      visitors: readonly (readonly [string, Visitor])[]
    ) => {
      increments.forEach(
        (_) => void traffic.run(day, _.dimension, _.value, _.visitors, _.views)
      );
      goals.forEach(
        (_) =>
          void goal.run(day, _.goal, _.dimension, _.value, _.visitors, _.events)
      );
      visitors.forEach(
        ({ 0: id, 1: _ }) => void remember.run(day, id, JSON.stringify(_))
      );
    }
  );
  return {
    // У посетителя, записанного до utm_content и utm_term, этих полей нет: они пустые.
    visitor: (day, id) =>
      ((row) =>
        row
          ? ({
              utmContent: '',
              utmTerm: '',
              ...(JSON.parse(row.visit) as Partial<Visitor>),
            } as Visitor)
          : null)(visitor.get(day, id)),
    write: (day, increments, goals, visitors) =>
      void write(day, increments, goals, visitors),
    forgetVisitors: () => void forget.run(),
    purgeBefore: (day) => void (purgeDaily.run(day), purgeGoals.run(day)),
  };
};
