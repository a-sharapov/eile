import type { Migration } from '../../../platform/database.ts';

export var statsMigrations: readonly Migration[] = [
  {
    // Сводки по дням — данные сайта, в копии вместе с ним. Разрезы посещения считают посетителей и их
    // просмотры, разрезы страницы (page, language) — только просмотры: visitors у них 0.
    // Посетители дня — сервера: короткий хэш и посещение, только за текущие сутки.
    id: 'stats/001_stats',
    sql: `
      CREATE TABLE stats_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE stats_daily (
        day TEXT NOT NULL,
        dimension TEXT NOT NULL,
        value TEXT NOT NULL,
        visitors INTEGER NOT NULL DEFAULT 0,
        views INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, dimension, value)
      ) WITHOUT ROWID;
      CREATE INDEX stats_daily_dimension ON stats_daily (dimension, day);
      CREATE TABLE stats_goals (
        day TEXT NOT NULL,
        goal TEXT NOT NULL,
        dimension TEXT NOT NULL,
        value TEXT NOT NULL,
        visitors INTEGER NOT NULL DEFAULT 0,
        events INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, goal, dimension, value)
      ) WITHOUT ROWID;
      CREATE TABLE stats_visitors (
        day TEXT NOT NULL,
        id TEXT NOT NULL,
        visit TEXT NOT NULL,
        PRIMARY KEY (day, id)
      ) WITHOUT ROWID;
    `,
  },
  {
    id: 'stats/002_replay',
    sql: `
      CREATE TABLE stats_replay_pages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        visit TEXT NOT NULL,
        position INTEGER NOT NULL,
        day TEXT NOT NULL,
        started INTEGER NOT NULL,
        path TEXT NOT NULL,
        layout TEXT NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        duration INTEGER NOT NULL DEFAULT 0,
        clicks INTEGER NOT NULL DEFAULT 0,
        depth INTEGER NOT NULL DEFAULT 0,
        points INTEGER NOT NULL DEFAULT 0,
        UNIQUE (visit, position)
      );
      CREATE INDEX stats_replay_days ON stats_replay_pages(day DESC, started DESC, visit DESC);
      CREATE INDEX stats_replay_map ON stats_replay_pages(path, layout, id DESC, day, clicks);
      CREATE TABLE stats_replay_parts (
        id INTEGER PRIMARY KEY,
        page INTEGER NOT NULL REFERENCES stats_replay_pages(id) ON DELETE CASCADE,
        batch INTEGER NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        full_width INTEGER NOT NULL,
        full_height INTEGER NOT NULL,
        duration INTEGER NOT NULL,
        data BLOB NOT NULL,
        UNIQUE(page, batch)
      );
    `,
  },
];

export var REPLAY_TABLES = [
  'stats_replay_parts',
  'stats_replay_pages',
] as const;

/** На сервере остаются посетители дня и записи действий. В копии уходят только сводки и настройки. */
export var STATS_SERVER_TABLES: readonly string[] = [
  'stats_visitors',
  ...REPLAY_TABLES,
];
