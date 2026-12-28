import { fail } from '../../../shared/kernel/errors.ts';
import { type Period, periodOf, type ReportQuery } from './report.ts';
import type { Day, Device, Header } from './visit.ts';

// Положение в документе, в CSS-пикселях. Время — от начала просмотра, мс.
// 0 — движение мыши, 1 — клик, 2 — касание, 3 — левый верхний угол окна.
export type ReplayPoint = readonly [number, 0 | 1 | 2 | 3, number, number];
export type ReplayBox = readonly [number, number, number, number];

export type ReplayPart = {
  readonly n: number;
  readonly box: ReplayBox;
  readonly duration: number;
  readonly events: readonly ReplayPoint[];
};

export type ReplayBatch = ReplayPart & {
  readonly session: string;
  readonly page: string;
  readonly position: number;
};

export var REPLAY_LIMITS = {
  bytes: 8192,
  points: 160,
  parts: 120,
  perPage: 12000,
  perVisit: 36000,
  pages: 100,
  idle: 30 * 60_000,
  width: 32768,
  height: 2_000_000,
  visitsPerPage: 25,
  heatPages: 1000,
  heatPoints: 200_000,
  columns: 64,
  rows: 256,
} as const;

export var allowsReplay = (header: Header): boolean =>
  header('dnt') !== '1' && header('sec-gpc') !== '1';

const _number = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= min &&
  value <= max;

const _box = (box: unknown): box is ReplayBox =>
  Array.isArray(box) &&
  box.length === 4 &&
  _number(box[0], 1, REPLAY_LIMITS.width) &&
  _number(box[1], 1, REPLAY_LIMITS.width) &&
  _number(box[2], box[0], REPLAY_LIMITS.width) &&
  _number(box[3], box[1], REPLAY_LIMITS.height);

const _point = (
  point: unknown,
  box: ReplayBox,
  since: number,
  until: number
): point is ReplayPoint =>
  Array.isArray(point) &&
  point.length === 4 &&
  _number(point[0], since, until) &&
  _number(point[1], 0, 3) &&
  _number(point[2], 0, box[2]) &&
  _number(point[3], 0, box[3]);

const _events = (
  events: unknown,
  box: ReplayBox,
  duration: number
): events is ReplayPoint[] =>
  Array.isArray(events) &&
  events.length > 0 &&
  events.length <= REPLAY_LIMITS.points &&
  events.every((event, i) =>
    _point(event, box, i === 0 ? 0 : events[i - 1][0], duration)
  );

// Только закрытый набор полей. Строки посетителя не оказываются ни в адресах, ни в действиях.
export var parseReplay = (value: unknown): ReplayBatch | null => {
  const batch = value as Partial<ReplayBatch> | null;
  return batch &&
    typeof batch === 'object' &&
    Object.keys(batch).length === 7 &&
    typeof batch.session === 'string' &&
    /^[a-f0-9]{24}$/.test(batch.session) &&
    typeof batch.page === 'string' &&
    /^[0-9a-z]{1,13}$/.test(batch.page) &&
    _number(batch.position, 0, REPLAY_LIMITS.pages - 1) &&
    _number(batch.n, 0, REPLAY_LIMITS.parts - 1) &&
    _number(batch.duration, 0, REPLAY_LIMITS.idle) &&
    _box(batch.box) &&
    _events(batch.events, batch.box, batch.duration)
    ? (batch as ReplayBatch)
    : null;
};

export var layoutOf = (width: number): Device =>
  width < 600 ? 'mobile' : width < 1024 ? 'tablet' : 'desktop';

export var sampled = (session: string, percent: number): boolean =>
  Number.parseInt(session.slice(0, 4), 16) * 100 < percent * 65536;

export var isPress = (kind: number): boolean => kind === 1 || kind === 2;

export var depthOf = ({ box, events }: ReplayPart): number =>
  Math.min(
    100,
    Math.round(
      (100 *
        (box[1] +
          events.reduce(
            (bottom, point) =>
              point[1] === 3 ? Math.max(bottom, point[3]) : bottom,
            0
          ))) /
        box[3]
    )
  );

export type RecordedPart = ReplayPart & {
  readonly visit: string;
  readonly position: number;
  readonly path: string;
  readonly day: Day;
  readonly started: number;
};

export type ReplayPage = {
  readonly id: number;
  readonly position: number;
  readonly path: string;
  readonly started: number;
  readonly layout: Device;
  readonly width: number;
  readonly height: number;
  readonly duration: number;
  readonly clicks: number;
  readonly depth: number;
  readonly points: number;
};

export type ReplayVisit = {
  readonly visit: string;
  readonly started: number;
  readonly path: string;
  readonly layout: Device;
  readonly pages: number;
  readonly clicks: number;
  readonly duration: number;
};

export type ReplayPath = {
  readonly path: string;
  readonly layout: Device;
  readonly views: number;
  readonly clicks: number;
};

export type ReplayQuery = ReportQuery & {
  readonly path?: string;
  readonly layout?: string;
  readonly offset?: number;
};

export type ReplayFilter = Period & {
  readonly path: string;
  readonly layout: Device | '';
  readonly offset: number;
};

const _LAYOUTS = ['', 'mobile', 'tablet', 'desktop'] as const;

export var replayFilter = (query: ReplayQuery, today: Day): ReplayFilter => {
  const { path = '', layout = '', offset = 0 } = query;
  return (path === '' || (path.startsWith('/') && path.length <= 1024)) &&
    _LAYOUTS.some((_) => _ === layout) &&
    _number(offset, 0, 1_000_000)
    ? {
        ...periodOf({ days: 7, ...query }, today),
        path,
        layout: layout as ReplayFilter['layout'],
        offset,
      }
    : fail('stats.invalid_replay_filter', 'Invalid recording filter');
};

export type Heatmap = {
  readonly page: ReplayPage | null;
  readonly box: ReplayBox | null;
  readonly columns: number;
  readonly rows: number;
  readonly views: number;
  readonly limited: boolean;
  readonly clicks: number;
  readonly moves: number;
  /** Ячейка по строкам, нажатия, движения. Только непустые ячейки. */
  readonly cells: readonly (readonly [number, number, number])[];
  /** Сколько просмотров дошло до конца каждой десятой доли документа. */
  readonly reach: readonly number[];
};

export type ReplayStore = {
  readonly write: (part: RecordedPart) => void;
  readonly returned: (visit: string, position: number, path: string) => boolean;
  readonly expire: (before: Day) => void;
  readonly clear: () => void;
  readonly remove: (visit: string) => boolean;
  readonly paths: (period: Period) => ReplayPath[];
  readonly visits: (filter: ReplayFilter) => ReplayVisit[];
  readonly pages: (visit: string) => ReplayPage[];
  readonly parts: (page: number) => ReplayPart[];
  readonly path: (page: number) => string | null;
  readonly box: (page: number) => ReplayBox | null;
  readonly heatPages: (filter: ReplayFilter) => ReplayPage[];
  readonly heatPoints: (
    filter: ReplayFilter,
    count: number,
    add: (box: ReplayBox, kind: number, x: number, y: number) => void
  ) => void;
};
