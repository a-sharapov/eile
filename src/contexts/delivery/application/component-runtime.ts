import { attempt } from '../../../shared/kernel/errors.ts';
import type {
  ChildrenOptions,
  ListSort,
  PageView,
  PublishedContent,
} from '../../content/index.ts';
import { type ImageSet, stemOf } from '../../media/index.ts';
import type { SiteSettings } from '../../site/index.ts';
import { isHtml } from '../domain/content-type.ts';
import { type PagerItem, pagerWindow, pagingPath } from '../domain/paging.ts';
import { type SiteKeys, withSiteKeys } from '../domain/site-keys.ts';
import { oneByLanguage, translationsTag } from '../domain/translations.ts';
import { defineLinks } from './links.ts';
import type { Dictionary, RequestInfo, SiteSearch } from './ports.ts';
import { type RenderScope, REQUEST_TAG } from './render-scope.ts';

export type ListingOptions = {
  /** Страниц в порции, 1–100; по умолчанию 10. */
  readonly perPage?: number;
  readonly sort?: ListSort;
  /** Уровней вниз: 1 — только дети. */
  readonly depth?: number;
  /** И скрытые из меню; по умолчанию да — посты блога обычно скрыты. */
  readonly includeHidden?: boolean;
  /** Номер порции из адреса (`/blog/page-2`); false — всегда первая. */
  readonly paged?: boolean;
  /**
   * Свой отбор: остаются страницы, для которых функция вернула true. Кандидаты — те же страницы, что взял
   * бы обычный список (ветка, `depth`, `includeHidden`), с полями; `total` и пейджер — по отобранным.
   */
  readonly filter?: (page: PageView) => boolean;
  /** Свой порядок вместо `sort`, как у `Array.sort`: `(a, b) => a.fields.price - b.fields.price`. */
  readonly order?: (a: PageView, b: PageView) => number;
  /**
   * Номер порции явно — например, из `request().query.page` в `Uncached`: важнее хвоста адреса, 404 за
   * пределами нет — номер больше последнего становится последним. Адреса порций — тот же путь с `?page=N`.
   */
  readonly page?: number;
};

/** Перевод страницы для переключателя языка. */
export type Translation = {
  readonly language: string;
  readonly url: string;
  /** Подпись в меню, иначе заголовок — на языке перевода. */
  readonly title: string;
  /** Это та страница, для которой спросили. */
  readonly current: boolean;
};

/** Порция списка: страницы, номер, всего страниц и адреса для пейджера. */
export type Listing = {
  readonly items: PageView[];
  readonly number: number;
  readonly pages: number;
  readonly total: number;
  /**
   * Адрес порции; первая — адрес самой страницы. null — вне рендера страницы (в `Uncached` хвоста адреса
   * нет). С явным `page` — путь запроса с `?page=N`.
   */
  readonly url: (number: number) => string | null;
  /** Первая, последняя и `around` номеров вокруг текущей, разрывы — `{ kind: 'gap' }`. */
  readonly pager: (around?: number) => PagerItem[];
};

export type SearchOptions = {
  /** Найденных на странице выдачи, 1–50; по умолчанию 10. */
  readonly limit?: number;
  /** Искать только в разделе: id страницы; по умолчанию — по всему сайту. */
  readonly parent?: number | null;
  /** Номер страницы выдачи, с 1. */
  readonly page?: number;
};

/** Найденная страница: адрес, заголовок и отрывок HTML с найденными словами в <mark>. */
export type SearchItem = {
  readonly id: number;
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
};

/** Выдача поиска порциями — как у списка: номер, всего страниц и адреса пейджера. */
export type SearchResults = {
  /** Запрос после обрезки: его и показывать в поле. */
  readonly query: string;
  /** Ничего не нашлось, и выдача — по запросу с исправленными опечатками: его текст; иначе null. */
  readonly corrected: string | null;
  readonly items: SearchItem[];
  readonly total: number;
  readonly number: number;
  readonly pages: number;
  /** Адрес страницы выдачи: путь текущего запроса с `?q=` и `&page=`; null — вне запроса. */
  readonly url: (number: number) => string | null;
  readonly pager: (around?: number) => PagerItem[];
};

/** Тег выдачи поиска: страница с ней сбрасывается из кэша при любой правке страниц. */
export var SEARCH_TAG = 'search';

/** Модуль `$core` для шаблонов и компонентов: каждый экспорт — публичный API разработчиков сайтов. */
export type ComponentRuntime = {
  /** Адрес страницы или цель ссылки; null, если вести некуда — Svelte тогда не выводит `href={link(5)}`. */
  readonly link: (id: number) => string | null;
  readonly page: (id: number) => PageView | null;
  /** По порядку в меню; `null` — верхний уровень дерева. */
  readonly children: (
    parentId: number | null,
    options?: ChildrenOptions
  ) => PageView[];
  /** Страница, которую рендерим; в `Uncached` и острове — null. */
  readonly current: () => PageView | null;
  /** Предки от корня до родителя: для хлебных крошек и активной ветки меню. */
  readonly ancestors: (id: number) => PageView[];
  /**
   * Переводы страницы (по умолчанию — текущей) для переключателя языка: исходная первой, по одному на
   * язык, включая саму страницу. Без переводов — пусто.
   */
  readonly translations: (id?: number) => Translation[];
  /** Дети или потомки страницы порциями; первый постраничный список берёт номер из адреса. */
  readonly listing: (
    parentId: number | null,
    options?: ListingOptions
  ) => Listing;
  readonly site: () => SiteSettings & SiteKeys;
  /** Текущий запрос. Шаблон, который его читает, не кэшируется; в `Uncached` — можно. */
  readonly request: () => RequestInfo | null;
  /** URL файла медиатеки с версией — кэшируется браузером навсегда; null — файла нет. */
  readonly media: (path: string) => string | null;
  /** `src`, `srcset` из вариантов `photo@960.webp` и размеры для `<img>`. */
  readonly image: (path: string) => ImageSet | null;
  /** Адрес скрипта сайта с хэшем — кэшируется браузером навсегда; null — скрипта нет. */
  readonly script: (name: string) => string | null;
  /** Перевод ключа на язык страницы; ключа нет — `{i18n.key}`, чтобы пропуск было видно. */
  readonly t: (key: string) => string;
  /** Своя настройка сайта; нет такой — `[@key]`. */
  readonly setting: (key: string) => string;
  /** Поиск по опубликованным страницам на языке текущей; выдача — порциями. */
  readonly search: (query: string, options?: SearchOptions) => SearchResults;
};

export type MediaCatalog = {
  readonly url: (path: string) => string | null;
  readonly image: (path: string) => ImageSet | null;
  /** Путь медиатеки файла, найденного по исходному пути связанной папки; null — не нашёлся. */
  readonly resolve?: (path: string) => string | null;
};

/** Скрипты сайта по имени: адрес текущей версии. */
export type ScriptCatalog = {
  readonly url: (name: string) => string | null;
  /** Скрипты, правка которых меняет адрес: сам и все, до кого доходят его ссылки `./имя.js`. */
  readonly closure: (name: string) => readonly string[];
};

export var defineComponentRuntime = (
  content: PublishedContent,
  settings: () => SiteSettings,
  scope: RenderScope,
  media: MediaCatalog,
  dictionary: Dictionary,
  // Без поиска (тесты рантайма) выдача всегда пуста.
  siteSearch: SiteSearch = (query) => ({
    query: query.trim(),
    hits: [],
    total: 0,
  }),
  scripts: ScriptCatalog = { url: () => null, closure: (name) => [name] }
): ComponentRuntime => {
  // Неверный путь в шаблоне — пустое место, а не ошибка всей страницы. Файл, найденный по исходному пути
  // связанной папки, вешает тег своего пути медиатеки: его события сбрасывают страницу.
  const lookup =
    <T>(find: (path: string) => T | null) =>
    (path: string): T | null => (
      scope.record(`media:${stemOf(path)}`),
      void ((found) => found && scope.record(`media:${stemOf(found)}`))(
        attempt(
          () => media.resolve?.(path) ?? null,
          () => null
        )
      ),
      attempt(
        () => find(path),
        () => null
      )
    );
  const links = defineLinks(content, settings);
  const page = (id: number): PageView | null => (
    scope.record(`page:${id}`),
    content.page(id)
  );
  // Перенос предка меняет цепочку — как у ссылки `[~id~]`, зависимость и от ветки.
  const ancestors = (id: number): PageView[] => {
    const lineage = content.lineage(id);
    scope.record(`page:${id}`);
    lineage.forEach((_) => void scope.record(`branch:${_}`));
    return lineage
      .toReversed()
      .map(page)
      .filter((_) => _ !== null);
  };
  // Набор и пути переводов — в тегах кэша: переключатель обновится, когда набор или адрес перевода сменится.
  const translations = (id?: number): Translation[] =>
    ((target) =>
      target === undefined
        ? []
        : ((hub) => {
            void (hub !== null && scope.record(translationsTag(hub)));
            const items = oneByLanguage(
              content
                .translations(target)
                .filter((_) => _.kind === 'page' && isHtml(_.contentType))
                .flatMap((_) => {
                  content
                    .lineage(_.id)
                    .forEach((branch) => void scope.record(`branch:${branch}`));
                  const url = links.urlOf(_);
                  return url === null
                    ? []
                    : [
                        {
                          language: _.language || settings().language,
                          url,
                          title: _.menuTitle || _.title,
                          current: _.id === target,
                        },
                      ];
                })
            );
            return items.length < 2 ? [] : items;
          })(content.translationHub(target)))(id ?? scope.page()?.id);
  const urlOf = (number: number): string | null =>
    ((paging) =>
      paging && pagingPath(paging.base, paging.segment, number, paging.ending))(
      scope.paging()
    );
  // Порция по явному номеру: тот же путь запроса с `page=N`, остальные параметры — как были.
  const queryUrl = (number: number): string | null =>
    ((request) =>
      request &&
      ((params) =>
        ((query) => (query ? `${request.path}?${query}` : request.path))(
          params.toString()
        ))(
        ((params) => (
          number > 1
            ? params.set('page', String(number))
            : params.delete('page'),
          params
        ))(new URLSearchParams(request.query))
      ))(scope.request());
  const listing = (
    parentId: number | null,
    options: ListingOptions = {}
  ): Listing => {
    const perPage = Math.min(
      100,
      Math.max(1, Math.trunc(options.perPage ?? 10) || 10)
    );
    const depth = options.depth ?? 1;
    const explicit = options.page !== undefined;
    const paged = !explicit && (options.paged ?? true);
    const wanted = explicit
      ? Math.max(1, Math.trunc(Number(options.page)) || 1)
      : paged
        ? (scope.paging()?.number ?? 1)
        : 1;
    content
      .containers(parentId, depth)
      .forEach((_) => void scope.record(`children:${_ ?? 'root'}`));
    const portion = (number: number) =>
      content.list(parentId, {
        sort: options.sort,
        depth,
        includeHidden: options.includeHidden ?? true,
        offset: (number - 1) * perPage,
        limit: perPage,
        ...(options.filter ? { filter: options.filter } : {}),
        ...(options.order ? { order: options.order } : {}),
      });
    const first = portion(wanted);
    const pages = Math.max(1, Math.ceil(first.total / perPage));
    // Явный номер за последней порцией — последняя: ссылка из старой выдачи не ведёт в пустоту.
    const number = explicit ? Math.min(wanted, pages) : wanted;
    const { items, total } = number === wanted ? first : portion(number);
    const url = explicit ? queryUrl : urlOf;
    void (paged && scope.paged(pages));
    return {
      items,
      number,
      pages,
      total,
      url,
      pager: (around = 1) =>
        pagerWindow(number, pages, around, (_) => url(_) ?? '#'),
    };
  };
  // Адрес порции выдачи — от пути текущего запроса: выдача рисуется регионом, у которого свой запрос.
  const searchUrl =
    (query: string) =>
    (number: number): string | null =>
      ((request) =>
        request &&
        `${request.path}?q=${encodeURIComponent(query)}${number > 1 ? `&page=${number}` : ''}`)(
        scope.request()
      );
  const search = (
    query: string,
    options: SearchOptions = {}
  ): SearchResults => {
    const limit = Math.min(
      50,
      Math.max(1, Math.trunc(options.limit ?? 10) || 10)
    );
    const number = Math.max(1, Math.trunc(options.page ?? 1) || 1);
    scope.record(SEARCH_TAG);
    const found = siteSearch(query, {
      language: scope.language() ?? settings().language,
      parent: options.parent ?? null,
      limit,
      offset: (number - 1) * limit,
    });
    const pages = Math.max(1, Math.ceil(found.total / limit));
    const url = searchUrl(found.query);
    return {
      query: found.query,
      corrected: found.corrected ?? null,
      items: found.hits.flatMap((hit) =>
        ((target) =>
          target ? [{ ...hit, url: links.urlOf(target) ?? '#' }] : [])(
          content.page(hit.id)
        )
      ),
      total: found.total,
      number,
      pages,
      url,
      pager: (around = 1) =>
        pagerWindow(number, pages, around, (_) => url(_) ?? '#'),
    };
  };
  return {
    link: (id) => {
      const found = page(id);
      return found && links.urlOf(found);
    },
    page,
    children: (parentId, options) => (
      scope.record(`children:${parentId ?? 'root'}`),
      content.children(parentId, options)
    ),
    current: scope.page,
    ancestors,
    translations,
    listing,
    site: () =>
      ((site) =>
        withSiteKeys(site, {
          ...dictionary,
          text: (key) =>
            dictionary.text(key, scope.language() ?? site.language),
        }))(settings()),
    request: () => (scope.record(REQUEST_TAG), scope.request()),
    media: lookup(media.url),
    image: lookup(media.image),
    // Тег — у каждого скрипта, от которого зависит хэш адреса, и у того, которого пока нет: создадут его
    // или поправят кусок сборки, что он импортирует, — страница перерисуется с новым адресом.
    script: (name) => (
      attempt(
        () => scripts.closure(name),
        () => [name]
      ).forEach((_) => void scope.record(`element:script/${_}`)),
      attempt(
        () => scripts.url(name),
        () => null
      )
    ),
    t: (key) =>
      dictionary.text(key, scope.language() ?? settings().language) ??
      `{i18n.${key}}`,
    setting: (key) => dictionary.value(key) ?? `[@${key}]`,
    search,
  };
};
