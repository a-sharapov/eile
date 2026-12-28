import { brotliCompressSync, constants } from 'node:zlib';

export type Encoding = 'br' | 'gzip';

// Качество brotli 9 сжимает почти как 11, но в разы быстрее; результат всё равно запоминается.
const _STORED_QUALITY = 9;
// Сжатие страницы блокирует первый ответ после правки. На длинной
// странице уровень 6 даёт почти тот же размер при меньшем времени ожидания.
const _PAGE_QUALITY = 6;

// Тело — строка (страница) или байты (файл с диска: кодировку его текста не угадываем).
const _COMPRESS: Readonly<
  Record<
    Encoding,
    (body: string | Uint8Array<ArrayBuffer>, quality: number) => Uint8Array
  >
> = {
  br: (body, quality) =>
    brotliCompressSync(body, {
      params: { [constants.BROTLI_PARAM_QUALITY]: quality },
    }),
  gzip: (body) => Bun.gzipSync(body),
};

/** Разовое сжатие ответа, который не запоминается: brotli 4 быстрее gzip и сжимает лучше. */
export var compressBody = (encoding: Encoding, body: string): Uint8Array =>
  _COMPRESS[encoding](body, 4);

/** Сжатие того, что запоминается навсегда (статика, кэш страниц): дольше, но плотнее. */
export var compressStored = (encoding: Encoding, body: string): Uint8Array =>
  _COMPRESS[encoding](body, _STORED_QUALITY);

const _PREFERENCE: readonly Encoding[] = ['br', 'gzip'];

// Accept-Encoding: `br;q=1.0, gzip;q=0.8, *;q=0`; без веса — 1, вес 0 — запрет.
const _weights = (header: string): ReadonlyMap<string, number> =>
  new Map(
    header
      .split(',')
      .map((_) => _.split(';'))
      .map(({ 0: name = '', 1: weight }) => [
        name.trim().toLowerCase(),
        weight === undefined
          ? 1
          : Number(
              /^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/i.exec(
                weight.trim()
              )?.[1] ?? 0
            ),
      ])
  );

const _choose = (acceptEncoding: string): Encoding | null => {
  const weights = _weights(acceptEncoding);
  // При равном весе предпочтителен brotli, явный запрет важнее звёздочки.
  const weight = (name: Encoding) => weights.get(name) ?? weights.get('*') ?? 0;
  const best = Math.max(..._PREFERENCE.map(weight));
  return best > 0 && best >= (weights.get('identity') ?? 0)
    ? (_PREFERENCE.find((_) => weight(_) === best) ?? null)
    : null;
};

// Браузеры шлют всего несколько вариантов заголовка: разбираем каждый один раз.
const _chosen = new Map<string, Encoding | null>();
const _CHOSEN_LIMIT = 64;

export var negotiate = (acceptEncoding: string | null): Encoding | null =>
  ((header) =>
    _chosen.has(header)
      ? _chosen.get(header)!
      : ((encoding) => (
          header.length <= 256 &&
            _chosen.size < _CHOSEN_LIMIT &&
            _chosen.set(header, encoding),
          encoding
        ))(_choose(header)))(acceptEncoding ?? '');

/** Сжатые варианты по ETag: одна и та же страница сжимается один раз. Бюджет — в байтах. */
export var defineCompressionCache = (budget = 32 * 1024 * 1024) => {
  const entries = new Map<string, Uint8Array>();
  let used = 0;

  const evict = (): void => {
    const queue = entries.entries();
    while (used > budget && entries.size > 0) {
      const { 0: key, 1: body } = queue.next().value!;
      used -= body.byteLength;
      entries.delete(key);
    }
  };

  const store = (key: string, body: Uint8Array): Uint8Array => (
    body.byteLength <= budget &&
      (entries.set(key, body),
      (used += body.byteLength),
      used > budget && evict()),
    body
  );

  return {
    compress: (
      etag: string,
      encoding: Encoding,
      body: string | Uint8Array<ArrayBuffer>
    ): Uint8Array =>
      entries.get(`${encoding}${etag}`) ??
      store(
        `${encoding}${etag}`,
        _COMPRESS[encoding](
          body,
          typeof body === 'string' ? _PAGE_QUALITY : _STORED_QUALITY
        )
      ),
  };
};

export type CompressionCache = ReturnType<typeof defineCompressionCache>;
