import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { type App, createApp } from '../src/app.ts';
import {
  REPLAY_PATH,
  REPLAY_SCRIPT_PATH,
  REPLAY_TABLES,
} from '../src/contexts/stats/index.ts';
import { DEMO } from './fixtures/demo.ts';

const _ORIGIN = 'https://site.test';
const _BROWSER = {
  'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/141 Safari/537.36',
  'accept-language': 'ru,en;q=0.8',
  accept: 'text/html',
};
const _SESSION = 'ab12ab12ab12ab12ab12ab12';
const _PASSWORD = 'correct horse battery';
let now: Date;
let app: App;
let dir: string;
let cookie: string;
const get = (path: string, headers: Record<string, string> = {}) =>
  app.fetch(
    new Request(_ORIGIN + path, { headers: { ..._BROWSER, ...headers } }),
    { requestIP: () => ({ address: '203.0.113.11' }) }
  );
const call = (
  path: string,
  method = 'GET',
  body?: unknown,
  auth: Record<string, string> = { cookie }
) =>
  app.fetch(
    new Request(`${_ORIGIN}/manager/api${path}`, {
      method,
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
const login = async (email: string, setup = false) =>
  (
    await call(
      setup ? '/setup' : '/session',
      'POST',
      {
        email,
        password: _PASSWORD,
        ...(setup ? { token: app.identity.setup.token() } : {}),
      },
      {}
    )
  ).headers
    .get('set-cookie')
    ?.split(';')[0] ?? '';
const open = async (path = '/', headers: Record<string, string> = {}) => {
  const html = await (await get(path, headers)).text();
  const key = /data-page="([0-9a-z]+)" data-sample=/.exec(html)?.[1];
  expect(key).toBeTruthy();
  return key!;
};
const post = (
  body: unknown,
  headers: Record<string, string> = {},
  address = '203.0.113.11'
) =>
  app.fetch(
    new Request(_ORIGIN + REPLAY_PATH, {
      method: 'POST',
      headers: {
        ..._BROWSER,
        origin: _ORIGIN,
        'sec-fetch-site': 'same-origin',
        'content-type': 'text/plain;charset=UTF-8',
        ...headers,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    { requestIP: () => ({ address }) }
  );
const batch = (page: string, position = 0) => ({
  page,
  session: _SESSION,
  position,
  n: 0,
  box: [1200, 600, 1200, 2400],
  duration: 4500,
  events: [
    [0, 3, 0, 0],
    [120, 0, 600, 1200],
    [320, 3, 0, 700],
    [520, 1, 600, 1200],
  ] as const,
});
const report = () => app.stats.replays.report();
const map = () => app.stats.replays.heatmap({ path: '/', layout: 'desktop' });
beforeEach(() => {
  now = new Date('2026-12-15T12:00:00Z');
  dir = mkdtempSync(join(tmpdir(), 'eile-replay-'));
  app = createApp({
    scaffold: DEMO,
    clock: () => now,
    databasePath: join(dir, 'site.db'),
    mediaCache: join(dir, 'cache'),
  });
  app.stats.settings.save({ enabled: true, timeZone: 'UTC' });
  cookie = '';
});
afterEach(() => {
  app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('вебвизор в ядре', () => {
  it('только по выбору владельца, отдельный скрипт с долгим кэшем и коротким тегом на готовых страницах', async () => {
    const plain = await (await get('/')).text();
    expect(plain).not.toContain(REPLAY_PATH);
    expect((await post({})).status).toBe(404);
    expect((await get(REPLAY_SCRIPT_PATH)).status).toBe(404);
    app.stats.settings.save({
      replay: true,
      replaySample: 25,
      replayConsent: true,
    });
    const first = await get('/');
    const body = await first.text();
    expect(body).toContain(REPLAY_SCRIPT_PATH);
    expect(body).toContain('data-sample="25" data-consent="1"');
    expect(body.length - plain.length).toBeLessThan(200);
    expect((await get('/')).headers.get('x-cache')).toBe('hit');
    expect(
      (await get('/', { 'if-none-match': first.headers.get('etag')! })).status
    ).toBe(304);
    const script = await get(REPLAY_SCRIPT_PATH, { 'accept-encoding': 'br' });
    expect(script.headers.get('cache-control')).toContain('immutable');
    expect(script.headers.get('vary')).toContain('sec-gpc');
    for (const header of ['dnt', 'sec-gpc']) {
      const empty = await get(REPLAY_SCRIPT_PATH, { [header]: '1' });
      expect(empty.status).toBe(204);
      expect(empty.headers.get('content-type')).toContain('text/javascript');
      expect(empty.headers.get('cache-control')).toBe('no-store');
      expect(empty.headers.get('vary')).toContain(header);
      expect(await empty.text()).toBe('');
    }
    const bytes = await script.bytes();
    expect(bytes.byteLength).toBeLessThan(2400);
    const js = brotliDecompressSync(bytes).toString();
    expect(js).toContain('pointermove');
    expect(js).not.toMatch(
      /keydown|keyup|\.value\b|localStorage|\.cookie\b|MutationObserver|innerHTML|outerHTML|textContent/
    );
    expect(await (await get('/missing')).text()).not.toContain(REPLAY_PATH);
    expect(await (await get('/index.md')).text()).not.toContain(REPLAY_PATH);
    app.stats.settings.save({ enabled: false });
    expect(await (await get('/')).text()).not.toContain(REPLAY_PATH);
    expect((await post({})).status).toBe(404);
  });

  it('визит с переходами и возвратом, пачки вне порядка, повтор и два размера экрана', async () => {
    app.stats.settings.save({ replay: true });
    const home = await open('/?secret=hidden#anchor');
    const post1 = {
      ...batch(home),
      n: 1,
      duration: 5000,
      events: [
        [4800, 3, 0, 1800],
        [4900, 2, 601, 1202],
      ],
    };
    expect((await post(post1)).status).toBe(204);
    await post(batch(home));
    await post(post1);
    now = new Date(now.getTime() + 6000);
    const blog = await open('/blog/page-2');
    await post(batch(blog, 1));
    now = new Date(now.getTime() + 5000);
    const back = await open('/');
    await post({
      ...batch(back, 2),
      box: [390, 760, 390, 1500],
      events: [[300, 2, 180, 360]],
    });
    const { visits } = report();
    expect(visits).toHaveLength(1);
    const visit = visits[0]!;
    expect(visit.visit).not.toBe(_SESSION);
    expect(visit).toMatchObject({
      path: '/',
      pages: 3,
      duration: 14000,
      clicks: 4,
      layout: 'desktop',
    });
    const { pages } = app.stats.replays.detail(visit.visit);
    expect(pages.map((_) => _.path)).toEqual(['/', '/blog/page-2', '/']);
    expect(pages[0]?.parts.map((_) => _.n)).toEqual([0, 1]);
    expect(pages[0]?.parts[0]?.events).toEqual(batch(home).events);
    expect(pages[0]?.depth).toBe(100);
    expect(pages[2]?.layout).toBe('mobile');
    expect(JSON.stringify(pages)).not.toMatch(
      /secret|hidden|203\.0|Mozilla|ab12ab12/
    );
    expect(
      app.stats.replays.report({ path: '/blog/page-2' }).visits[0]?.pages
    ).toBe(3);
    expect(map()).toMatchObject({
      views: 1,
      clicks: 2,
      moves: 1,
      cells: [[8224, 2, 1]],
      reach: Array(10).fill(1),
    });
    expect(
      app.stats.replays.heatmap({ path: '/', layout: 'mobile' })
    ).toMatchObject({ views: 1, clicks: 1, moves: 0 });
    expect(app.stats.report().totals).toEqual({ views: 3, visitors: 1 });
  });

  it('возврат из памяти браузера продолжает визит без повторного запроса документа', async () => {
    app.stats.settings.save({ replay: true });
    const home = await open();
    await post(batch(home));
    await post(batch(home, 1));
    await post(batch(home, 2));
    expect(report().visits[0]?.pages).toBe(1);
    const blog = await open('/blog');
    await post(batch(blog, 1));
    await post(batch(home, 2));
    await post(batch(blog, 3));
    await post(batch(home, 6));
    const { pages } = app.stats.replays.detail(report().visits[0]!.visit);
    expect(pages.map((_) => _.path)).toEqual(['/', '/blog', '/', '/blog']);
    expect(app.stats.report().totals.views).toBe(2);
  });

  it('случайные номера вкладок разделяют визиты даже при том же адресе и браузере', async () => {
    app.stats.settings.save({ replay: true });
    const home = await open();
    await post(batch(home));
    const other = await open();
    await post({
      ...batch(other),
      session: '0'.repeat(24),
      box: [2400, 1200, 2400, 4800],
      events: [
        [0, 3, 0, 0],
        [300, 1, 1200, 2400],
      ],
    });
    expect(report().visits).toHaveLength(2);
    expect(map()).toMatchObject({ views: 2, clicks: 2, cells: [[8224, 2, 1]] });
    expect(app.stats.report().totals.visitors).toBe(1);
  });

  it('фильтрует адрес, даты и ширину окна, пагинация сохраняет порядок при равном времени', async () => {
    app.stats.settings.save({ replay: true });
    for (let i = 0; i < 27; i++) {
      const key = await open();
      await post({ ...batch(key), session: i.toString(16).padStart(24, '0') });
    }
    const first = report();
    const last = app.stats.replays.report({ offset: first.limit });
    expect(first.more).toBe(true);
    expect(last.more).toBe(false);
    expect(
      new Set([...first.visits, ...last.visits].map((_) => _.visit)).size
    ).toBe(27);
    expect(app.stats.replays.report({ layout: 'mobile' }).visits).toHaveLength(
      0
    );
    expect(
      app.stats.replays.report({ path: '/not-there' }).visits
    ).toHaveLength(0);
    expect(
      app.stats.replays.report({ to: '2026-12-13', from: '2026-12-10' }).visits
    ).toHaveLength(0);
  });

  it('ограничение частоты и срок допуска страницы переживают её повторное открытие', async () => {
    app.stats.settings.save({ replay: true });
    const part = batch(await open());
    for (let n = 0; n < 30; n++) await post({ ...part, n });
    await open();
    expect((await post({ ...part, n: 30 })).status).toBe(204);
    expect(map().clicks).toBe(30);
    now = new Date(now.getTime() + 60_000);
    await post({ ...part, n: 30 });
    expect(map().clicks).toBe(31);
    now = new Date(now.getTime() + 30 * 60_000);
    await post({ ...part, n: 31 });
    expect(map().clicks).toBe(31);
  });

  it('сдерживает размер страницы и всего визита, сохраняя полные пачки', async () => {
    app.stats.settings.save({ replay: true });
    for (let position = 0; position < 4; position++) {
      const part = batch(await open(), position);
      for (let n = 0; n < 76; n++) {
        await post({ ...part, n, events: Array(160).fill([0, 0, 25, 50]) });
        now = new Date(now.getTime() + 2200);
      }
    }
    const pages = app.stats.replays.detail(report().visits[0]!.visit).pages;
    expect(pages.map((_) => _.points)).toEqual([12000, 12000, 12000]);
    expect(map()).toMatchObject({ moves: 36000, views: 3, limited: false });
  });

  it('принимает только короткие пачки чисел с родного сайта', async () => {
    app.stats.settings.save({ replay: true });
    const part = batch(await open());
    expect((await get(REPLAY_PATH)).status).toBe(405);
    expect((await post(part, { origin: 'https://other.test' })).status).toBe(
      403
    );
    expect((await post(part, { 'sec-fetch-site': 'cross-site' })).status).toBe(
      403
    );
    expect((await post(part, { 'content-type': 'text/plainx' })).status).toBe(
      415
    );
    expect((await post('x'.repeat(8193))).status).toBe(413);
    for (const bad of [
      null,
      '{',
      [],
      { ...part, notes: 'do not store' },
      { ...part, session: 'contact@example.com' },
      { ...part, page: '/blog' },
      { ...part, n: 120 },
      { ...part, box: [0, 1, 2, 3] },
      { ...part, box: [100, 100, 10, 200] },
      { ...part, events: [[0, 0, 1, 'private']] },
      { ...part, events: [[0, 9, 1, 2]] },
      {
        ...part,
        events: [
          [10, 1, 20, 30],
          [1, 1, 20, 30],
        ],
      },
      { ...part, events: [[0, 1, 2400, 30]] },
      { ...part, events: Array(161).fill([0, 1, 0, 0]) },
    ])
      expect((await post(bad)).status).toBe(400);
    expect(report().visits).toHaveLength(0);
  });

  it('без настоящего просмотра, с DNT, GPC, после выключения и смены дня нет записей', async () => {
    app.stats.settings.save({ replay: true });
    const key = await open('/', { dnt: '1' });
    const part = batch(key);
    for (const headers of [
      { 'sec-gpc': '1' },
      { 'sec-purpose': 'prefetch' },
      { 'user-agent': 'curl/8.0' },
      { 'sec-fetch-dest': 'iframe' },
    ] as Record<string, string>[]) {
      await get('/', headers);
      expect((await post(part)).status).toBe(204);
    }
    expect(report().visits).toHaveLength(0);
    await open();
    await post(part, { dnt: '1' });
    await post(part, { 'sec-gpc': '1' });
    await post(part, {}, '198.51.100.40');
    await post({ ...part, page: '1234' });
    app.stats.settings.save({ replaySample: 1 });
    await post(part);
    app.stats.settings.save({ replay: false });
    app.stats.settings.save({ replay: true, replaySample: 100 });
    await post(part);
    expect(report().visits).toHaveLength(0);
    await open();
    now = new Date('2026-12-16T00:01:00Z');
    await post(part);
    expect(report().visits).toHaveLength(0);
  });
});

describe('вебвизор в менеджере', () => {
  beforeEach(async () => {
    cookie = await login('admin@example.com', true);
    expect(cookie).toBeTruthy();
    await call('/stats/settings', 'PUT', { replay: true });
  });
  it('только сеанс администратора, кадр из опубликованной страницы без скриптов и повторного счёта', async () => {
    const admin = app.identity.users.list()[0]!;
    const authorization =
      'Bearer ' + app.identity.apiTokens.issue(admin.id, 'tool').token;
    await app.identity.users.create({
      email: 'ed@example.com',
      password: _PASSWORD,
      role: 'editor',
    });
    const editor = await login('ed@example.com');
    expect((await call('/stats/replay', 'GET', undefined, {})).status).toBe(
      401
    );
    expect(
      (await call('/stats/replay', 'GET', undefined, { authorization })).status
    ).toBe(403);
    expect(
      (
        await call(
          '/stats/settings',
          'PUT',
          { enabled: true },
          { authorization }
        )
      ).status
    ).toBe(403);
    expect(
      (
        await call(
          '/stats/settings',
          'PUT',
          { replay: false },
          { authorization }
        )
      ).status
    ).toBe(403);
    expect(
      (await call('/stats/replay', 'GET', undefined, { cookie: editor })).status
    ).toBe(403);
    expect(
      (await call('/stats/replay', 'DELETE', undefined, { cookie: editor }))
        .status
    ).toBe(403);
    const key = await open('/blog/page-2');
    await post(batch(key));
    expect(await (await get('/blog/page-2', { cookie })).text()).not.toContain(
      REPLAY_PATH
    );
    const visit = report().visits[0]!;
    const page = app.stats.replays.detail(visit.visit).pages[0]!;
    for (const path of [
      '/stats/replay',
      '/stats/replay/visits/' + visit.visit,
      '/stats/replay/map?path=%2Fblog%2Fpage-2&layout=desktop',
      '/stats/replay/frame/' + page.id,
    ]) {
      const response = await call(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(
        (await call(path, 'GET', undefined, { cookie: editor })).status
      ).toBe(403);
      expect(
        (await call(path, 'GET', undefined, { authorization })).status
      ).toBe(403);
    }
    const frame = await call('/stats/replay/frame/' + page.id);
    expect(frame.headers.get('content-security-policy')).toContain(
      "script-src 'none'"
    );
    const body = await frame.text();
    expect(body).toContain('data-eile-frame');
    expect(body).not.toContain('<script');
    expect(body).not.toContain('data-eile-bar');
    expect(body).not.toContain(REPLAY_PATH);
    expect(app.stats.report().totals.views).toBe(1);
    expect(
      (await call('/stats/replay/visits/' + visit.visit, 'DELETE')).status
    ).toBe(200);
    await open('/blog/page-2');
    await post({ ...batch(key), n: 1 });
    expect((await call('/stats/replay/visits/' + visit.visit)).status).toBe(
      404
    );
    expect((await call('/stats/replay/frame/' + page.id)).status).toBe(404);
  });
  it('неверные настройки и фильтры отвергаются без изменения текущих', async () => {
    for (const value of [
      { replayDays: 0 },
      { replayDays: 31 },
      { replaySample: 0 },
      { replaySample: 101 },
      { replayDays: 1.2 },
    ])
      expect((await call('/stats/settings', 'PUT', value)).status).toBe(422);
    for (const query of [
      '?layout=constructor',
      '?offset=-1',
      '?days=367',
      '/map?path=/',
      '/map?layout=desktop',
    ])
      expect((await call('/stats/replay' + query)).status).toBe(422);
    expect(app.stats.settings.get()).toMatchObject({
      replay: true,
      replayDays: 7,
      replaySample: 100,
    });
  });
  it('в кадре нет снятой с публикации страницы, запись остаётся в маршруте', async () => {
    await post(batch(await open('/o-proekte')));
    const path = '/manager/api/stats/replay/frame/';
    const page = app.stats.replays.detail(report().visits[0]!.visit).pages[0]!;
    const url = path + page.id;
    expect((await get(url, { cookie })).status).toBe(200);
    app.content.pages.unpublish(app.content.published.byPath(page.path)!.id);
    const frame = await get(url, { cookie });
    expect(frame.status).toBe(404);
    expect(await frame.text()).not.toContain('data-eile-frame');
    expect(report().visits[0]?.path).toBe(page.path);
  });
  it('сокращение срока хранения сразу удаляет старые записи и при выключенном сборе', async () => {
    app.stats.settings.save({ replayDays: 30 });
    await post(batch(await open()));
    app.stats.settings.save({ replay: false });
    now = new Date('2026-12-25T13:00:00Z');
    expect(report().enabled).toBe(false);
    expect(app.stats.replays.report({ days: 30 }).visits).toHaveLength(1);
    app.stats.settings.save({ replayDays: 3 });
    const db = new Database(join(dir, 'site.db'), { readonly: true });
    expect(
      db.query('SELECT count(*) AS n FROM stats_replay_parts').get()
    ).toEqual({ n: 0 });
    db.close();
    expect(app.stats.replays.report({ days: 30 }).visits).toHaveLength(0);
  });
  it('восстановление сбрасывает записи и допуски, сводки есть и в копии «до»', async () => {
    const part = batch(await open());
    await post(part);
    const bytes = new TextEncoder().encode(JSON.stringify(app.archive()));
    await post(batch(await open('/blog'), 1));
    expect(report().visits[0]?.pages).toBe(2);
    const { savedTo } = await app.restore(bytes);
    expect(savedTo).toBeTruthy();
    const before = new Database(savedTo!, { readonly: true });
    for (const table of REPLAY_TABLES)
      expect(before.query(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({
        n: 0,
      });
    expect(
      before
        .query(
          "SELECT sum(views) AS views FROM stats_daily WHERE dimension = 'total'"
        )
        .get()
    ).toEqual({ views: 2 });
    before.close();
    await post({ ...part, n: 1 });
    expect(report().visits).toHaveLength(0);
    expect(app.stats.report().totals.views).toBe(1);
  });
  it('очистка по сроку и вручную без потери сводок, в копиях нет действий', async () => {
    await post(batch(await open()));
    const copy = join(dir, 'copy.db');
    app.backup(copy);
    const db = new Database(copy, { readonly: true });
    const archive = app.archive();
    for (const table of REPLAY_TABLES) {
      expect(db.query(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({
        n: 0,
      });
      expect(Object.keys(archive.tables)).not.toContain(table);
    }
    db.close();
    now = new Date('2026-12-21T23:59:00Z');
    expect(report().visits).toHaveLength(1);
    now = new Date('2026-12-22T00:00:00Z');
    expect(report().visits).toHaveLength(0);
    await post(batch(await open()));
    expect(report().visits).toHaveLength(1);
    expect((await call('/stats/replay', 'DELETE')).status).toBe(200);
    expect(report().visits).toHaveLength(0);
    expect(app.stats.report().totals.views).toBe(2);
    const raw = new Database(join(dir, 'site.db'), { readonly: true });
    expect(
      raw.query('SELECT count(*) AS n FROM stats_replay_parts').get()
    ).toEqual({ n: 0 });
    raw.close();
  });
});
