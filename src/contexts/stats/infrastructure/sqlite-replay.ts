import type { Database } from '../../../platform/database.ts';
import {
  depthOf,
  isPress,
  layoutOf,
  type RecordedPart,
  REPLAY_LIMITS,
  type ReplayBox,
  type ReplayPage,
  type ReplayPath,
  type ReplayPoint,
  type ReplayStore,
  type ReplayVisit,
} from '../domain/replay.ts';

// Без текста и JSON в хранилище. На точку ровно 11 байт, не зависит от высоты документа.
const _STRIDE = 11;
const _pack = (events: readonly ReplayPoint[]): Uint8Array => {
  const data = new Uint8Array(events.length * _STRIDE);
  const buffer = new DataView(data.buffer);
  events.forEach((point, i) => {
    const at = i * _STRIDE;
    buffer.setUint32(at, point[0]);
    buffer.setUint8(at + 4, point[1]);
    buffer.setUint16(at + 5, point[2]);
    buffer.setUint32(at + 7, point[3]);
  });
  return data;
};

type Part = {
  batch: number;
  width: number;
  height: number;
  full_width: number;
  full_height: number;
  duration: number;
  data: Uint8Array;
};

type Dimensions = Pick<Part, 'width' | 'height' | 'full_width' | 'full_height'>;
const _box = (part: Dimensions): ReplayBox => [
  part.width,
  part.height,
  part.full_width,
  part.full_height,
];

const _unpack = (data: Uint8Array): ReplayPoint[] => {
  const buffer = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return Array.from({ length: data.byteLength / _STRIDE }, (_, i) => {
    const at = i * _STRIDE;
    return [
      buffer.getUint32(at),
      buffer.getUint8(at + 4) as ReplayPoint[1],
      buffer.getUint16(at + 5),
      buffer.getUint32(at + 7),
    ];
  });
};

const _PAGE =
  'id, position, path, started, layout, width, height, duration, clicks, depth, points';
const _PART = 'batch, width, height, full_width, full_height, duration, data';
const _MAP = `FROM stats_replay_pages WHERE path = ? AND layout = ? AND day BETWEEN ? AND ?
  ORDER BY id DESC LIMIT ?`;

export var defineReplayStore = (db: Database): ReplayStore => {
  const find = db.query<
    { id: number; path: string; points: number },
    [string, number]
  >(
    'SELECT id, path, points FROM stats_replay_pages WHERE visit = ? AND position = ?'
  );
  const total = db.query<{ points: number }, [string]>(
    'SELECT coalesce(sum(points), 0) AS points FROM stats_replay_pages WHERE visit = ?'
  );
  // Браузер восстановил прежнюю страницу из памяти. До неё в визите
  // должны быть и она сама, и переход на другую страницу.
  const returned = db.query<{ position: number }, [string, number, string]>(`
    SELECT prev.position FROM stats_replay_pages prev
    WHERE prev.visit = ?1 AND prev.position = ?2 - 1 AND prev.path <> ?3
    AND EXISTS (SELECT 1 FROM stats_replay_pages
      WHERE visit = ?1 AND position < prev.position AND path = ?3)`);
  const create = db.query(`INSERT INTO stats_replay_pages
    (visit,position,day,started,path,layout,width,height) VALUES (?,?,?,?,?,?,?,?)`);
  const store = db.query(`INSERT INTO stats_replay_parts
    (page,batch,width,height,full_width,full_height,duration,data) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(page,batch) DO NOTHING`);
  const update =
    db.query(`UPDATE stats_replay_pages SET duration = max(duration, ?),
    clicks = clicks + ?, depth = max(depth, ?), points = points + ?,
    started = min(started, ?) WHERE id = ?`);
  const initial = db.query(
    `UPDATE stats_replay_pages SET layout = ?, width = ?, height = ? WHERE id = ?`
  );
  const expire = db.query('DELETE FROM stats_replay_pages WHERE day < ?');
  const clear = db.query('DELETE FROM stats_replay_pages');
  const remove = db.query('DELETE FROM stats_replay_pages WHERE visit = ?');

  // До 32 тысяч пачек на весь сайт независимо от срока. Чистка удаляет визиты целиком.
  const trim = db.query(`DELETE FROM stats_replay_pages WHERE visit IN (
    SELECT p.visit FROM stats_replay_parts b JOIN stats_replay_pages p ON p.id = b.page
    ORDER BY b.id DESC LIMIT -1 OFFSET 32768)`);

  const write = db.transaction((part: RecordedPart) => {
    const { visit, position, box, events, n, path, day, started, duration } =
      part;
    const found = find.get(visit, position);
    const allowed =
      (!found || found.path === path) &&
      (found?.points ?? 0) + events.length <= REPLAY_LIMITS.perPage &&
      (total.get(visit)?.points ?? 0) + events.length <= REPLAY_LIMITS.perVisit;
    if (allowed) {
      const id =
        found?.id ??
        Number(
          create.run(
            visit,
            position,
            day,
            started,
            path,
            layoutOf(box[0]),
            box[0],
            box[1]
          ).lastInsertRowid
        );
      const saved = store.run(id, n, ...box, duration, _pack(events));
      void (
        saved.changes &&
        (update.run(
          duration,
          events.filter((_) => isPress(_[1])).length,
          depthOf(part),
          events.length,
          started,
          id
        ),
        // Пачки могли прийти в другом порядке.
        found && n === 0 && initial.run(layoutOf(box[0]), box[0], box[1], id),
        Number(saved.lastInsertRowid) % 256 === 0 && trim.run())
      );
    }
  });

  const paths = db.query<ReplayPath, [string, string]>(`
    SELECT path,layout,count(*) AS views,sum(clicks) AS clicks FROM stats_replay_pages
    INDEXED BY stats_replay_map
    WHERE day BETWEEN ? AND ? GROUP BY path,layout ORDER BY views DESC, clicks DESC,path,layout`);
  // Сначала берём первые шаги в порядке старта по индексу. Если начальная
  // пачка потерялась, началом считается самый ранний из имеющихся шагов.
  // Фильтр проверяем по любому шагу, а итоги считаем только для страницы выдачи.
  const visits = db.query<
    ReplayVisit,
    [string, string, string, string, number, number]
  >(`
    WITH matching AS (
      SELECT p.visit,p.day,p.started,p.path,p.layout FROM stats_replay_pages p
      WHERE p.day BETWEEN ?1 AND ?2
        AND (p.position = 0 OR NOT EXISTS (
          SELECT 1 FROM stats_replay_pages earlier
          WHERE earlier.visit = p.visit AND earlier.position < p.position))
        AND ((?3 = '' AND ?4 = '') OR EXISTS (
          SELECT 1 FROM stats_replay_pages step WHERE step.visit = p.visit
          AND (?3 = '' OR step.path = ?3) AND (?4 = '' OR step.layout = ?4)))
      ORDER BY p.day DESC, p.started DESC, p.visit DESC LIMIT ?5 OFFSET ?6
    )
    SELECT m.visit,m.started,m.path,m.layout,count(*) AS pages,
      sum(p.clicks) AS clicks,sum(p.duration) AS duration
    FROM matching m JOIN stats_replay_pages p ON p.visit = m.visit GROUP BY m.visit
    ORDER BY m.day DESC, m.started DESC, m.visit DESC`);
  const pages = db.query<ReplayPage, [string]>(
    `SELECT ${_PAGE} FROM stats_replay_pages WHERE visit = ? ORDER BY position`
  );
  const parts = db.query<Part, [number]>(
    `SELECT ${_PART} FROM stats_replay_parts WHERE page = ? ORDER BY batch`
  );
  const path = db.query<{ path: string }, [number]>(
    'SELECT path FROM stats_replay_pages WHERE id = ?'
  );
  const box = db.query<Dimensions, [number]>(
    'SELECT width,height,full_width,full_height FROM stats_replay_parts WHERE page = ? ORDER BY batch LIMIT 1'
  );
  const heat = db.query<ReplayPage, [string, string, string, string, number]>(
    `SELECT ${_PAGE} ${_MAP}`
  );
  const samples = db.query<Part, [string, string, string, string, number]>(
    `SELECT ${_PART} FROM stats_replay_parts WHERE page IN (SELECT id ${_MAP})`
  );

  return {
    write: (_) => void write.immediate(_),
    returned: (visit, position, path) => !!returned.get(visit, position, path),
    expire: (before) => void expire.run(before),
    clear: () => void clear.run(),
    remove: (visit) => remove.run(visit).changes > 0,
    paths: ({ from, to }) => paths.all(from, to),
    visits: ({ from, to, path, layout, offset }) =>
      visits.all(
        from,
        to,
        path,
        layout,
        REPLAY_LIMITS.visitsPerPage + 1,
        offset
      ),
    pages: (visit) => pages.all(visit),
    parts: (page) =>
      parts.all(page).map((_) => ({
        n: _.batch,
        box: _box(_),
        duration: _.duration,
        events: _unpack(_.data),
      })),
    path: (page) => path.get(page)?.path ?? null,
    box: (page) => ((part) => (part ? _box(part) : null))(box.get(page)),
    heatPages: ({ from, to, path, layout }) =>
      heat.all(path, layout, from, to, REPLAY_LIMITS.heatPages + 1),
    heatPoints: ({ path, layout, from, to }, count, add) => {
      // Для карты не создаём массивы всех действий и не загружаем сразу всё BLOB-поле выборки.
      for (const part of samples.iterate(path, layout, from, to, count)) {
        const { data } = part;
        const buffer = new DataView(
          data.buffer,
          data.byteOffset,
          data.byteLength
        );
        const box = _box(part);
        for (let at = 0; at < data.byteLength; at += _STRIDE) {
          add(
            box,
            buffer.getUint8(at + 4),
            buffer.getUint16(at + 5),
            buffer.getUint32(at + 7)
          );
        }
      }
    },
  };
};
