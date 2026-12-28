import type { CachedPage, PageCache } from '../application/ports.ts';

// Строки в памяти движка — по два байта на символ; теги и служебное — в запасе бюджета.
const _weight = ({ content }: CachedPage): number =>
  2 *
  ('html' in content
    ? content.html.length
    : content.snapshot.head.length + content.snapshot.body.length);

type Slot = { readonly page: CachedPage; used: boolean };

/**
 * Кэш готовых страниц с бюджетом в байтах, вытеснение — «второй шанс» (CLOCK): чтение только ставит
 * отметку, а не переставляет запись в Map, поэтому попадание в кэш ничего не перестраивает. Бюджет
 * читается при каждой записи: его задаёт настройка сайта (замер: 1000 страниц по 10 КБ — 24 МБ кучи).
 */
export var defineMemoryPageCache = (budget: () => number): PageCache => {
  const slots = new Map<string, Slot>();
  let used = 0;

  const drop = (path: string): void => {
    const slot = slots.get(path);
    void (slot && ((used -= _weight(slot.page)), slots.delete(path)));
  };

  // Старейшая запись с отметкой получает второй шанс в конце очереди, без отметки — уходит.
  const evict = (limit: number): void => {
    // После уменьшения бюджета могут уйти тысячи записей за раз.
    const queue = slots.entries();
    while (used > limit && slots.size > 0) {
      const { 0: path, 1: slot } = queue.next().value!;
      void (slot.used
        ? ((slot.used = false), slots.delete(path), slots.set(path, slot))
        : drop(path));
    }
  };

  return {
    get: (path) => {
      const slot = slots.get(path);
      return slot && ((slot.used = true), slot.page);
    },
    set: (path, page) =>
      ((weight, limit) => (
        drop(path),
        weight > 0 &&
          weight <= limit &&
          (slots.set(path, { page, used: false }), (used += weight)),
        evict(limit)
      ))(_weight(page), budget()),
    invalidate: (tags) =>
      void (
        tags.length > 0 &&
        slots.forEach(
          (slot, path) =>
            void (tags.some((_) => slot.page.tags.has(_)) && drop(path))
        )
      ),
    clear: () => (slots.clear(), (used = 0)),
    size: () => ({ pages: slots.size, bytes: used, budget: budget() }),
  };
};
