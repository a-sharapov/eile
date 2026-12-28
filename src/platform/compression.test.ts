import { describe, expect, it } from 'bun:test';
import { defineCompressionCache, negotiate } from './compression.ts';

describe('сжатие ответа', () => {
  it('учитывает вес, запрет и регистр, при равном весе выбирает brotli', () => {
    expect(negotiate('gzip, br;q=0.1')).toBe('gzip');
    expect(negotiate('GZip, BR;Q=1')).toBe('br');
    expect(negotiate('br;q=0, *;q=0.7')).toBe('gzip');
    expect(negotiate('br;q=0.5, identity;q=1')).toBeNull();
    expect(negotiate('gzip;q=1.1, br;q=0, *;q=1')).toBeNull();
    expect(negotiate(null)).toBeNull();
  });

  it('ответ больше бюджета не вытесняет готовые небольшие ответы', () => {
    const cache = defineCompressionCache(80);
    const small = cache.compress('a', 'gzip', 'abc');
    const big = cache.compress(
      'b',
      'gzip',
      crypto.getRandomValues(new Uint8Array(1024))
    );
    expect(big.byteLength).toBeGreaterThan(80);
    expect(cache.compress('a', 'gzip', 'abc')).toBe(small);
  });
});
