import { describe, expect, it } from 'bun:test';
import { runInNewContext } from 'node:vm';
import {
  parseReplay,
  type ReplayBatch,
} from '../src/contexts/stats/domain/replay.ts';
import client from '../src/contexts/stats/infrastructure/replay.client.js' with { type: 'text' };

type Options = {
  since?: number;
  consent?: boolean;
  granted?: boolean;
  storage?: Map<string, string> | null;
  dnt?: boolean;
  gpc?: boolean;
  frame?: boolean;
  manager?: boolean;
  prerender?: boolean;
  sample?: number;
  opener?: boolean;
};

// Настоящий скрипт с управляемыми часами и ровно теми полями DOM, которые
// он вправе читать. Ни текста, ни адресов, ни содержимого полей здесь нет.
const run = (options: Options = {}) => {
  let now = 0;
  let timer = 0;
  let layouts = 0;
  let checks = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const calls: ReplayBatch[] = [];
  const storage =
    options.storage === undefined ? new Map<string, string>() : options.storage;
  const listeners = new Map<string, ((event: object) => void)[]>();
  const listen = (
    type: string,
    handler: (event: object) => void,
    config?: { signal: AbortSignal; passive: boolean }
  ) => {
    if (config) expect(config.passive).toBe(true);
    const before = listeners.get(type) ?? [];
    listeners.set(type, [
      ...before,
      (event) => {
        if (!config?.signal.aborted) handler(event);
      },
    ]);
  };
  const emit = (type: string, fields: object = {}) => {
    const event = {
      type,
      isTrusted: true,
      detail: 1,
      pageX: 160,
      pageY: 210,
      target: { closest: () => (checks++, false) },
      ...fields,
    };
    listeners.get(type)?.forEach((fn) => void fn(event));
  };
  const advance = (ms: number) => {
    const until = now + ms;
    while (true) {
      const next = [...timers]
        .filter((_) => _[1].at <= until)
        .toSorted((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]);
      now = next[1].at;
      next[1].run();
    }
    now = until;
  };
  const doc = {
    hidden: false,
    prerendering: !!options.prerender,
    querySelector: () => options.manager,
    currentScript: {
      dataset: {
        page: '100a',
        sample: String(options.sample ?? 100),
        consent: options.consent ? '1' : '0',
      },
    },
    documentElement: {
      get scrollWidth() {
        layouts++;
        return 1200;
      },
      get scrollHeight() {
        layouts++;
        return 3000;
      },
    },
    addEventListener: listen,
  };
  const win = {
    addEventListener: listen,
    eileReplay: options.granted,
    opener: options.opener,
  };
  const globals = {
    window: win,
    document: doc,
    self: win,
    top: options.frame ? {} : win,
    addEventListener: listen,
    history: { length: 1 },
    navigator: {
      doNotTrack: options.dnt ? '1' : '0',
      globalPrivacyControl: options.gpc,
    },
    performance: { now: () => now },
    Date: { now: () => 1000000 + (options.since ?? 0) + now },
    innerWidth: 1200,
    innerHeight: 650,
    scrollX: 0,
    scrollY: 0,
    crypto,
    AbortController,
    sessionStorage: {
      getItem: (key: string) => storage!.get(key) ?? null,
      setItem: (key: string, value: string) => storage!.set(key, value),
      removeItem: (key: string) => storage!.delete(key),
    },
    setTimeout: (run: () => void, ms: number) => (
      timers.set(++timer, { at: now + ms, run }),
      timer
    ),
    clearTimeout: (id: number) => timers.delete(id),
    fetch: (path: string, init: RequestInit & { body: string }) => {
      expect(path).toBe('/_cms/replay');
      expect(init).toMatchObject({
        method: 'POST',
        keepalive: true,
        mode: 'same-origin',
        credentials: 'omit',
        referrerPolicy: 'origin',
      });
      expect(init.body.length).toBeLessThan(8192);
      const part = parseReplay(JSON.parse(init.body));
      expect(part).not.toBeNull();
      calls.push(part!);
      return Promise.resolve();
    },
  };
  runInNewContext(client, globals);
  return {
    advance,
    emit,
    calls,
    doc,
    storage,
    globals,
    timers,
    listeners,
    layouts: () => layouts,
    checks: () => checks,
  };
};

describe('лёгкая запись в браузере', () => {
  it('DNT, GPC, фрейм, полоска правки и пререндер обходятся без таймеров, слушателей и доступа к хранилищу', () => {
    for (const options of [
      { dnt: true },
      { gpc: true },
      { frame: true },
      { manager: true },
      { prerender: true },
    ]) {
      const ctx = run(options);
      expect(ctx.listeners.size).toBe(0);
      expect(ctx.storage!.size).toBe(0);
      expect(ctx.timers.size).toBe(0);
      expect(ctx.layouts()).toBe(0);
    }
  });

  it('решение о выборке одно на визит, вне выборки действия не слушаются', () => {
    const storage = new Map([
      ['eile:replay', JSON.stringify(['f'.repeat(24), 2, 999999])],
    ]);
    const ctx = run({ sample: 10, storage });
    expect(ctx.listeners.has('pointermove')).toBe(false);
    expect(ctx.timers.size).toBe(0);
    expect(JSON.parse(storage.get('eile:replay')!)[1]).toBe(3);
  });

  it('согласие можно дать до скрипта или позже и отозвать вместе с очередью действий', () => {
    const first = run({ consent: true, granted: true });
    expect(first.listeners.has('click')).toBe(true);
    const ctx = run({ consent: true });
    expect(ctx.storage!.size).toBe(0);
    expect(ctx.listeners.has('click')).toBe(false);
    ctx.emit('click');
    ctx.emit('eile:replay', { detail: true });
    ctx.emit('eile:replay', { detail: true });
    ctx.emit('click');
    expect(ctx.storage!.size).toBe(1);
    ctx.emit('eile:replay', { detail: false });
    ctx.emit('pagehide');
    ctx.advance(30000);
    expect(ctx.calls).toHaveLength(0);
    expect(ctx.timers.size).toBe(0);
    expect(ctx.storage!.size).toBe(0);
    first.storage!.clear();
    first.emit('pageshow', { persisted: true });
    first.emit('click');
    first.emit('pagehide');
    expect(first.calls).toHaveLength(0);
  });

  it('при 1000 движений за секунду нет перестроения страницы и сетевых запросов, не больше девяти точек', () => {
    const ctx = run();
    for (let i = 0; i < 1000; i++) {
      ctx.emit('pointermove', { pageX: i });
      ctx.advance(1);
    }
    expect(ctx.checks()).toBeLessThanOrEqual(9);
    expect(ctx.layouts()).toBe(0);
    expect(ctx.calls).toHaveLength(0);
    expect(ctx.timers.size).toBe(1);
    ctx.advance(14000);
    expect(ctx.calls).toHaveLength(1);
    expect(ctx.calls[0]!.events.filter((_) => _[1] === 0)).toHaveLength(9);
    expect(ctx.layouts()).toBe(2);
    expect(ctx.timers.size).toBe(0);
    ctx.advance(50000);
    expect(ctx.calls).toHaveLength(1);
  });

  it('пропускает поля, клавиатуру и синтетические клики, сохраняет последние координаты прокрутки до ухода', () => {
    const ctx = run({ storage: null });
    ctx.emit('keydown');
    ctx.emit('click', { detail: 0 });
    ctx.emit('click', { isTrusted: false });
    ctx.emit('click', { target: { closest: () => true } });
    ctx.emit('auxclick', { button: 2 });
    ctx.emit('pointermove', { pointerType: 'touch' });
    ctx.globals.scrollY = 950;
    ctx.advance(60);
    ctx.emit('scroll');
    ctx.emit('click', { pointerType: 'touch', pageY: 1050 });
    ctx.advance(10);
    ctx.emit('auxclick', { button: 1 });
    ctx.emit('pagehide');
    ctx.doc.hidden = true;
    ctx.emit('visibilitychange');
    expect(ctx.calls).toHaveLength(1);
    expect(ctx.calls[0]?.events).toEqual([
      [0, 3, 0, 0],
      [60, 3, 0, 950],
      [60, 2, 160, 1050],
      [70, 1, 160, 210],
    ]);
    expect(ctx.timers.size).toBe(0);
  });

  it('скрытое время не входит в длительность, поворот экрана отделяет пачку, история меняет шаг', () => {
    const ctx = run();
    ctx.advance(1500);
    ctx.doc.hidden = true;
    ctx.emit('visibilitychange');
    ctx.advance(60000);
    ctx.doc.hidden = false;
    ctx.emit('visibilitychange');
    ctx.globals.innerWidth = 400;
    ctx.emit('resize');
    ctx.advance(300);
    ctx.emit('pagehide');
    expect(ctx.calls.map((_) => [_.n, _.box[0], _.duration])).toEqual([
      [0, 1200, 1500],
      [1, 1200, 1680],
      [2, 400, 1800],
    ]);
    const next = run({ storage: ctx.storage, since: 61800 });
    next.emit('pagehide');
    ctx.emit('pageshow', { persisted: true });
    ctx.emit('pagehide');
    expect(next.calls[0]!.position).toBe(1);
    expect(ctx.calls[3]!.position).toBe(2);
    expect(ctx.calls[3]!.session).toBe(next.calls[0]!.session);
    const tab = run({ storage: ctx.storage, since: 61800, opener: true });
    tab.emit('pagehide');
    expect(tab.calls[0]!.session).not.toBe(next.calls[0]!.session);
  });

  it('заполненная пачка уходит один раз, следующие действия начинают новую', () => {
    const ctx = run();
    for (let i = 0; i < 161; i++) ctx.emit('click');
    expect(ctx.calls).toHaveLength(1);
    expect(ctx.calls[0]?.events).toHaveLength(160);
    ctx.emit('pagehide');
    expect(ctx.calls[1]?.events).toHaveLength(2);
    expect(ctx.calls[1]?.n).toBe(1);
  });
});
