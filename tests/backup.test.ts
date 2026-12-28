import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type App, createApp } from '../src/app.ts';
import { DEMO } from './fixtures/demo.ts';
import { expectMode, removeTemp } from './fixtures/platform.ts';

let app: App;
let admin: string;

const _PASSWORD = 'correct horse battery';

const call = (
  method: string,
  path: string,
  body?: Uint8Array | object,
  cookie = admin
) =>
  app.fetch(
    new Request(`http://localhost/manager/api${path}`, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body === undefined || body instanceof Uint8Array
          ? {}
          : { 'content-type': 'application/json' }),
      },
      body:
        body === undefined || body instanceof Uint8Array
          ? body
          : JSON.stringify(body),
    })
  );

const json = (response: Response) => response.json() as Promise<any>;

const cookieOf = (response: Response): string =>
  (response.headers.get('set-cookie') ?? '').split(';')[0]!;

const html = (path: string) =>
  app.fetch(new Request(`http://localhost${path}`)).then((_) => _.text());

const contacts = () => app.content.published.byPath('/kontakty')!.id;

const setup = async () => {
  admin = cookieOf(
    await call(
      'POST',
      '/setup',
      {
        token: app.identity.setup.token(),
        email: 'admin@example.com',
        password: _PASSWORD,
      },
      ''
    )
  );
};

beforeEach(async () => {
  app = createApp({ scaffold: DEMO });
  await setup();
});

afterEach(() => app.close());

const download = (format: 'db' | 'json') =>
  call('GET', `/backup?format=${format}`).then((_) => _.arrayBuffer());

describe('копия сайта', () => {
  it('файл .db возвращает сайт к моменту копии: страницы, шаблоны, кэш', async () => {
    await call('PATCH', `/pages/${contacts()}`, { title: 'Контакты v1' });
    const copy = new Uint8Array(await download('db'));
    expect(new TextDecoder().decode(copy.subarray(0, 15))).toBe(
      'SQLite format 3'
    );
    expect(await html('/kontakty')).toContain('Контакты v1');

    await call('PATCH', `/pages/${contacts()}`, { title: 'Контакты v2' });
    await call('POST', '/pages', { title: 'Лишняя', parentId: null });
    // Шаблон меняется после копии — восстановление вернёт и его, и уже собранные страницы.
    const template = await json(await call('GET', '/elements/template/Base'));
    await call('PUT', '/elements/template/Base', {
      source: `${template.source}\n<footer>после копии</footer>`,
    });
    expect(await html('/kontakty')).toContain('после копии');

    const restored = await json(await call('POST', '/backup', copy));
    expect(restored.savedTo).toBeNull();
    expect(app.content.published.byPath('/lishnyaya')).toBeNull();
    const page = await html('/kontakty');
    expect(page).toContain('Контакты v1');
    expect(page).not.toContain('после копии');
    // Тот, кто восстанавливал, остался в менеджере: в копии под его id — он же.
    expect((await call('GET', '/pages')).status).toBe(200);
  });

  it('JSON — те же записи текстом, без сеансов; восстанавливается так же', async () => {
    app.media.files.save({
      path: 'images/logo.png',
      data: new TextEncoder().encode('png'),
    });
    const archive = JSON.parse(
      new TextDecoder().decode(await download('json'))
    );
    expect(archive.format).toBe('cms-archive');
    expect(archive.migrations).toContain('media/002_alt');
    expect(Object.keys(archive.tables)).not.toContain('identity_sessions');
    expect(archive.tables.media_chunks[0].data.$base64).toBe(
      Buffer.from('png').toString('base64')
    );
    expect(archive.tables.media_files[0].data).toBeUndefined();

    await call('PATCH', `/pages/${contacts()}`, { title: 'Другое' });
    app.media.files.remove('images/logo.png');
    await call(
      'POST',
      '/backup',
      new TextEncoder().encode(JSON.stringify(archive))
    );
    expect(app.content.drafts.view(contacts())?.title).toBe('Контакты');
    expect(app.media.files.read('images/logo.png')).not.toBeNull();
  });

  it('JSON прежней версии, где файл целиком в media_files, восстанавливается кусками', async () => {
    const big = new Uint8Array(2_500_000).map((_, i) => (i * 7) % 256);
    const saved = app.media.files.save({ path: 'video/clip.mp4', data: big });
    const archive = JSON.parse(
      new TextDecoder().decode(await download('json'))
    );
    // Так писала копию версия до кусков: содержимое — колонка data, миграции media/005 нет.
    const old = {
      ...archive,
      migrations: archive.migrations.filter(
        (_: string) => _ !== 'media/005_chunks'
      ),
      tables: {
        ...Object.fromEntries(
          Object.entries(archive.tables).filter(
            ({ 0: name }) => name !== 'media_chunks'
          )
        ),
        media_files: archive.tables.media_files.map(
          (_: Record<string, unknown>) => ({
            ..._,
            data: { $base64: big.toBase64() },
          })
        ),
      },
    };
    app.media.files.remove('video/clip.mp4');
    await call(
      'POST',
      '/backup',
      new TextEncoder().encode(JSON.stringify(old))
    );
    const file = app.media.files.read('video/clip.mp4')!;
    expect(file.meta).toEqual(saved);
    expect(Bun.deepEquals(file.data(), big)).toBe(true);
    expect(file.chunk(1_048_570, 12)).toEqual(
      big.subarray(1_048_570, 1_048_582)
    );
  });

  it('чужой файл, битый JSON и копия из более новой версии не принимаются', async () => {
    const code = (body: Uint8Array) =>
      call('POST', '/backup', body)
        .then(json)
        .then((_) => _.error.code);
    expect(await code(new TextEncoder().encode('не копия'))).toBe(
      'backup.invalid'
    );
    expect(await code(new TextEncoder().encode('{"format":"x"}'))).toBe(
      'backup.invalid'
    );
    const archive = JSON.parse(
      new TextDecoder().decode(await download('json'))
    );
    expect(
      await code(
        new TextEncoder().encode(
          JSON.stringify({
            ...archive,
            migrations: [...archive.migrations, 'site/999_future'],
          })
        )
      )
    ).toBe('backup.newer');
    // Ничего не испорчено: сайт работает как прежде.
    expect(await html('/kontakty')).toContain('Контакты');
  });

  it('в копии под тем же id другой человек — сеанс закрывается', async () => {
    const owner = app.identity.users.list()[0]!;
    app.identity.apiTokens.issue(owner.id, 'Рабочее место');
    const archive = JSON.parse(
      new TextDecoder().decode(await download('json'))
    );
    archive.tables.identity_users[0].email = 'someone@example.com';
    await call(
      'POST',
      '/backup',
      new TextEncoder().encode(JSON.stringify(archive))
    );
    expect((await call('GET', '/pages')).status).toBe(401);
    expect(app.identity.apiTokens.list(owner.id)).toEqual([]);
  });

  it('после восстановления доступ остаётся только при неизменной учётной записи', async () => {
    const owner = app.identity.users.list()[0]!;
    const editor = await app.identity.users.create({
      email: 'editor@example.com',
      password: _PASSWORD,
      role: 'editor',
    });
    const before = app.archive();
    app.identity.apiTokens.issue(owner.id, 'Сборка');
    app.identity.apiTokens.issue(editor.id, 'Правки');
    const bytes = (data: unknown) =>
      new TextEncoder().encode(JSON.stringify(data));
    await app.restore(bytes(before));
    expect(app.identity.apiTokens.list(owner.id)).toHaveLength(1);
    expect(app.identity.apiTokens.list(editor.id)).toHaveLength(1);
    await app.restore(
      bytes({
        ...before,
        tables: {
          ...before.tables,
          identity_users: before.tables.identity_users!.map((_) =>
            _.id === editor.id ? { ..._, role: 'admin' } : _
          ),
        },
      })
    );
    expect(app.identity.apiTokens.list(editor.id)).toEqual([]);
    expect(app.identity.apiTokens.list(owner.id)).toHaveLength(1);
    expect((await call('GET', '/pages')).status).toBe(200);
  });

  it('отказывает неполной JSON-копии, сохраняя страницы, доступ и настройки', async () => {
    const archive = app.archive();
    const restore = (value: unknown) =>
      app.restore(new TextEncoder().encode(JSON.stringify(value)));
    const { content_pages: pages, ...other } = archive.tables;
    for (const patch of [
      { tables: other },
      { tables: { ...other, content_pages: null } },
      { tables: { ...other, content_pages: [{}] } },
      { tables: { ...other, content_pages: [null] } },
      { migrations: [] },
      { migrations: null },
      { migrations: [...archive.migrations, archive.migrations[0]] },
    ]) {
      await expect(restore({ ...archive, ...patch })).rejects.toMatchObject({
        code: 'backup.invalid',
      });
    }
    expect(app.archive().tables.content_pages).toEqual(pages);
    expect((await call('GET', '/pages')).status).toBe(200);
  });

  it('не применяет копию с испорченными настройками или правами', async () => {
    await call('PUT', '/stats/settings', { enabled: true, replay: false });
    await call('PUT', '/analytics/settings', { enabled: true });
    const archive = app.archive();
    const {
      stats_settings: stats,
      analytics_settings: analytics,
      identity_users: users,
    } = archive.tables;
    expect(stats).toHaveLength(1);
    expect(analytics).toHaveLength(1);
    await call('PATCH', `/pages/${contacts()}`, { title: 'До восстановления' });
    for (const patch of [
      {
        stats_settings: [
          { ...stats![0], value: '{"enabled":true,"replay":"false"}' },
        ],
      },
      { stats_settings: [{ ...stats![0], value: '{"replayDays":0}' }] },
      { stats_settings: [{ ...stats![0], value: '{' }] },
      { analytics_settings: [{ ...analytics![0], value: '[]' }] },
      {
        analytics_settings: [
          { ...analytics![0], value: '{"enabled":"false"}' },
        ],
      },
      { site_settings: [{ key: 'name', value: '{' }] },
      { site_settings: [{ key: 'languages', value: 'false' }] },
      { identity_users: [{ ...users![0], role: 'unknown' }] },
    ]) {
      const copy = { ...archive, tables: { ...archive.tables, ...patch } };
      await expect(
        app.restore(new TextEncoder().encode(JSON.stringify(copy)))
      ).rejects.toMatchObject({ code: 'backup.corrupt' });
      expect(await html('/kontakty')).toContain('До восстановления');
      expect((await call('GET', '/pages')).status).toBe(200);
      expect(app.archive().tables.stats_settings).toEqual(stats);
    }
  });

  it('битая связь между страницами в JSON не меняет дерево сайта', async () => {
    const archive = app.archive();
    const data = {
      ...archive,
      tables: {
        ...archive.tables,
        content_pages: archive.tables.content_pages!.map((_, i) =>
          i === 0 ? { ..._, parent_id: 999999 } : _
        ),
      },
    };
    await expect(
      app.restore(new TextEncoder().encode(JSON.stringify(data)))
    ).rejects.toMatchObject({
      code: 'backup.corrupt',
    });
    expect(app.archive().tables.content_pages).toEqual(
      archive.tables.content_pages
    );
  });

  it('страница не может стать собственным предком даже при целых внешних ключах', async () => {
    const archive = app.archive();
    const pages = archive.tables.content_pages!.map((_, i) =>
      i === 0 ? { ..._, parent_id: _.id } : _
    );
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        ...archive,
        tables: { ...archive.tables, content_pages: pages },
      })
    );
    await expect(app.restore(bytes)).rejects.toMatchObject({
      code: 'backup.corrupt',
    });
    expect(app.archive().tables.content_pages).toEqual(
      archive.tables.content_pages
    );
  });

  it('отказывает неполным и перепутанным фрагментам медиатеки', async () => {
    const blob = new Uint8Array(1024 * 1024 + 1);
    const { path } = app.media.files.save({
      path: 'media/check.mp4',
      data: blob,
    });
    const archive = app.archive();
    const chunks = archive.tables.media_chunks!.filter((_) => _.path === path);
    expect(chunks).toHaveLength(2);
    const other = archive.tables.media_chunks!.filter((_) => _.path !== path);
    for (const data of [
      [chunks[0]],
      [chunks[0], { ...chunks[1], n: 2 }],
      [chunks[0], { ...chunks[1], data: { $base64: 'AQ==' } }],
      [...chunks, { ...chunks[1], path: 'missing.mp4' }],
    ]) {
      const bytes = new TextEncoder().encode(
        JSON.stringify({
          ...archive,
          tables: { ...archive.tables, media_chunks: [...other, ...data] },
        })
      );
      await expect(app.restore(bytes)).rejects.toMatchObject({
        code: 'backup.corrupt',
      });
    }
    expect(app.media.files.read(path)?.data()).toEqual(blob);
  });

  it('копия и восстановление — только администратору', async () => {
    await app.identity.users.create({
      email: 'editor@example.com',
      password: _PASSWORD,
      role: 'editor',
    });
    const cookie = cookieOf(
      await call(
        'POST',
        '/session',
        { email: 'editor@example.com', password: _PASSWORD },
        ''
      )
    );
    expect((await call('GET', '/backup', undefined, cookie)).status).toBe(403);
    expect(
      (await call('POST', '/backup', new Uint8Array([1]), cookie)).status
    ).toBe(403);
  });
});

describe('копия сайта в файле', () => {
  let dir: string;

  beforeEach(async () => {
    app.close();
    dir = mkdtempSync(join(tmpdir(), 'cms-backup-'));
    app = createApp({ databasePath: join(dir, 'site.db'), scaffold: DEMO });
    await setup();
  });

  afterEach(() => removeTemp(dir));

  it('новая база и её журнал доступны только владельцу', () => {
    for (const suffix of ['', '-wal', '-shm'])
      expectMode(join(dir, 'site.db' + suffix), 0o600);
  });

  it('при повреждённых настройках в базе остаётся выключенным сбор данных', () => {
    const databasePath = join(dir, 'site.db');
    app.stats.settings.save({ enabled: true, replay: true });
    app.analytics.settings.save({ enabled: true });
    app.close();
    const db = new Database(databasePath);
    db.run('UPDATE stats_settings SET value = ?', [
      '{"enabled":true,"replay":"false"}',
    ]);
    db.run('UPDATE analytics_settings SET value = ?', ['{"enabled":"false"}']);
    db.close();
    app = createApp({ databasePath });
    expect(app.stats.settings.get()).toMatchObject({
      enabled: false,
      replay: false,
    });
    expect(app.analytics.settings.get().enabled).toBe(false);
  });

  it('проверяет полноту схемы и связи в .db до замены записей', async () => {
    const before = app.archive();
    for (const sql of [
      'DROP TABLE content_field_values',
      'ALTER TABLE content_pages DROP COLUMN intro_text',
      'UPDATE content_pages SET parent_id = 999999 WHERE parent_id IS NULL',
    ]) {
      const path = join(dir, 'copy.db');
      app.backup(path);
      const db = new Database(path);
      db.run('PRAGMA foreign_keys=OFF');
      db.run(sql);
      expect(db.query('PRAGMA quick_check').get()).toEqual({
        quick_check: 'ok',
      });
      db.close();
      await expect(app.restoreFile(path)).rejects.toMatchObject({
        code: 'backup.corrupt',
      });
      expect(app.archive().tables.content_pages).toEqual(
        before.tables.content_pages
      );
      expect(
        readdirSync(dir).filter((_) => _.includes('before-restore'))
      ).toEqual([]);
      expect((await call('GET', '/pages')).status).toBe(200);
    }
  });

  it('нет висячих ссылок на учётную запись, которой ещё не было в копии', async () => {
    const copy = new Uint8Array(await download('db'));
    const user = await app.identity.users.create({
      email: 'later@example.com',
      password: _PASSWORD,
      role: 'editor',
    });
    app.identity.apiTokens.issue(user.id, 'Правки');
    await app.restore(copy);
    expect(app.identity.apiTokens.list(user.id)).toEqual([]);
    const db = new Database(join(dir, 'site.db'), { readonly: true });
    try {
      expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('в .db-копии нет сеансов и ключа ИИ: они не уходят с сервера', async () => {
    app.assistant.connection.save({
      url: 'https://ai.example',
      model: 'm',
      key: 'sk-AUDIT-SECRET',
    });
    const bytes = new Uint8Array(await download('db'));
    expect(new TextDecoder().decode(bytes)).not.toContain('sk-AUDIT-SECRET');
    const file = join(dir, 'check.db');
    await Bun.write(file, bytes);
    const db = new Database(file, { readonly: true });
    const count = (table: string) =>
      db.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${table}`).get()!
        .n;
    expect(count('identity_sessions')).toBe(0);
    expect(count('assistant_connection')).toBe(0);
    expect(count('identity_users')).toBe(1);
    db.close();
  });

  it('копий «до восстановления» рядом с базой — не больше трёх', async () => {
    const copy = new Uint8Array(await download('db'));
    for (const _ of [1, 2, 3, 4, 5]) {
      expect((await call('POST', '/backup', copy)).status).toBe(200);
    }
    const saved = readdirSync(dir).filter((_) =>
      _.startsWith('site.before-restore-')
    );
    expect(saved).toHaveLength(3);
    expectMode(join(dir, saved[0]!), 0o600);
  });

  it('перед восстановлением состояние сохраняется рядом с базой', async () => {
    const copy = new Uint8Array(await download('db'));
    const restored = await json(await call('POST', '/backup', copy));
    expect(restored.savedTo).toStartWith(join(dir, 'site.before-restore-'));
    expect(
      readdirSync(dir).some((_) => _.startsWith('site.before-restore-'))
    ).toBe(true);
  });
});

describe('бэкап командой', () => {
  it('бэкап — один файл со всем сайтом, который открывается как база', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cms-'));
    const site = createApp({
      databasePath: join(dir, 'site.db'),
      scaffold: DEMO,
    });
    site.media.files.save({
      path: 'docs/a.txt',
      data: new TextEncoder().encode('a'),
    });
    site.assistant.connection.save({
      url: 'https://ai.example',
      model: 'm',
      key: 'sk-CLI-SECRET',
    });
    site.backup(join(dir, 'copy.db'));
    site.close();
    expectMode(join(dir, 'copy.db'), 0o600);
    expect(await Bun.file(join(dir, 'copy.db')).text()).not.toContain(
      'sk-CLI-SECRET'
    );
    const copy = createApp({ databasePath: join(dir, 'copy.db') });
    expect(copy.content.published.byPath('/kontakty')?.title).toBe('Контакты');
    expect(copy.media.files.list().map((_) => String(_.path))).toEqual([
      'docs/a.txt',
    ]);
    expect(
      await (await copy.fetch(new Request('http://localhost/kontakty'))).text()
    ).toContain('<h1>Контакты</h1>');
    copy.close();
    removeTemp(dir);
  });
});
