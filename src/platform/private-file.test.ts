import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { privateCopy, reserveDatabase, writePrivate } from './private-file.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'eile-private-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('защита файлов сайта', () => {
  it('публикует только готовую копию, не оставляет недописанную при сбое', () => {
    const target = join(dir, 'copy.db');
    expect(() =>
      privateCopy(target, (path) => {
        if (process.platform !== 'win32') {
          expect(statSync(dirname(path)).mode & 0o077).toBe(0);
        }
        writeFileSync(path, 'partial');
        expect(readdirSync(dir)).not.toContain('copy.db');
        throw new Error('incomplete');
      })
    ).toThrow('incomplete');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('не заменяет уже созданную копию', () => {
    const target = join(dir, 'copy.json');
    writePrivate(target, 'first');
    expect(() => writePrivate(target, 'second')).toThrow();
    expect(readFileSync(target, 'utf8')).toBe('first');
    expect(readdirSync(dir)).toEqual(['copy.json']);
  });

  it('не меняет содержимое и выбранные владельцем права существующей базы', () => {
    const target = join(dir, 'existing.db');
    writeFileSync(target, 'site');
    if (process.platform !== 'win32') chmodSync(target, 0o640);
    reserveDatabase(target);
    expect(readFileSync(target, 'utf8')).toBe('site');
    if (process.platform !== 'win32') {
      expect(statSync(target).mode & 0o777).toBe(0o640);
    }
  });
});
