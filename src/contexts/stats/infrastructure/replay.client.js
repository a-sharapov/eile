// Вкладка хранит только случайный номер визита, порядковый номер страницы
// и время активности. Если хранилище закрыто, запись ограничивается страницей.
(() => {
  const config = document.currentScript?.dataset;
  const root = document.documentElement;
  const ignored =
    'input,textarea,select,option,[contenteditable],[role="textbox"],[data-replay-ignore]';
  if (
    !config?.page ||
    self !== top ||
    document.prerendering ||
    navigator.doNotTrack === '1' ||
    navigator.globalPrivacyControl ||
    document.querySelector(
      '[data-eile-bar],html[data-replay-ignore],body[data-replay-ignore]'
    )
  )
    return;

  const key = 'eile:replay';
  const idle = 1800000;
  const store = (value) => {
    try {
      if (value) sessionStorage.setItem(key, JSON.stringify(value));
      else sessionStorage.removeItem(key);
    } catch {}
  };
  const open = (restored = false) => {
    let last;
    const now = Date.now();
    try {
      last = JSON.parse(sessionStorage.getItem(key));
    } catch {}
    // В другой странице этой же вкладки согласие могли уже отозвать.
    if (restored && !last) return;
    const again =
      !(window.opener && history.length === 1) &&
      Array.isArray(last) &&
      /^[a-f0-9]{24}$/.test(last[0]) &&
      Number.isInteger(last[1]) &&
      last[1] >= 0 &&
      last[1] < 99 &&
      now >= last[2] &&
      now - last[2] < idle;
    const session = again
      ? last[0]
      : Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) =>
          n.toString(16).padStart(2, '0')
        ).join('');
    const position = again ? last[1] + 1 : 0;
    store([session, position, now]);
    if (
      Number.parseInt(session.slice(0, 4), 16) * 100 >=
      Number(config.sample) * 65536
    )
      return () => {};

    const controller = new AbortController();
    const on = (target, name, handler, capture = false) =>
      target.addEventListener(name, handler, {
        passive: true,
        capture,
        signal: controller.signal,
      });
    let n = 0,
      count = 0,
      events = [],
      timer,
      trailing,
      resizing;
    let active = false,
      started = 0,
      elapsed = 0,
      lastFlush = 0;
    let moved = -200,
      scrolled = -200,
      mx = -100,
      my = -100,
      sx = -1,
      sy = -1;
    let width = 0,
      height = 0;
    const time = () =>
      Math.min(idle, elapsed + Math.round(performance.now() - started));
    const stop = () => {
      active = false;
      controller.abort();
      clearTimeout(timer);
      clearTimeout(trailing);
      clearTimeout(resizing);
      events = [];
    };
    const send = (final = false) => {
      clearTimeout(timer);
      timer = undefined;
      if (!active || (!events.length && !final)) return;
      const duration = time();
      if (!events.length) events.push([duration, 3, sx, sy]);
      // Размер документа нужен только при отправке. Если страница успела
      // свернуться, старые точки всё равно должны помещаться в её границы.
      const box = [
        width,
        height,
        Math.max(width, root.scrollWidth),
        Math.max(height, root.scrollHeight),
      ];
      for (const point of events) {
        box[2] = Math.max(box[2], point[2]);
        box[3] = Math.max(box[3], point[3]);
      }
      const body = JSON.stringify({
        session,
        position,
        page: config.page,
        n,
        box,
        duration,
        events,
      });
      fetch('/_cms/replay', {
        method: 'POST',
        body,
        keepalive: true,
        mode: 'same-origin',
        credentials: 'omit',
        referrerPolicy: 'origin',
      }).catch(() => {});
      n++;
      count += events.length;
      events = [];
      lastFlush = duration;
      store(duration >= idle ? null : [session, position, Date.now()]);
      if (count >= 12000 || n >= 120 || duration >= idle) stop();
    };
    const add = (t, kind, x, y) => {
      if (!active) return;
      events.push([
        t,
        kind,
        Math.max(0, Math.round(x)),
        Math.max(0, Math.round(y)),
      ]);
      if (events.length >= 160 || count + events.length >= 12000 || t >= idle)
        send();
      else timer ??= setTimeout(send, 15000);
    };
    const scroll = (force = false) => {
      clearTimeout(trailing);
      trailing = undefined;
      const x = Math.max(0, Math.round(scrollX)),
        y = Math.max(0, Math.round(scrollY));
      if (active && (force || x !== sx || y !== sy)) {
        sx = x;
        sy = y;
        scrolled = time();
        add(scrolled, 3, x, y);
      }
    };
    const resume = () => {
      if (active || document.hidden) return;
      if (Date.now() - now >= idle) return stop();
      active = true;
      started = performance.now();
      width = Math.max(1, innerWidth);
      height = Math.max(1, innerHeight);
      scroll(true);
    };
    const pause = () => {
      if (!active) return;
      scroll();
      if (events.length || time() - lastFlush > 500) send(true);
      elapsed = time();
      active = false;
      clearTimeout(resizing);
    };
    const point = (e) => {
      if (!active || !e.isTrusted) return;
      const move = e.type === 'pointermove';
      const t = time();
      if (move && (e.pointerType === 'touch' || t - moved < 120)) return;
      if (move) moved = t;
      if (!move && (!e.detail || (e.type === 'auxclick' && e.button !== 1)))
        return;
      if (e.target.closest?.(ignored)) return;
      if (move) {
        if (Math.abs(e.pageX - mx) + Math.abs(e.pageY - my) < 5) return;
        mx = e.pageX;
        my = e.pageY;
      } else if (trailing) scroll();
      const tap =
        e.pointerType === 'touch' || e.sourceCapabilities?.firesTouchEvents;
      add(move ? t : time(), move ? 0 : tap ? 2 : 1, e.pageX, e.pageY);
    };
    on(window, 'pointermove', point, true);
    on(window, 'click', point, true);
    on(window, 'auxclick', point, true);
    on(window, 'scroll', () => {
      if (!active) return;
      const wait = 120 - (time() - scrolled);
      if (wait <= 0) scroll();
      else trailing ??= setTimeout(scroll, wait);
    });
    on(window, 'resize', () => {
      clearTimeout(resizing);
      resizing = setTimeout(() => {
        if (active && (innerWidth !== width || innerHeight !== height)) {
          send();
          width = Math.max(1, innerWidth);
          height = Math.max(1, innerHeight);
          scroll(true);
        }
      }, 180);
    });
    on(document, 'visibilitychange', () =>
      document.hidden ? pause() : resume()
    );
    on(window, 'pagehide', pause);
    resume();
    return stop;
  };

  let stop;
  const permit = (allowed) => {
    if (allowed) stop ??= open();
    else {
      stop?.();
      stop = undefined;
      store(null);
    }
  };
  addEventListener('eile:replay', (e) => permit(e.detail === true));
  addEventListener('pageshow', (e) => {
    if (e.persisted && stop) {
      stop();
      stop = open(true);
    }
  });
  if (window.eileReplay === false) permit(false);
  else if (config.consent !== '1' || window.eileReplay === true) permit(true);
})();
