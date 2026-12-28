import { attempt, isDomainError, rethrow } from '../shared/kernel/errors.ts';

// В старых копиях часть ключей отсутствует. Для остальных важен тип до преобразований
// формы: строка "false" в условии включила бы выключенный сбор данных.
const _matches = (example: unknown, value: unknown): boolean =>
  example === null ||
  (Array.isArray(example)
    ? Array.isArray(value) && value.every((_) => typeof _ === 'string')
    : typeof value === typeof example);

/** Типы хранения и правила самих настроек. Ошибки чтения с диска остаются ошибками. */
export var storedSettings = <T extends Record<string, unknown>>(
  defaults: T,
  read: () => unknown,
  change: (current: T, patch: Record<string, unknown>) => T
): T | null =>
  attempt(
    () => {
      const value = read() as Record<string, unknown>;
      return value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.keys(defaults).every(
          (key) =>
            !Object.hasOwn(value, key) || _matches(defaults[key], value[key])
        )
        ? change(defaults, value)
        : null;
    },
    (error) =>
      error instanceof SyntaxError || isDomainError(error)
        ? null
        : rethrow(error)
  );
