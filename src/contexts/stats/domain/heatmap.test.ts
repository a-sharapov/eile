import { describe, expect, it } from 'bun:test';
import { heatmapOf } from './heatmap.ts';
import {
  REPLAY_LIMITS,
  type ReplayBox,
  replayFilter,
  type ReplayPage,
} from './replay.ts';

const box: ReplayBox = [390, 844, 390, 2140];
const filter = replayFilter({ path: '/', layout: 'mobile' }, '2026-12-25');
const page = (points: number, id = 1): ReplayPage => ({
  id,
  position: 0,
  layout: 'mobile',
  path: '/',
  started: 1000,
  width: box[0],
  height: box[1],
  duration: 7500,
  clicks: 1,
  depth: id === 1 ? 100 : 55,
  points,
});

describe('границы тепловой карты', () => {
  it('пустая страница оставляет нулевой охват и не запрашивает размеры', () => {
    const data = heatmapOf(
      {
        heatPages: () => [],
        box: () => {
          throw new Error('Unexpected page');
        },
        heatPoints: (_, count) => expect(count).toBe(0),
      },
      filter
    );
    expect(data).toMatchObject({
      page: null,
      box: null,
      views: 0,
      limited: false,
      clicks: 0,
      moves: 0,
      cells: [],
      reach: Array(10).fill(0),
    });
  });
  it('граница документа входит в последнюю ячейку, прокрутка не закрашивает карту', () => {
    const data = heatmapOf(
      {
        heatPages: () => [page(2), page(2, 2)],
        box: () => box,
        heatPoints: (_, count, add) => {
          expect(count).toBe(2);
          add(box, 1, 0, 0);
          add(box, 3, 0, 590);
          add(box, 2, box[2], box[3]);
          add(box, 0, box[2], box[3]);
        },
      },
      filter
    );
    expect(data.cells).toEqual([
      [0, 1, 0],
      [REPLAY_LIMITS.columns * REPLAY_LIMITS.rows - 1, 1, 1],
    ]);
    expect(data.reach).toEqual([2, 2, 2, 2, 2, 1, 1, 1, 1, 1]);
  });
  it('лимит точек или просмотров отсекает всю следующую страницу', () => {
    const size = (points: number, n: number) =>
      heatmapOf(
        {
          heatPages: () =>
            Array.from({ length: n }, (_, i) => page(points, i + 1)),
          box: () => box,
          heatPoints: (_, count) =>
            expect(count).toBe(
              Math.min(
                n,
                REPLAY_LIMITS.heatPages,
                Math.floor(REPLAY_LIMITS.heatPoints / points)
              )
            ),
        },
        filter
      );
    expect(size(10000, 20)).toMatchObject({ views: 20, limited: false });
    expect(size(12000, 17)).toMatchObject({ views: 16, limited: true });
    expect(size(10, 1001)).toMatchObject({ views: 1000, limited: true });
  });
});
