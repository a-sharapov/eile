import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type App, createApp } from '../src/app.ts';
import { DEMO } from '../tests/fixtures/demo.ts';

// Измеряем обработчик целиком, вместе с созданием Request и чтением тела.
// Здесь нет сети и браузера. Каждому запуску — отдельная временная база.
const _HEADERS = {
  accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
  'accept-encoding': 'gzip, deflate, br, zstd',
  'accept-language': 'de-DE,de;q=0.9,en;q=0.8',
  'user-agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-dest': 'document',
};
const _SERVER = { requestIP: () => ({ address: '203.0.113.7' }) };
const _LONG = Array.from(
  { length: 2000 },
  (_, i) => `<p id="a${i}">Глава ${i}. Текст длинной страницы ${i * 1317}</p>`
).join('');
const _ROUNDS = 7;

const _prepare = (app: App) => {
  app.design.components.save(
    'Greeting',
    `<script>import { request } from '$core'; let { prefix } = $props();</script><b>{prefix}, {request().query.name ?? 'гость'}</b>`
  );
  app.design.templates.save(
    'Greet',
    `<script>import Uncached from '$core/Uncached'; let { page } = $props();</script><h1>{page.title}</h1><Uncached name="Greeting" props={{ prefix: 'Привет' }} />`
  );
  app.content.pages.create({
    alias: 'greet',
    title: 'Привет',
    template: 'Greet',
    publish: true,
  });
  return app.content.pages.create({
    alias: 'long',
    title: 'Книга',
    template: 'Base',
    content: _LONG,
    publish: true,
  });
};

const _median = (values: number[]): string =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!.toFixed(2);

const _measure = async (
  app: App,
  path: string,
  status = 200,
  edit?: (i: number) => void
) => {
  const url = `https://site.test${path}`;
  const headers: Record<string, string> = { ..._HEADERS };
  const expected = edit ? 'miss' : 'hit';
  const fetchPage = () => app.fetch(new Request(url, { headers }), _SERVER);
  const first = await fetchPage();
  const bytes = (await first.arrayBuffer()).byteLength;
  if (status === 304) headers['if-none-match'] = first.headers.get('etag')!;
  const one = async () => {
    const response = await fetchPage();
    if (
      response.status !== status ||
      response.headers.get('x-cache') !== expected ||
      response.headers.get('content-encoding') !== 'br'
    ) {
      throw new Error(
        `Unexpected response for ${path}: ${response.status} ${response.headers.get('x-cache')}`
      );
    }
    await response.arrayBuffer();
  };
  const count = edit ? 8 : path.startsWith('/greet') ? 300 : 1500;
  const times: number[] = [];
  for (let round = 0; round <= _ROUNDS; round++) {
    let ms = 0;
    const start = performance.now();
    for (let i = 0; i < count; i++) {
      // Время самой правки из замера исключаем. Версия страницы и ETag новые.
      if (edit) edit(round * count + i);
      const before = edit ? performance.now() : 0;
      await one();
      if (edit) ms += performance.now() - before;
    }
    if (round > 0)
      times.push(((edit ? ms : performance.now() - start) * 1000) / count);
  }
  console.log(
    [expected, path, status, status === 304 ? 0 : bytes, _median(times)].join(
      '\t'
    )
  );
};

const dir = mkdtempSync(join(tmpdir(), 'eile-bench-'));
try {
  const app = createApp({
    scaffold: DEMO,
    databasePath: join(dir, 'test.db'),
    mediaCache: join(dir, 'media'),
    updateCheck: false,
  });
  try {
    const long = _prepare(app);
    console.log(
      `Bun ${Bun.version}, ${process.platform}/${process.arch}. Медиана ${_ROUNDS} серий после прогрева.`
    );
    console.log('Кэш\tПуть\tСтатус\tБайт br\tмкс/запрос');
    for (const mode of ['off', 'stats', 'replay']) {
      app.stats.settings.save({
        enabled: mode !== 'off',
        replay: mode === 'replay',
        timeZone: 'UTC',
      });
      console.log(`[${mode}]`);
      await _measure(app, '/');
      await _measure(app, '/long');
      await _measure(app, '/long', 304);
      await _measure(app, '/greet?name=Eile');
      await _measure(app, '/long', 200, (i) =>
        app.content.pages.edit(long, { title: `Книга ${mode} ${i}` })
      );
    }
  } finally {
    app.close();
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
