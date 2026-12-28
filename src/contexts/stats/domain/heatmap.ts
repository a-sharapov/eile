import {
  type Heatmap,
  isPress,
  REPLAY_LIMITS,
  type ReplayFilter,
  type ReplayStore,
} from './replay.ts';

// Непустые ячейки считаем в двух буферах постоянного размера. Длинные записи
// читаются по одной пачке, граница выборки проходит только между страницами.
export var heatmapOf = (
  store: Pick<ReplayStore, 'heatPages' | 'heatPoints' | 'box'>,
  filter: ReplayFilter
): Heatmap => {
  const candidates = store.heatPages(filter);
  const { columns, rows, heatPages, heatPoints } = REPLAY_LIMITS;
  let points = 0;
  const end = candidates.findIndex(
    (_, i) => i >= heatPages || (points += _.points) > heatPoints
  );
  const pages = end < 0 ? candidates : candidates.slice(0, end);
  const presses = new Uint32Array(columns * rows);
  const moves = new Uint32Array(columns * rows);
  let clicks = 0;
  let motion = 0;
  store.heatPoints(filter, pages.length, (box, kind, x, y) => {
    const cell =
      Math.min(rows - 1, Math.floor((y * rows) / box[3])) * columns +
      Math.min(columns - 1, Math.floor((x * columns) / box[2]));
    void (isPress(kind)
      ? ((presses[cell] = (presses[cell] ?? 0) + 1), clicks++)
      : kind === 0 && ((moves[cell] = (moves[cell] ?? 0) + 1), motion++));
  });
  const cells: [number, number, number][] = [];
  presses.forEach(
    (value, i) =>
      void ((value || moves[i]) && cells.push([i, value, moves[i] ?? 0]))
  );
  return {
    page: pages[0] ?? null,
    box: pages[0] ? store.box(pages[0].id) : null,
    columns,
    rows,
    views: pages.length,
    limited: end >= 0,
    clicks,
    moves: motion,
    cells,
    reach: Array.from(
      { length: 10 },
      (_, i) => pages.filter((page) => page.depth >= 10 * (i + 1)).length
    ),
  };
};
