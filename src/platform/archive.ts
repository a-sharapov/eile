import { Database } from 'bun:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attempt, fail, rethrow } from '../shared/kernel/errors.ts';
import { backupDatabase, migrate, type Migration } from './database.ts';

// Копия сайта — сама база SQLite (.db) или её записи в JSON. Оба вида восстанавливаются одним путём:
// JSON собирается во временную базу, база приводится к текущей схеме, записи переносятся в рабочую.

type Row = Record<string, unknown>;

/** Записи сайта текстом: таблица → строки; BLOB — `{ "$base64": "…" }`. */
export type Archive = {
  readonly format: 'cms-archive';
  readonly version: 1;
  readonly createdAt: string;
  /** Применённые миграции: по ним восстановление поймёт схему копии. */
  readonly migrations: readonly string[];
  readonly tables: Readonly<Record<string, readonly Row[]>>;
};

const _SQLITE_HEADER = 'SQLite format 3\u0000';

export var isSqlite = (bytes: Uint8Array): boolean =>
  new TextDecoder().decode(bytes.subarray(0, 16)) === _SQLITE_HEADER;

// Временные копии — в своём каталоге (700): в общем /tmp их прочёл бы любой пользователь машины.
let _private: string | null = null;

/** Временный файл для копии; удалить — `Bun.file(path).delete()`. */
export var tempPath = (): string =>
  join(
    (_private ??= mkdtempSync(join(tmpdir(), 'cms-'))),
    `${crypto.randomUUID()}.db`
  );

// Временная база закрывается и при ошибке: иначе файл останется занятым.
const _using = <T>(path: string, run: (db: Database) => T): T => {
  const db = new Database(path, { create: true, strict: true });
  try {
    return run(db);
  } finally {
    db.close();
  }
};

const _tables = (db: Database, schema = 'main'): string[] =>
  db
    .query<{ name: string }, []>(
      `SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '_migrations' ORDER BY name`
    )
    .all()
    .map((_) => _.name);

const _columns = (db: Database, table: string, schema = 'main'): string[] =>
  db
    .query<{ name: string }, []>(`PRAGMA ${schema}.table_info("${table}")`)
    .all()
    .map((_) => _.name);

const _applied = (db: Database): string[] =>
  db
    .query<{ id: string }, []>('SELECT id FROM _migrations ORDER BY rowid')
    .all()
    .map((_) => _.id);

const _hasLog = (db: Database): boolean =>
  db
    .query<{ n: number }, []>(
      "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = '_migrations'"
    )
    .get()!.n > 0;

/** Снимок базы, пока сайт работает: VACUUM INTO во временный файл без `skip`, файл — в память. */
export var snapshot = (
  db: Database,
  skip: readonly string[] = []
): Promise<Uint8Array> =>
  ((path) => (
    backupDatabase(db, path, skip),
    Bun.file(path)
      .bytes()
      .finally(() => Bun.file(path).delete())
  ))(tempPath());

const _toJson = (value: unknown): unknown =>
  value instanceof Uint8Array
    ? { $base64: Buffer.from(value).toString('base64') }
    : value;

const _invalid = (): never =>
  fail('backup.invalid', 'Incomplete or invalid JSON backup');
const _corrupt = (): never =>
  fail('backup.corrupt', 'Incomplete or inconsistent site database');

const _object = (value: unknown): value is Row =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

// Декодер Buffer пропускает неподходящие символы и неполные группы.
const _fromJson = (value: unknown): unknown =>
  value === null || typeof value !== 'object'
    ? value
    : _object(value) &&
        Object.keys(value).length === 1 &&
        typeof value.$base64 === 'string'
      ? ((data) =>
          data.toString('base64') === value.$base64 ? data : _invalid())(
          Buffer.from(value.$base64, 'base64')
        )
      : _invalid();

/** Записи всех таблиц текстом; `skip` — таблицы, которым в копии не место (сеансы входа). */
export var exportArchive = (
  db: Database,
  skip: readonly string[] = []
): Archive =>
  db.transaction((): Archive => ({
    format: 'cms-archive',
    version: 1,
    createdAt: new Date().toISOString(),
    migrations: _applied(db),
    tables: Object.fromEntries(
      _tables(db)
        .filter((_) => !skip.includes(_))
        .map((table) => [
          table,
          db
            .query<Row, []>(`SELECT * FROM "${table}"`)
            .all()
            .map((row) =>
              Object.fromEntries(
                Object.entries(row).map(({ 0: key, 1: value }) => [
                  key,
                  _toJson(value),
                ])
              )
            ),
        ])
    ),
  }))();

export type BackupSchema = {
  readonly migrations: readonly Migration[];
  readonly required: readonly string[];
  readonly skip: readonly string[];
  readonly clear: readonly string[];
  readonly intact: (db: Database) => boolean;
};

// Копия из более новой версии: в ней миграции, которых эта программа не знает.
const _checkKnown = (
  applied: readonly string[],
  { migrations, required }: BackupSchema
): void => {
  void (
    (Array.isArray(applied) && applied.every((_) => typeof _ === 'string')) ||
    _invalid()
  );
  void (
    applied.every((id) => migrations.some((_) => _.id === id)) ||
    fail(
      'backup.newer',
      'The backup was made by a newer version: update before restoring'
    )
  );
  void (
    (new Set(applied).size === applied.length &&
      required.every((_) => applied.includes(_))) ||
    _invalid()
  );
};

const _checkRelations = (db: Database): void =>
  void (db.query('PRAGMA foreign_key_check').get() && _corrupt());

const _checkCopy = (db: Database, schema: BackupSchema): void => (
  _checkRelations(db),
  void (schema.intact(db) || _corrupt())
);

// Служба принимает файл целиком. Журнал сам по себе не доказывает, что в файле
// остались все таблицы и столбцы. Эталон строится только при приёме .db.
const _checkLayout = (db: Database, schema: BackupSchema): void =>
  _using(':memory:', (expected) => {
    migrate(expected, schema.migrations);
    const tables = new Set(_tables(db));
    _tables(expected).forEach((table) => {
      void (tables.has(table) || _corrupt());
      const columns = new Set(_columns(db, table));
      void (
        _columns(expected, table).every((_) => columns.has(_)) || _corrupt()
      );
    });
  });

// Ошибки формата относятся к копии. Ошибки доступа и нехватку диска не скрываем.
const _readCopy = <T>(read: () => T): T =>
  attempt(read, (error) =>
    /^SQLITE_(?:CORRUPT|NOTADB|CONSTRAINT|MISMATCH|ERROR)(?:_|$)/.test(
      String((error as { code?: string })?.code)
    )
      ? _corrupt()
      : rethrow(error)
  );

// Загруженный файл — чужой: его представления и триггеры не исполняют функций, целостность проверяется.
const _distrust = (copy: Database): void => {
  copy.run('PRAGMA trusted_schema = OFF');
  void (
    copy.query<{ quick_check: string }, []>('PRAGMA quick_check').get()
      ?.quick_check === 'ok' ||
    fail('backup.corrupt', 'The database file is damaged')
  );
};

/** Копия .db проверяется и приводится к текущей схеме прямо в своём временном файле. */
export var prepareDatabase = (path: string, schema: BackupSchema): void =>
  _readCopy(() =>
    _using(
      path,
      (copy) => (
        _distrust(copy),
        _hasLog(copy)
          ? (_checkKnown(_applied(copy), schema),
            migrate(copy, schema.migrations),
            _checkLayout(copy, schema),
            _checkCopy(copy, schema))
          : fail('backup.foreign', 'Not a site database')
      )
    )
  );

const _insert = (db: Database, table: string, rows: readonly Row[]): void => {
  const keys = _columns(db, table);
  const insert = db.query(
    `INSERT INTO "${table}" (${keys.map((_) => `"${_}"`).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`
  );
  rows.forEach(
    (row) =>
      void (_object(row) && keys.every((_) => Object.hasOwn(row, _))
        ? insert.run(...(keys.map((_) => _fromJson(row[_])) as never[]))
        : _invalid())
  );
};

/** JSON копии — в базу по `path`: схема как у копии, её записи, затем недостающие миграции. */
export var databaseFromArchive = (
  archive: Archive,
  path: string,
  schema: BackupSchema
): void =>
  archive?.format === 'cms-archive' &&
  archive.version === 1 &&
  _object(archive.tables)
    ? (_checkKnown(archive.migrations, schema),
      _readCopy(() =>
        _using(path, (copy) => {
          migrate(
            copy,
            schema.migrations.filter((_) => archive.migrations.includes(_.id))
          );
          // Обязательны все переносимые таблицы на момент создания копии, включая пустые.
          // Имена таблиц и столбцов берём только из схемы, созданной этими миграциями.
          copy.transaction(() =>
            _tables(copy)
              .filter((table) => !schema.skip.includes(table))
              .forEach((table) => {
                const rows = archive.tables[table];
                void (Array.isArray(rows)
                  ? _insert(copy, table, rows)
                  : _invalid());
              })
          )();
          migrate(copy, schema.migrations);
          _checkCopy(copy, schema);
        })
      ))
    : _invalid();

const _copyTable = (db: Database, table: string): void => {
  const stored = new Set(_columns(db, table, 'backup'));
  const columns = _columns(db, table);
  void (columns.every((_) => stored.has(_)) || _corrupt());
  const names = columns.map((_) => `"${_}"`).join(', ');
  db.run(`DELETE FROM main."${table}"`);
  db.run(
    `INSERT INTO main."${table}" (${names}) SELECT ${names} FROM backup."${table}"`
  );
};

/**
 * Записи копии — в рабочую базу одной транзакцией: каждая таблица очищается и заполняется из копии
 * по полной схеме после миграций. Доступ сверяется в той же транзакции.
 */
export var restoreDatabase = (
  db: Database,
  source: string,
  schema: BackupSchema,
  onRestore: () => () => void
): void => {
  db.run('ATTACH DATABASE ? AS backup', [source]);
  db.run('PRAGMA foreign_keys = OFF');
  db.run('PRAGMA trusted_schema = OFF');
  try {
    // Из копии берутся только настоящие таблицы: представление под именем таблицы не читается.
    _readCopy(() =>
      db.transaction(() => {
        const tables = new Set(_tables(db, 'backup'));
        const required = _tables(db).filter((_) => !schema.skip.includes(_));
        void (required.every((_) => tables.has(_)) || _corrupt());
        const reconcile = onRestore();
        required.forEach((_) => void _copyTable(db, _));
        schema.clear.forEach((_) => void db.run(`DELETE FROM main."${_}"`));
        reconcile();
        // PRAGMA foreign_keys=ON не проверяет строки, добавленные при выключенном контроле.
        _checkRelations(db);
      })()
    );
  } finally {
    db.run('PRAGMA trusted_schema = ON');
    db.run('PRAGMA foreign_keys = ON');
    db.run('DETACH DATABASE backup');
  }
};
