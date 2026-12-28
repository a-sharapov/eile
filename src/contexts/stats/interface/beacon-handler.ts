import { readBody } from '../../../platform/body.ts';
import { attempt } from '../../../shared/kernel/errors.ts';
import type { defineReplays } from '../application/replays.ts';
import type { StatsService } from '../application/stats-service.ts';
import { parseReplay, REPLAY_LIMITS } from '../domain/replay.ts';

// Тело маячка — начало адреса ссылки-цели: не длиннее, чем позволяют настройки (300 знаков в UTF-8).
const _LIMIT = 1200;

const _NO_STORE = { 'cache-control': 'no-store' };

const _plain = (status: number, text: string, headers = {}): Response =>
  new Response(text, { status, headers: { ..._NO_STORE, ...headers } });

const _tooLarge = (): Error =>
  Object.assign(new Error('Beacon body is too large'), { status: 413 });

// Маячок — только со своих страниц: sendBeacon шлёт Origin, а Sec-Fetch-Site у браузеров — same-origin.
const _foreign = (request: Request, siteUrl: string): boolean =>
  ((origin, site) =>
    origin === null ||
    (origin !== new URL(request.url).origin && origin !== site) ||
    (request.headers.get('sec-fetch-site') ?? 'same-origin') !== 'same-origin')(
    request.headers.get('origin'),
    URL.parse(siteUrl)?.origin ?? null
  );

// Не UTF-8 — не начало адреса.
const _text = (bytes: Uint8Array): string | null =>
  attempt(
    () => new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    () => null
  );

const _done = () => new Response(null, { status: 204, headers: _NO_STORE });

const _receive = (
  request: Request,
  siteUrl: () => string,
  enabled: boolean,
  limit: number,
  receive: (value: string) => Response
): Promise<Response> =>
  request.method !== 'POST'
    ? Promise.resolve(_plain(405, 'Method Not Allowed', { allow: 'POST' }))
    : !enabled
      ? Promise.resolve(_plain(404, 'Not Found'))
      : _foreign(request, siteUrl())
        ? Promise.resolve(_plain(403, 'Cross-site beacon'))
        : !/^text\/plain(?:\s*;|$)/i.test(
              request.headers.get('content-type') ?? ''
            )
          ? Promise.resolve(_plain(415, 'Unsupported Media Type'))
          : readBody(request, limit, _tooLarge).then(
              (bytes) =>
                ((value) =>
                  value === null ? _plain(400, 'Bad Request') : receive(value))(
                  _text(bytes)
                ),
              (error: { status?: number }) =>
                error?.status === 413
                  ? _plain(413, 'Payload Too Large')
                  : _plain(400, 'Bad Request')
            );

// Ответ не раскрывает, был ли у посетителя просмотр, к которому можно приписать действие.
export var defineBeaconHandler =
  (service: StatsService, siteUrl: () => string) =>
  (request: Request, client: string): Promise<Response> =>
    _receive(
      request,
      siteUrl,
      service.beaconLinks().length > 0,
      _LIMIT,
      (prefix) =>
        !service.beaconLinks().includes(prefix)
          ? _plain(400, 'Unknown goal')
          : (service.link(
              prefix,
              {
                header: (name) => request.headers.get(name),
                url: new URL(request.url),
              },
              client
            ),
            _done())
    );

export var defineReplayHandler =
  (replays: ReturnType<typeof defineReplays>, siteUrl: () => string) =>
  (request: Request, client: string): Promise<Response> =>
    _receive(
      request,
      siteUrl,
      replays.enabled(),
      REPLAY_LIMITS.bytes,
      (value) => {
        const part = attempt(
          () => parseReplay(JSON.parse(value)),
          () => null
        );
        return part === null
          ? _plain(400, 'Invalid recording')
          : attempt(
              () => (
                replays.accept(part, client, (name) =>
                  request.headers.get(name)
                ),
                _done()
              ),
              (error) => (console.error(error), _plain(503, 'Unavailable'))
            );
      }
    );
