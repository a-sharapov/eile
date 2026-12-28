import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.ts';
import { parseInvocation } from '../src/cli/args.ts';
import {
  type Context,
  explain,
  helpFor,
  RUN,
  unknownCommand,
} from '../src/cli/commands.ts';
import { commandHelp, COMMANDS, overview, suggest } from '../src/cli/help.ts';
import { cliLanguage } from '../src/cli/language.ts';
import { motd, pages } from '../src/cli/motd.ts';
import { colorsWanted, definePaint, visibleLength } from '../src/cli/paint.ts';
import { typeKey } from '../src/cli/prompt.ts';
import { VERSION } from '../src/cli/version.ts';
import { PRODUCT } from '../src/product.ts';
import { WELCOME_EN } from '../src/scaffolds/index.ts';
import { DEMO } from './fixtures/demo.ts';
import { expectMode } from './fixtures/platform.ts';

const plain = definePaint(false);
const color = definePaint(true);
const ESC = String.fromCharCode(27);

const dir = mkdtempSync(join(tmpdir(), 'cms-cli-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const longLines = (text: string): string[] =>
  text.split('\n').filter((_) => visibleLength(_) > 80 && !_.includes('://'));

describe('разбор вызова', () => {
  it('без команды — сервер с портом и базой по умолчанию', () => {
    expect(parseInvocation([], {})).toEqual({
      command: null,
      args: [],
      options: {
        port: '8080',
        db: 'site.db',
        name: undefined,
        role: undefined,
        help: false,
        version: false,
        passwordStdin: false,
        trustProxy: false,
      },
    });
  });

  it('за прокси — флаг или CMS_TRUST_PROXY=1', () => {
    const options = (argv: string[], env: Record<string, string>) =>
      ((_) => ('options' in _ ? _.options.trustProxy : null))(
        parseInvocation(argv, env)
      );
    expect(options(['--trust-proxy'], {})).toBe(true);
    expect(options([], { CMS_TRUST_PROXY: '1' })).toBe(true);
    expect(options([], {})).toBe(false);
  });

  it('порт и база — из окружения, флаги сильнее окружения', () => {
    const env = { PORT: '3000', CMS_DB: 'env.db' };
    const fromEnv = parseInvocation(['serve'], env);
    const fromFlags = parseInvocation(
      ['serve', '--port', '9000', '--db', 'x.db'],
      env
    );
    expect('options' in fromEnv && fromEnv.options).toMatchObject({
      port: '3000',
      db: 'env.db',
    });
    expect('options' in fromFlags && fromFlags.options).toMatchObject({
      port: '9000',
      db: 'x.db',
    });
  });

  it('кэш медиатеки — флаг или CMS_MEDIA_CACHE; без них — по умолчанию у базы', () => {
    const cache = (argv: string[], env: Record<string, string>) =>
      ((_) => ('options' in _ ? _.options.mediaCache : null))(
        parseInvocation(argv, env)
      );
    expect(cache(['--media-cache', '/var/cache/cms'], {})).toBe(
      '/var/cache/cms'
    );
    expect(cache([], { CMS_MEDIA_CACHE: '/srv/media' })).toBe('/srv/media');
    expect(cache(['--media-cache', 'flag'], { CMS_MEDIA_CACHE: 'env' })).toBe(
      'flag'
    );
    expect(cache([], { CMS_MEDIA_CACHE: '' })).toBeUndefined();
  });

  it('аргументы команды и короткие флаги', () => {
    expect(
      parseInvocation(
        ['users', 'password', 'a@b.cd', '-h', '--password-stdin'],
        {}
      )
    ).toMatchObject({
      command: 'users',
      args: ['password', 'a@b.cd'],
      options: { help: true, passwordStdin: true },
    });
  });

  it('неизвестный параметр — ошибка по-русски', () => {
    expect(parseInvocation(['--prot', '80'], { LANG: 'ru_RU.UTF-8' })).toEqual({
      error: 'Нет параметра --prot. Список — cms help',
    });
  });
});

describe('язык', () => {
  it('из локали системы: русская — по-русски, другая или никакой — по-английски', () => {
    expect(cliLanguage({ LANG: 'ru_RU.UTF-8' })).toBe('ru');
    expect(cliLanguage({ LANG: 'en_US.UTF-8' })).toBe('en');
    expect(cliLanguage({ LANG: 'C.UTF-8' })).toBe('en');
    expect(cliLanguage({}, '')).toBe('en');
    // Windows: LANG нет — язык из региональных настроек системы; LANG, если задан, важнее.
    expect(cliLanguage({}, 'ru-RU')).toBe('ru');
    expect(cliLanguage({}, 'de-DE')).toBe('en');
    expect(cliLanguage({ LANG: 'en_US.UTF-8' }, 'ru-RU')).toBe('en');
    expect(cliLanguage({ LANG: 'ru_RU.UTF-8', LC_ALL: 'de_DE.UTF-8' })).toBe(
      'en'
    );
    expect(cliLanguage({ LANG: 'en_US.UTF-8', LC_MESSAGES: 'ru_RU' })).toBe(
      'ru'
    );
  });

  it('ошибка разбора — на языке системы', () => {
    expect(parseInvocation(['--prot'], { LANG: 'ru_RU.UTF-8' })).toEqual({
      error: 'Нет параметра --prot. Список — cms help',
    });
    expect(parseInvocation(['--prot'], { LANG: 'en_US.UTF-8' })).toEqual({
      error: 'No option --prot. List them: cms help',
    });
  });
});

describe('цвет', () => {
  it('NO_COLOR выключает, FORCE_COLOR включает, иначе — по TTY', () => {
    expect(colorsWanted({ NO_COLOR: '1' }, true)).toBe(false);
    expect(colorsWanted({ FORCE_COLOR: '1' }, false)).toBe(true);
    expect(colorsWanted({ FORCE_COLOR: '0' }, true)).toBe(false);
    expect(colorsWanted({}, true)).toBe(true);
    expect(colorsWanted({}, false)).toBe(false);
  });

  it('без цвета — ни одной управляющей последовательности', () => {
    expect(overview(plain, 'ru')).not.toContain(ESC);
    expect(overview(color, 'ru')).toContain(ESC);
  });
});

describe('справка', () => {
  it('общая справка называет все команды и показывает примеры', () => {
    const text = overview(plain, 'ru');
    COMMANDS.ru.forEach((_) => void expect(text).toContain(`  ${_.name}`));
    expect(text).toContain('$ cms import-evo evo.sql --db site.db');
    expect(text).toContain('NO_COLOR');
  });

  it('у каждой команды — использование, описание и примеры', () => {
    COMMANDS.ru.forEach((help) => {
      const text = commandHelp(plain, help, 'ru');
      expect(text).toContain('Использование');
      expect(text).toContain(help.usage[0]!);
      expect(text).toContain('$ ');
    });
  });

  it('строки справки — не шире 80 колонок, с цветом и без', () => {
    (['ru', 'en'] as const).forEach((language) => {
      expect(longLines(overview(plain, language))).toEqual([]);
      expect(longLines(overview(color, language))).toEqual([]);
      COMMANDS[language].forEach(
        (_) =>
          void expect(longLines(commandHelp(color, _, language))).toEqual([])
      );
    });
  });

  it('опечатка в команде — подсказка с ближайшей', () => {
    expect(suggest('serv')).toBe('serve');
    expect(suggest('bakup')).toBe('backup');
    expect(suggest('user')).toBe('users');
    expect(suggest('zzzzzz')).toBeNull();
    expect(unknownCommand('bakup', 'ru').message).toContain(
      'Возможно, вы имели в виду: cms backup'
    );
    expect(unknownCommand('bakup', 'en').message).toContain(
      'Did you mean: cms backup'
    );
  });

  it('справка по неизвестной команде — ошибка, по известной — текст', async () => {
    expect(await helpFor(plain, 'users', 'ru')).toContain('users password');
    await expect(helpFor(plain, 'nope', 'ru')).rejects.toThrow(
      'Нет команды «nope».'
    );
    await expect(helpFor(plain, 'nope', 'en')).rejects.toThrow(
      'No command “nope”.'
    );
  });

  it('по-английски — те же команды и ни одной русской буквы', () => {
    expect(COMMANDS.en.map((_) => _.name)).toEqual(
      COMMANDS.ru.map((_) => _.name)
    );
    const text = [
      overview(plain, 'en'),
      ...COMMANDS.en.map((_) => commandHelp(plain, _, 'en')),
    ].join('\n');
    expect(text).toContain('Usage');
    expect(text).toContain('$ cms import-evo evo.sql --db site.db');
    expect(text).not.toMatch(/[А-Яа-яЁё]/);
  });

  it('версия — как в package.json', async () => {
    const pkg = await Bun.file(
      new URL('../package.json', import.meta.url)
    ).json();
    expect(VERSION).toBe(pkg.version);
  });
});

describe('MOTD', () => {
  const summary = {
    version: '0.0.1',
    url: 'http://localhost:8080/',
    db: 'site.db',
    fresh: true,
    pages: 12,
    published: 9,
    trashed: 1,
    setupUrl: 'http://localhost:8080/manager/setup?token=abc',
  };

  it('адреса, база, сводка и ссылка настройки', () => {
    const text = motd(plain, summary, 'ru');
    expect(text).toContain(`${PRODUCT} 0.0.1`);
    expect(text).toContain('http://localhost:8080/manager');
    expect(text).toContain('12 страниц · ● опубликовано 9 · в корзине 1');
    expect(text).toContain(summary.setupUrl);
    expect(text).toContain('страница приветствия');
  });

  it('без пользователей-новичков и корзины — без лишних строк', () => {
    const text = motd(
      plain,
      {
        ...summary,
        fresh: false,
        trashed: 0,
        setupUrl: null,
      },
      'ru'
    );
    expect(text).not.toContain('корзине');
    expect(text).not.toContain('setup');
    expect(text).not.toContain('демо-сайт');
  });

  it('не шире 80 колонок, кроме строк с адресом', () => {
    expect(longLines(motd(color, summary, 'ru'))).toEqual([]);
    expect(longLines(motd(color, summary, 'en'))).toEqual([]);
  });

  it('по-английски — те же строки', () => {
    const text = motd(plain, summary, 'en');
    expect(text).toContain('Manager    http://localhost:8080/manager');
    expect(text).toContain('12 pages · ● published 9 · in trash 1');
    expect(text).toContain('a welcome page and a blank template');
    expect(text).toContain('Create the administrator at:');
    expect(text).not.toMatch(/[А-Яа-яЁё]/);
    expect([1, 2].map((_) => pages(_, 'en'))).toEqual(['1 page', '2 pages']);
  });

  it('русские формы числа', () => {
    expect([1, 2, 5, 11, 21, 22, 112].map((_) => pages(_, 'ru'))).toEqual([
      '1 страница',
      '2 страницы',
      '5 страниц',
      '11 страниц',
      '21 страница',
      '22 страницы',
      '112 страниц',
    ]);
  });
});

describe('скрытый ввод', () => {
  const typed = (keys: string) =>
    [...keys].reduce(typeKey, { value: '', done: null });

  it('набор, Backspace и Enter', () => {
    expect(typed('secretx\u007f!\r')).toEqual({
      value: 'secret!',
      done: 'enter',
    });
  });

  it('Ctrl+C отменяет, после Enter ввод не меняется', () => {
    expect(typed('ab\u0003cd').done).toBe('cancel');
    expect(typed('ab\rcd').value).toBe('ab');
  });
});

describe('команды на базе', () => {
  const output: string[] = [];
  const context = (
    args: readonly string[],
    db: string,
    language: 'ru' | 'en' = 'ru'
  ): Context => ({
    args,
    options: {
      port: '0',
      db,
      help: false,
      version: false,
      passwordStdin: false,
      trustProxy: false,
    },
    paint: plain,
    language,
    tty: false,
    out: (_) => void output.push(_),
  });
  const db = join(dir, 'site.db');

  it('info и backup не создают базу по опечатке в пути', async () => {
    await expect(
      RUN.info!(context([], join(dir, 'missing.db')))
    ).rejects.toThrow('Нет базы');
  });

  it('info — сводка по сайту', async () => {
    createApp({ databasePath: db, scaffold: DEMO }).close();
    await RUN.info!(context([], db));
    const text = output.join('\n');
    expect(text).toContain('Страницы');
    expect(text).toContain('миграций');
    expect(text).toContain('Пользователи');
  });

  it('backup пишет копию и не перезаписывает существующий файл', async () => {
    for (const name of ['copy.db', 'copy.json']) {
      const target = join(dir, name);
      await RUN.backup!(context([target], db));
      expect(await Bun.file(target).exists()).toBe(true);
      expectMode(target, 0o600);
      await expect(RUN.backup!(context([target], db))).rejects.toThrow(
        'уже есть'
      );
    }
  });

  it('пароль без терминала и без --password-stdin — понятная ошибка', async () => {
    await expect(
      RUN.users!(context(['add', 'anna@example.com'], db))
    ).rejects.toThrow('--password-stdin');
  });

  it('users remove: удаляет и закрывает сеансы; последнего администратора — нет', async () => {
    const file = join(dir, 'users-remove.db');
    const app = createApp({ databasePath: file, scaffold: DEMO });
    await app.identity.users.create({
      email: 'owner@example.com',
      password: 'correct horse battery',
      role: 'admin',
    });
    await app.identity.users.create({
      email: 'agent@example.com',
      password: 'correct horse battery',
      role: 'admin',
    });
    app.close();
    output.length = 0;
    await RUN.users!(context(['remove', 'Agent@Example.com'], file));
    expect(output.join('\n')).toContain('agent@example.com удалён');
    expect(
      await RUN.users!(context(['remove', 'owner@example.com'], file)).then(
        () => null,
        (_) => explain(_, 'ru')
      )
    ).toContain('последний администратор');
    await expect(
      RUN.users!(context(['remove', 'nobody@example.com'], file))
    ).rejects.toThrow('Нет пользователя');
    const after = createApp({ databasePath: file });
    expect(after.identity.users.list().map((_) => _.email)).toEqual([
      'owner@example.com',
    ]);
    after.close();
  });

  it('elements push --prune --dry-run показывает, что удалится, и ничего не трогает', async () => {
    const file = join(dir, 'elements-dry.db');
    const app = createApp({ databasePath: file, scaffold: DEMO });
    app.design.components.save('Spare', '<p>spare</p>');
    const extra = { name: 'Spare' };
    app.close();
    const folder = join(dir, 'elements-dry');
    output.length = 0;
    await RUN.elements!(context(['pull', folder], file));
    rmSync(join(folder, 'components', `${extra.name}.svelte`));
    output.length = 0;
    const dry = context(['push', folder], file);
    await RUN.elements!({
      ...dry,
      options: { ...dry.options, prune: true, dryRun: true },
    }).then(undefined, () => undefined);
    expect(output.join('\n')).toContain(`- components/${extra.name}.svelte`);
    const after = createApp({ databasePath: file });
    expect(after.design.elements.get('component', extra.name)).not.toBeNull();
    after.close();
  });

  it('ошибки контекстов — по-русски', async () => {
    const app = createApp();
    await expect(
      app.identity.users
        .create({ email: 'a@b.cd', password: 'short' })
        .then(undefined, (_) => explain(_, 'ru'))
    ).resolves.toBe('Пароль — не короче 10 символов.');
    app.close();
  });

  it('по-английски — сводка и ошибки тоже', async () => {
    output.length = 0;
    await RUN.info!(context([], db, 'en'));
    const text = output.join('\n');
    expect(text).toContain('Pages');
    expect(text).toContain('migrations');
    expect(text).not.toMatch(/[А-Яа-яЁё]/);
    await expect(
      RUN.info!(context([], join(dir, 'missing.db'), 'en'))
    ).rejects.toThrow('No database');
  });

  it('каркас ложится и на английское приветствие', async () => {
    const english = join(dir, 'english.db');
    const app = createApp({ databasePath: english, scaffold: WELCOME_EN });
    expect(app.content.drafts.tree().map((_) => _.title)).toEqual(['Welcome']);
    expect(app.site.settings.get().language).toBe('en');
    app.close();
    output.length = 0;
    await RUN.new!(context(['blog'], english, 'en'));
    expect(output.join('\n')).toContain('Blog “');
  });

  it('пользователь, созданный мимо настройки, закрывает ссылку настройки', async () => {
    const app = createApp();
    expect(app.identity.setup.token()).not.toBeNull();
    await app.identity.users.create({
      email: 'a@b.cd',
      password: 'correct horse battery',
    });
    expect(app.identity.setup.token()).toBeNull();
    app.close();
  });
});
