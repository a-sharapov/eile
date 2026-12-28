import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { attempt, rethrow } from '../shared/kernel/errors.ts';

const _code = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** До открытия SQLite: файлы WAL и SHM наследуют права основной базы. */
export var reserveDatabase = (path: string): void =>
  void (
    path &&
    path !== ':memory:' &&
    attempt(
      () => closeSync(openSync(path, 'wx', 0o600)),
      (error) => (_code(error) === 'EEXIST' ? undefined : rethrow(error))
    )
  );

// Ссылка публикует уже готовый файл одним действием без перезаписи чужого.
// На томах без жёстких ссылок остаётся исключительное создание копии.
const _publish = (path: string, target: string): void =>
  attempt(
    () => linkSync(path, target),
    (error) =>
      ['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV'].includes(
        _code(error) ?? ''
      )
        ? copyFileSync(path, target, constants.COPYFILE_EXCL)
        : rethrow(error)
  );

/** Копия с секретами до очистки и незаконченная запись остаются в закрытом каталоге. */
export var privateCopy = (
  target: string,
  write: (path: string) => void
): void => {
  const dir = mkdtempSync(join(dirname(target), '.cms-copy-'));
  const path = join(dir, 'copy');
  try {
    write(path);
    chmodSync(path, 0o600);
    _publish(path, target);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** Одноразовая выгрузка из командной строки. */
export var writePrivate = (target: string, body: string | Uint8Array): void => (
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 }),
  privateCopy(target, (path) => writeFileSync(path, body, { mode: 0o600 }))
);
