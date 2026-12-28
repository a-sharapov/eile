import { describe, expect, it } from 'bun:test';
import {
  elapsed,
  frameAt,
  holdPress,
  hotspots,
  pageIndex,
  project,
  type Recording,
  skipIdle,
  timeline,
} from '../manager/src/lib/replay.ts';

const first: Recording['pages'][number] = {
  id: 8,
  position: 0,
  path: '/',
  started: 1000,
  layout: 'desktop',
  width: 1200,
  height: 600,
  duration: 9000,
  clicks: 1,
  depth: 100,
  points: 6,
  parts: [
    {
      n: 0,
      box: [1200, 600, 1200, 2400],
      duration: 7500,
      events: [
        [0, 3, 0, 0],
        [100, 0, 500, 300],
        [220, 0, 800, 400],
        [300, 1, 800, 400],
        [600, 3, 0, 800],
      ],
    },
    {
      n: 1,
      box: [400, 800, 400, 3800],
      duration: 9000,
      events: [
        [7500, 3, 0, 3000],
        [8100, 2, 200, 3150],
      ],
    },
  ],
};
const visit: Recording = {
  visit: 'abc',
  timeZone: 'UTC',
  pages: [
    first,
    {
      ...first,
      id: 11,
      path: '/blog',
      position: 1,
      started: 12000,
      duration: 500,
      parts: [
        {
          n: 0,
          box: [800, 640, 800, 640],
          duration: 500,
          events: [[0, 3, 0, 0]],
        },
      ],
    },
    { ...first, id: 14, position: 2, started: 12500 },
  ],
};
const steps = timeline(visit);
const page = steps[0]!;

describe('воспроизведение визита', () => {
  it('текст карты описывает три самые активные области отдельно для каждого слоя', () => {
    const map = {
      rows: 256,
      columns: 64,
      cells: [
        [0, 3, 0],
        [1, 4, 0],
        [31, 5, 0],
        [32, 2, 0],
        [16383, 6, 8],
      ] as const,
    };
    expect(hotspots(map, 'clicks')).toEqual([
      { left: 0, right: 25, top: 0, bottom: 10, count: 7 },
      { left: 75, right: 100, top: 90, bottom: 100, count: 6 },
      { left: 25, right: 50, top: 0, bottom: 10, count: 5 },
    ]);
    expect(hotspots(map, 'moves')).toEqual([
      { left: 75, right: 100, top: 90, bottom: 100, count: 8 },
    ]);
  });
  it('единая шкала с границей на переходе, перемоткой назад и последним кадром', () => {
    expect(steps.map((_) => [_.at, _.end])).toEqual([
      [0, 9000],
      [9000, 9500],
      [9500, 18500],
    ]);
    expect(
      [8999, 9000, 9499, 9500, 18500, 20].map((t) => pageIndex(steps, t))
    ).toEqual([0, 1, 1, 2, 2, 0]);
    expect(frameAt(steps[2]!, 9600).cursor?.x).toBe(500);
    expect(elapsed(69000)).toBe('01:09');
  });
  it('интерполирует только близкие события, клик гаснет, касание не создаёт курсор', () => {
    expect(frameAt(page, 0).cursor).toBeUndefined();
    expect(frameAt(page, 160).cursor).toMatchObject({ x: 650, y: 350 });
    expect(frameAt(page, 300).press?.age).toBe(0);
    expect(frameAt(page, 850).press).toBeUndefined();
    expect(frameAt(page, 7499).box[0]).toBe(1200);
    expect(frameAt(page, 7500).box[0]).toBe(400);
    expect(frameAt(page, 8100).cursor).toBeUndefined();
    expect(frameAt(page, 8100).press?.touch).toBe(true);
  });
  it('показывает нажатие в момент ухода без сдвига границ визита', () => {
    const last = timeline({
      ...visit,
      pages: [{ ...first, duration: 8100 }, visit.pages[1]!],
    })[0]!;
    expect(holdPress(page)).toBe(false);
    expect(holdPress(steps[1]!)).toBe(false);
    expect(holdPress(last)).toBe(true);
    expect(last.end).toBe(8100);
    expect(frameAt(last, last.end).press?.touch).toBe(true);
  });
  it('курсор остаётся в окне при прокрутке, метка перемещается вместе с документом', () => {
    const view = project(frameAt(page, 600), 1200, 2400);
    expect(view.y).toBe(800);
    expect(view.cursor).toEqual({ x: 800, y: 400 });
    expect(view.press).toMatchObject({ x: 800, y: -400 });
    const bottom = project(frameAt(page, 8100), 400, 2600);
    expect(bottom.y).toBe(1800);
    expect(bottom.press?.x).toBe(200);
    expect(project(frameAt(steps[1]!, 9000), 800, 640).y).toBe(0);
  });
  it('пропуск паузы оставляет время до следующего действия и не перескакивает на другую страницу', () => {
    expect(skipIdle(page, 1000)).toBe(1000);
    expect(skipIdle(page, 3000)).toBe(7200);
    expect(skipIdle(steps[2]!, 12500)).toBe(16700);
    expect(skipIdle(page, 8999)).toBe(8999);
  });
});
