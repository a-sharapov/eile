import type { ReplayQuery, Stats } from '../../stats/index.ts';
import type { Route } from './api.ts';
import { API_HEADERS, json } from './responses.ts';

const _query = (request: Request): ReplayQuery => {
  const params = new URL(request.url).searchParams;
  return {
    days: params.get('days') ?? 7,
    from: params.get('from') ?? undefined,
    to: params.get('to') ?? undefined,
    path: params.get('path') ?? '',
    layout: params.get('layout') ?? '',
    offset: Number(params.get('offset') ?? 0),
  };
};

// Скрипты и отправка форм запрещены и заголовком. Менеджер может прокручивать
// документ, но ни сайт, ни внешняя аналитика при этом не исполняют код.
const _FRAME = {
  ...API_HEADERS,
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': [
    'sandbox allow-same-origin',
    "default-src 'none'",
    "script-src 'none'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join('; '),
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'SAMEORIGIN',
  'x-robots-tag': 'noindex',
};

const _frame = (html: string | null, path: string): Response =>
  html === null
    ? new Response('<!doctype html>', { status: 404, headers: _FRAME })
    : new HTMLRewriter()
        .on('html', {
          element(el) {
            el.setAttribute('data-eile-frame', '');
          },
        })
        .on(
          'script,iframe,object,embed,base,meta[http-equiv],link[rel="modulepreload"],link[as="script"]',
          {
            element(el) {
              el.remove();
            },
          }
        )
        .on('head', {
          element(el) {
            el.prepend(`<base href="${Bun.escapeHTML(encodeURI(path))}">`, {
              html: true,
            });
            el.append(
              '<style>html{scroll-behavior:auto!important;scrollbar-width:none}::-webkit-scrollbar{display:none}*{animation:none!important;transition:none!important}</style>',
              { html: true }
            );
          },
        })
        .transform(new Response(html, { headers: _FRAME }));

export var replayApi = (
  replays: Stats['replays'],
  render: (path: string) => Promise<string | null>
): Route[] => [
  [
    'GET',
    '/stats/replay',
    'analytics.read',
    ({ request }) => json(200, replays.report(_query(request))),
  ],
  [
    'GET',
    '/stats/replay/map',
    'analytics.read',
    ({ request }) => json(200, replays.heatmap(_query(request))),
  ],
  [
    'GET',
    '/stats/replay/visits/:visit',
    'analytics.read',
    ({ params }) => json(200, replays.detail(params.visit ?? '')),
  ],
  [
    'GET',
    '/stats/replay/frame/:page',
    'analytics.read',
    ({ params }) => {
      const path = replays.path(Number(params.page));
      return render(path).then((body) => _frame(body, path));
    },
  ],
  [
    'DELETE',
    '/stats/replay/visits/:visit',
    'analytics.edit',
    ({ params }) => (
      replays.remove(params.visit ?? ''),
      json(200, { removed: true })
    ),
  ],
  [
    'DELETE',
    '/stats/replay',
    'analytics.edit',
    () => (replays.clear(), json(200, { removed: true })),
  ],
];
