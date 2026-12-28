import type { Rendered, RenderedStyle } from '../domain/document.ts';

export type { Rendered, RenderedStyle };

/** Скомпилированный элемент; что внутри, знает только рендерер. */
export type View = unknown;

/** Вид и ключи всех элементов его графа импортов: `template/Base`, `component/Menu`. */
export type LoadedView = {
  readonly view: View;
  readonly elements: readonly string[];
};

export type TemplateViews = {
  readonly template: (name: string) => Promise<LoadedView>;
  readonly component: (name: string) => Promise<LoadedView>;
  /** URL клиентского модуля острова. */
  readonly island: (name: string) => Promise<string>;
  /** URL модуля с `hydrate` рантайма Svelte. */
  readonly hydrator: () => Promise<string>;
  /**
   * Теги `<head>` для стилей, которые нарисовал рендер: ссылки на файлы стилей сайта и `<style>` для того,
   * что в файл не попало. Стилей нет — пусто.
   */
  readonly styles: (styles: readonly RenderedStyle[]) => readonly string[];
};

export type ViewRenderer = {
  /** Синхронный SSR; `context` компоненты читают через getContext. */
  readonly render: (
    view: View,
    props: Readonly<Record<string, unknown>>,
    context: ReadonlyMap<string, unknown>,
    /** Оставить маркеры гидрации: HTML острова. */
    hydratable?: boolean
  ) => Rendered;
};

/** Место второй фазы: некэшируемый регион, остров или модуль (форма); рендерится на каждом запросе. */
export type Region = {
  readonly kind: 'uncached' | 'island' | 'module';
  readonly name: string;
  readonly props: Readonly<Record<string, unknown>>;
};

/** Первая фаза рендера: HTML с маркерами регионов. */
export type Snapshot = Rendered & {
  readonly regions: readonly Region[];
  /** Язык страницы для `<html lang>`; пусто — язык сайта. */
  readonly language?: string;
  /** Не `text/html` — страница-файл: вторая фаза не оборачивает её в документ. */
  readonly contentType: string;
};

export type SharedDocument = { readonly html: string };

export type CachedPage = {
  /** Страница без регионов хранится готовым документом, с регионами — снимком для второй фазы. */
  readonly content: SharedDocument | { readonly snapshot: Snapshot };
  readonly contentType: string;
  /** Чья это страница: полоса правки на сайте открывает её в менеджере. */
  readonly pageId: number;
  /** Язык страницы: статистика считает просмотры по языкам. */
  readonly language: string;
  readonly tags: ReadonlySet<string>;
};

/** Готовые страницы по каноническому пути. */
export type PageCache = {
  readonly get: (path: string) => CachedPage | undefined;
  readonly set: (path: string, page: CachedPage) => void;
  /** Удаляет записи, у которых есть хоть один из тегов. */
  readonly invalidate: (tags: readonly string[]) => void;
  readonly clear: () => void;
  /** Сколько страниц лежит и сколько памяти они занимают из бюджета, в байтах. */
  readonly size: () => {
    readonly pages: number;
    readonly bytes: number;
    readonly budget: number;
  };
};

/** Кэш страниц для владельца сайта: заполненность и ответы с запуска сервера или с ручного сброса. */
export type PageCacheStats = ReturnType<PageCache['size']> & {
  readonly hits: number;
  readonly misses: number;
  /** Страницы, которые не кэшируются: снята галочка или шаблон читает запрос. */
  readonly bypass: number;
  readonly since: string;
  /** Счёт идёт с ручного сброса, а не с запуска. */
  readonly manual: boolean;
};

type RuleTarget = {
  readonly id: number;
  /** Адрес, полный URL или страница `[~id~]`. */
  readonly to: string;
  readonly status: 301 | 302;
  /** Параметры query, которые узнало правило: в адрес цели они не переходят. */
  readonly consumed?: readonly string[];
};

/** Правила переадресации владельца сайта: адрес без страницы → цель и код ответа. */
export type RedirectRules = {
  readonly match: (path: string) => RuleTarget | null;
  /** Правило с query (`/?p=12`): адрес и query посетителя. */
  readonly matchQuery?: (
    path: string,
    query: Readonly<Record<string, string>>
  ) => RuleTarget | null;
  /** Правило сработало: счётчик и время. */
  readonly hit: (id: number) => void;
};

/** Хуки расширений: последнее слово о HTML, свой ответ плагина и редирект вместо 404. */
export type Hooks = {
  /** Известно, что никто не изменяет готовый HTML. */
  readonly skipsRender?: () => boolean;
  readonly render: (
    html: string,
    context: { readonly path: string; readonly status: number }
  ) => Promise<string>;
  readonly notFound: (path: string) => Promise<string | null>;
  /** Запрос, на который сайт не ответил: ответ плагина или null (ADR 0067). */
  readonly handle?: (request: Request) => Promise<Response | null>;
};

/**
 * Полоса правки на сайте: HTML перед `</body>` для того, кто вошёл в менеджер; null — обычный посетитель.
 * Страница с полосой отдаётся только ему и в общий кэш не попадает.
 */
export type EditBar = (
  request: Request,
  page: { readonly id: number; readonly status: number }
) => string | null;

/**
 * Просмотр страницы посетителем — для статистики: GET с HTML-страницей 200 (и 304 на неё же), кроме тех,
 * кто вошёл в менеджер. Что считать просмотром дальше (боты, предзагрузка), решает получатель.
 */
export type PageViews = (
  request: Request,
  client: string,
  page: { readonly path: string; readonly language: string },
  url: URL
) => void;

/** Запрос посетителя глазами компонентов. */
export type RequestInfo = {
  readonly path: string;
  /** Без query не проверяем правила с параметрами и не разбираем URLSearchParams. */
  readonly hasQuery?: boolean;
  /** `https://example.com` — для абсолютных адресов, если в настройках не задан адрес сайта. */
  readonly origin: string;
  /** Параметры адреса; у повторённого (`?stone=a&stone=b`) — последнее значение, все — в `queryAll`. */
  readonly query: Readonly<Record<string, string>>;
  /** Все значения параметра по порядку: `?stone=a&stone=b` → `['a', 'b']`; нет параметра — `[]`. */
  readonly queryAll: (name: string) => string[];
  readonly header: (name: string) => string | null;
  readonly cookie: (name: string) => string | null;
};

/** Найденная страница: заголовок и отрывок HTML, где найденные слова — в <mark>. */
export type SearchHit = {
  readonly id: number;
  readonly title: string;
  readonly snippet: string;
};

/** Поиск по сайту для `$core.search`; сам индекс — в контексте search. */
export type SiteSearch = (
  query: string,
  options: {
    readonly language: string;
    readonly parent: number | null;
    readonly limit: number;
    readonly offset: number;
  }
) => {
  readonly query: string;
  readonly hits: readonly SearchHit[];
  readonly total: number;
  /** Выдача — по исправленному запросу: его текст; null — по тому, что ввели. */
  readonly corrected?: string | null;
};

/** Переводы и свои настройки сайта — для `{i18n.key}`, `[@key]`, `t()` и `setting()`. */
export type Dictionary = {
  /** Текст ключа на языке (или на языке сайта); null — ключа нет. */
  readonly text: (key: string, language: string) => string | null;
  readonly value: (key: string) => string | null;
  /** Ключи переводов и своих настроек: `site.i18n` и `site.custom` перечисляются. */
  readonly translationKeys: () => readonly string[];
  readonly settingKeys: () => readonly string[];
};

/** Страница, на которой стоит модуль: для скрытых полей формы и адреса возврата. */
export type ModulePage = {
  readonly id: number;
  readonly title: string;
  readonly path: string;
};

/** Модуль сайта по тегу `[#Form:callback]` или `$core/Form`: рисуется на каждом запросе. */
export type ModuleRenderer = (
  name: string,
  request: RequestInfo,
  page: ModulePage | null
) => Rendered;

export type Modules = Readonly<Record<string, ModuleRenderer>>;
