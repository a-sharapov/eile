import {
  compressStored,
  type Encoding,
  negotiate,
} from '../../../platform/compression.ts';
import { allowsReplay } from '../domain/replay.ts';
import type { StatsSettings } from '../domain/settings.ts';
import source from './replay.client.js' with { type: 'text' };

export var REPLAY_PATH = '/_cms/replay';
export var REPLAY_SCRIPT_PATH = `${REPLAY_PATH}.${Bun.hash(source).toString(36)}.js`;

export var replayPageKey = (path: string): string =>
  Bun.hash(path).toString(36);

const _HEADERS = {
  'content-type': 'text/javascript; charset=utf-8',
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
  vary: 'accept-encoding, dnt, sec-gpc',
};

export var replayHtml = (settings: StatsSettings, path: string): string =>
  settings.enabled && settings.replay && path.length <= 1024
    ? `<script defer fetchpriority="low" referrerpolicy="origin" src="${REPLAY_SCRIPT_PATH}" data-page="${replayPageKey(path)}" data-sample="${Number(settings.replaySample)}" data-consent="${Number(settings.replayConsent)}"></script>`
    : '';

export var defineReplayScript = () => {
  let script: string | undefined;
  const compressed = new Map<Encoding, Uint8Array>();
  const respond = (request: Request): Response => {
    const encoding = negotiate(request.headers.get('accept-encoding'));
    const code = (script ??= new Bun.Transpiler({
      loader: 'js',
      minifyWhitespace: true,
    }).transformSync(source));
    const body = encoding
      ? (compressed.get(encoding) ??
        ((bytes) => (compressed.set(encoding, bytes), bytes))(
          compressStored(encoding, code)
        ))
      : code;
    return new Response(request.method === 'HEAD' ? null : body, {
      headers: {
        ..._HEADERS,
        'cache-control': 'public, max-age=31536000, immutable',
        ...(encoding && { 'content-encoding': encoding }),
      },
    });
  };
  // Расширение браузера может добавить заголовок приватности, не меняя navigator.
  return (request: Request): Response =>
    allowsReplay((name) => request.headers.get(name))
      ? respond(request)
      : new Response(null, {
          status: 204,
          headers: { ..._HEADERS, 'cache-control': 'no-store' },
        });
};
