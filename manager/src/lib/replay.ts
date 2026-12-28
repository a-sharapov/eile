export type Layout = 'mobile' | 'tablet' | 'desktop';

export type RecordedPage = {
  readonly id: number;
  readonly position: number;
  readonly path: string;
  readonly started: number;
  readonly layout: Layout;
  readonly width: number;
  readonly height: number;
  readonly duration: number;
  readonly clicks: number;
  readonly depth: number;
  readonly points: number;
};

export type Visit = Pick<
  RecordedPage,
  'started' | 'path' | 'layout' | 'clicks' | 'duration'
> & {
  readonly visit: string;
  readonly pages: number;
};

export type PageStats = Pick<RecordedPage, 'path' | 'layout' | 'clicks'> & {
  readonly views: number;
};

export type ReplayReport = {
  readonly from: string;
  readonly to: string;
  readonly today: string;
  readonly timeZone: string;
  readonly path: string;
  readonly layout: Layout | '';
  readonly offset: number;
  readonly enabled: boolean;
  readonly days: number;
  readonly sample: number;
  readonly consent: boolean;
  readonly paths: readonly PageStats[];
  readonly visits: readonly Visit[];
  readonly more: boolean;
  readonly limit: number;
};

export type Heatmap = {
  readonly page: RecordedPage | null;
  readonly box: Box | null;
  readonly columns: number;
  readonly rows: number;
  readonly views: number;
  readonly limited: boolean;
  readonly clicks: number;
  readonly moves: number;
  readonly cells: readonly (readonly [number, number, number])[];
  readonly reach: readonly number[];
};

// Для текстового описания объединяем мелкие ячейки в четверти ширины
// и десятые доли высоты. Читаем три самые активные области текущего слоя.
export var hotspots = (
  map: Pick<Heatmap, 'cells' | 'columns' | 'rows'>,
  layer: 'clicks' | 'moves'
) => {
  const areas = new Map<number, number>();
  const channel = layer === 'clicks' ? 1 : 2;
  map.cells.forEach((cell) => {
    const column = cell[0] % map.columns;
    const row = Math.floor(cell[0] / map.columns);
    const area =
      4 * Math.floor(((row + 0.5) * 10) / map.rows) +
      Math.floor(((column + 0.5) * 4) / map.columns);
    void (
      cell[channel] && areas.set(area, (areas.get(area) ?? 0) + cell[channel])
    );
  });
  return [...areas]
    .toSorted((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, 3)
    .map(({ 0: area, 1: count }) => {
      const left = (area % 4) * 25;
      const top = Math.floor(area / 4) * 10;
      return { left, right: left + 25, top, bottom: top + 10, count };
    });
};

export type Box = readonly [number, number, number, number];
type Point = readonly [number, 0 | 1 | 2 | 3, number, number];
type Part = {
  readonly n: number;
  readonly box: Box;
  readonly duration: number;
  readonly events: readonly Point[];
};
export type Recording = {
  readonly visit: string;
  readonly timeZone: string;
  readonly pages: readonly (RecordedPage & {
    readonly parts: readonly Part[];
  })[];
};

export var elapsed = (ms: number): string =>
  ((s) =>
    [Math.floor(s / 60), s % 60]
      .map((_) => String(_).padStart(2, '0'))
      .join(':'))(Math.floor(ms / 1000));

type Sample = {
  readonly at: number;
  readonly x: number;
  readonly y: number;
  readonly box: Box;
  readonly touch: boolean;
};
type Series = {
  readonly scroll: Sample[];
  readonly pointers: Sample[];
  readonly presses: Sample[];
  readonly changes: { at: number; box: Box }[];
  readonly activity: { at: number }[];
};
type Segment = Series & {
  readonly page: RecordedPage;
  readonly at: number;
  readonly end: number;
};

// Списки для двоичного поиска строятся один раз на визит. Время каждой
// страницы относительно начала визита не включает время в фоне.
const _series = (parts: readonly Part[]): Series => {
  const result: Series = {
    scroll: [],
    pointers: [],
    presses: [],
    changes: [],
    activity: [],
  };
  let at = 0;
  parts.forEach(({ box, events, duration }) => {
    result.changes.push({ at, box });
    events.forEach(({ 0: t, 1: kind, 2: x, 3: y }) => {
      // Перекрытия в повреждённых пачках не должны ломать порядок поиска.
      at = Math.max(at, t);
      const sample = { at, x, y, box, touch: kind === 2 };
      result.activity.push(sample);
      if (kind === 3) result.scroll.push(sample);
      else {
        // Мышь остаётся на месте в окне, даже если документ прокручен
        // колёсиком. Отметка нажатия, наоборот, привязана к документу.
        const scroll = result.scroll.at(-1);
        result.pointers.push({
          ...sample,
          x: x - (scroll?.x ?? 0),
          y: y - (scroll?.y ?? 0),
        });
      }
      void ((kind === 1 || kind === 2) && result.presses.push(sample));
    });
    at = Math.max(at, duration);
  });
  return result;
};

export var timeline = (recording: Recording): Segment[] => {
  let at = 0;
  return recording.pages.map((page) => ({
    page,
    at,
    end: (at += Math.max(1, page.duration)),
    ..._series(page.parts),
  }));
};

const _index = (series: readonly { at: number }[], time: number) => {
  let lo = 0;
  let hi = series.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (series[mid]!.at <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
};

export var pageIndex = (segments: readonly Segment[], time: number): number =>
  Math.max(0, _index(segments, time));

// Если переход начался сразу после нажатия, оставляем его видимым
// на последнем кадре. Длительность визита и ручная перемотка не меняются.
export var holdPress = (segment: Segment): boolean => {
  const press = segment.presses.at(-1);
  return !!press && segment.page.duration - press.at < 280;
};

// Длинная пауза укорачивается только при воспроизведении. Ползунок
// всегда показывает настоящую длительность и позволяет попасть в любое место.
export var skipIdle = (segment: Segment, time: number): number => {
  const local = time - segment.at;
  const i = _index(segment.activity, local);
  const previous = segment.activity[i]?.at ?? 0;
  const next = segment.activity[i + 1]?.at ?? segment.page.duration;
  return local - previous >= 1200 && next - local > 1500
    ? segment.at + next - 300
    : time;
};

const _sample = (
  series: readonly Sample[],
  time: number
): Sample | undefined => {
  const i = _index(series, time);
  const before = series[i];
  const after = series[i + 1];
  return before &&
    after &&
    before.box === after.box &&
    !before.touch &&
    !after.touch &&
    after.at - before.at < 280
    ? ((ratio) => ({
        ...before,
        x: before.x + ratio * (after.x - before.x),
        y: before.y + ratio * (after.y - before.y),
      }))((time - before.at) / (after.at - before.at))
    : before;
};

export var frameAt = (segment: Segment, time: number) => {
  const t = time - segment.at;
  const cursor = _sample(segment.pointers, t);
  const press = segment.presses[_index(segment.presses, t)];
  return {
    box: segment.changes[Math.max(0, _index(segment.changes, t))]!.box,
    scroll: _sample(segment.scroll, t),
    cursor: cursor?.touch ? undefined : cursor,
    press:
      press && t - press.at < 550
        ? { ...press, age: (t - press.at) / 550 }
        : undefined,
  };
};

export type Frame = ReturnType<typeof frameAt>;

// Сохраняем долю пройденного пути прокрутки, чтобы конец документа
// остался концом и после правки страницы или подгрузки картинок.
export var project = (frame: Frame, width: number, height: number) => {
  const { scroll, cursor, press, box } = frame;
  const x = scroll
    ? (scroll.x * Math.max(0, width - box[0])) /
      Math.max(1, scroll.box[2] - scroll.box[0])
    : 0;
  const y = scroll
    ? (scroll.y * Math.max(0, height - box[1])) /
      Math.max(1, scroll.box[3] - scroll.box[1])
    : 0;
  const locate = (point: Sample) => ({
    x: (point.x * width) / point.box[2] - x,
    y: (point.y * height) / point.box[3] - y,
  });
  return {
    x,
    y,
    cursor: cursor && {
      x: (cursor.x * box[0]) / cursor.box[0],
      y: (cursor.y * box[1]) / cursor.box[1],
    },
    press: press && { ...locate(press), age: press.age },
  };
};
