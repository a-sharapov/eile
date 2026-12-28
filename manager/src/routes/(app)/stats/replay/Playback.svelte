<script lang="ts">
import { t, tn } from '#lib/i18n.ts';
import { icons } from '#lib/icons.ts';
import {
  elapsed,
  frameAt,
  holdPress,
  pageIndex,
  type Recording,
  skipIdle,
  timeline,
} from '#lib/replay.ts';
import { withQuery } from '../query.ts';
import Fullscreen from './Fullscreen.svelte';
import { pageName, screenIcon, screenName, when } from './labels.ts';
import Preview from './Preview.svelte';

let { recording, playing = $bindable(true) }: { recording: Recording; playing?: boolean } =
  $props();
const segments = $derived(timeline(recording));
const total = $derived(segments.at(-1)!.end);
let time = $state(0);
let holdUntil = $state(0);
let loaded = $state(0);
let speed = $state(1);
let shorten = $state(true);
let route: HTMLOListElement;
let screen = $state<HTMLDivElement>();
const index = $derived(pageIndex(segments, holdUntil ? time - 1 : time));
const current = $derived(segments[index]!);
const page = $derived(current.page);
const frame = $derived(frameAt(current, time));
const size = $derived(`${frame.box[0]} × ${frame.box[1]}`);
const map = $derived(
  withQuery({
    visit: null,
    tab: 'map',
    path: page.path,
    layout: page.layout,
    offset: null,
  }).href
);
const seek = (value: number, hold = 0) => {
  const before = index;
  holdUntil = hold;
  time = Math.max(0, Math.min(total, value));
  if (index !== before) loaded = 0;
  if (time === total) playing = false;
};
const toggle = () => (time === total && seek(0), void (playing = !playing));
const step = (i: number) => seek(segments[i]!.at);

// Останавливаем часы на время загрузки следующей страницы. Фоновая
// вкладка не должна перемотать весь визит за один кадр.
$effect(() => {
  if (playing && loaded === page.id) {
    let last = performance.now();
    let id: number;
    const advance = (now: number) => {
      const dt = Math.max(0, Math.min(100, now - last)) * speed;
      const next = Math.min(current.end, time + dt);
      last = now;
      if (now >= holdUntil) {
        const hold = !holdUntil && next === current.end && next < total && holdPress(current);
        seek(shorten ? skipIdle(current, next) : next, hold ? now + 280 : 0);
      }
      if (playing && loaded === page.id) id = requestAnimationFrame(advance);
    };
    id = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(id);
  }
});

$effect(() => {
  const active = route.children.item(index) as HTMLElement | null;
  if (
    active &&
    (active.offsetTop < route.scrollTop ||
      active.offsetTop + active.offsetHeight > route.scrollTop + route.clientHeight)
  ) {
    route.scrollTop = active.offsetTop;
  }
});
</script>

<div class="player">
  <div class="info">
    <strong>{when(recording.pages[0]!.started, recording.timeZone)}</strong>
    <span>{tn('replay.pageCount', segments.length)}</span>
    <span
      >{tn(
        'replay.clickCount',
        segments.reduce((n, _) => n + _.page.clicks, 0)
      )}</span
    >
  </div>
  <div class="content">
    <div class="screen" bind:this={screen}>
      <div class="bar">
        <span class="code" title={page.path}>{pageName(page.path)}</span>
        <div class="size">
          <span title={screenName(page.layout)}>{@html screenIcon(page.layout)}{size}</span>
          <Fullscreen target={screen} />
        </div>
      </div>
      {#key page.id}
        <Preview {page} {frame} onready={(id) => (loaded = id)} />
      {/key}
      <div class="controls">
        <button
          class="button primary icon"
          type="button"
          onclick={toggle}
          title={t(playing ? 'replay.pause' : 'replay.play')}
          aria-label={t(playing ? 'replay.pause' : 'replay.play')}
        >
          {@html playing ? icons.pause : icons.play}
        </button>
        <input
          type="range"
          min="0"
          max={total}
          step="1"
          value={Math.round(time)}
          aria-label={t('replay.seek')}
          aria-valuetext={`${elapsed(time)} / ${elapsed(total)}`}
          oninput={(e) => seek(e.currentTarget.valueAsNumber)}
          onkeydown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              seek(time + (e.key === 'ArrowLeft' ? -1000 : 1000));
            }
          }}
        />
        <span class="timer">{elapsed(time)} / {elapsed(total)}</span>
        <select aria-label={t('replay.speed')} bind:value={speed}>
          {#each [0.5, 1, 2, 4, 8] as rate (rate)}
            <option value={rate}>{rate}×</option>
          {/each}
        </select>
      </div>
      <div class="options">
        <label class="option"
          ><input type="checkbox" bind:checked={shorten} />{t('replay.skipIdle')}</label
        >
        <a class="button ghost" href={map}>{@html icons.scanEye}{t('replay.viewMap')}</a>
      </div>
    </div>
    <div class="itinerary">
      <div class="bar">
        <h2>{t('replay.route')}</h2>
        <span aria-label={t('replay.pageAt', { current: index + 1, total: segments.length })}
          >{index + 1} / {segments.length}</span
        >
      </div>
      <ol bind:this={route}>
        {#each segments as segment, i (segment.page.id)}
          {@const item = segment.page}
          <li>
            <button
              type="button"
              aria-current={index === i ? 'step' : undefined}
              onclick={() => step(i)}
              title={item.path}
              aria-label={t('replay.step', {
                step: i + 1,
                path: pageName(item.path),
                duration: elapsed(item.duration),
                clicks: tn('replay.clickCount', item.clicks),
                depth: item.depth,
              })}
            >
              <span class="num">{i + 1}</span>
              <span class="code">{pageName(item.path)}</span>
              <span class="details">
                <span title={t('replay.duration')}>{@html icons.clock}{elapsed(item.duration)}</span
                >
                <span title={tn('replay.clickCount', item.clicks)}
                  >{@html icons.click}{item.clicks}</span
                >
                <span title={t('replay.depth')}>{@html icons.arrowDown}{item.depth}%</span>
              </span>
            </button>
          </li>
        {/each}
      </ol>
    </div>
  </div>
</div>

<style>
.player {
  container-type: inline-size;
  min-width: 0;
  font-variant-numeric: tabular-nums;
}
.content {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(15rem, 27%);
  align-items: start;
  gap: 1.5rem;
}
.info,
.bar,
.options,
.controls,
.details,
.details span,
.size {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}
.info,
.options {
  flex-wrap: wrap;
}
.info,
.bar,
.details {
  color: var(--muted);
  font-size: 0.8125rem;
}
.info {
  margin-bottom: 0.875rem;
  gap: 0.375rem 1rem;
}
.info strong {
  color: var(--text);
  font-size: 0.9375rem;
  font-weight: 600;
}
.bar,
.options {
  justify-content: space-between;
}
.bar {
  min-height: 2rem;
  margin-bottom: 0.5rem;
}
.bar .code {
  color: var(--text);
}
.bar h2 {
  font-size: 1rem;
  color: var(--text);
  margin: 0;
}
.size,
.size span {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  white-space: nowrap;
}
.screen:fullscreen {
  --replay-height: max(10rem, 100dvh - 14rem);
  padding: 1rem;
  background: var(--canvas);
  overflow: auto;
}
.size :global(svg),
.details :global(svg) {
  width: 0.9375rem;
  height: 0.9375rem;
}
.code {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 0.8125rem;
}
.controls {
  margin-top: 0.875rem;
}
.controls select {
  width: auto;
}
.controls input {
  flex: 1;
  min-width: 2rem;
  padding: 0;
  margin: 0;
  accent-color: var(--accent);
  cursor: pointer;
  min-height: 2.5rem;
}
.timer {
  font-size: 0.8125rem;
  white-space: nowrap;
}
.options {
  margin-top: 0.5rem;
  gap: 0.25rem 0.65rem;
}
.options label {
  font-size: 0.875rem;
}
ol {
  position: relative;
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 55dvh;
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--muted) var(--sunken);
}
li button {
  display: grid;
  grid-template-columns: 1.625rem minmax(0, 1fr);
  gap: 0.3rem 0.625rem;
  align-items: center;
  text-align: left;
  width: 100%;
  padding: 0.75rem;
  background: transparent;
  border-radius: var(--radius);
  box-shadow: none;
  border: 0;
  color: var(--text);
  outline-offset: -0.125rem;
}
li button:hover {
  background: var(--hover);
}
li button[aria-current] {
  background: var(--accent-soft);
}
.num {
  display: grid;
  place-items: center;
  grid-row: span 2;
  width: 1.625rem;
  height: 1.625rem;
  background: var(--sunken);
  color: var(--muted);
  border-radius: 50%;
  font-size: 0.75rem;
}
[aria-current] .num {
  color: var(--accent-text);
  background: var(--accent);
}
.details {
  gap: 0.625rem;
  flex-wrap: wrap;
  font-size: 0.75rem;
}
.details span {
  gap: 0.2rem;
}
@container (width < 49rem) {
  .content {
    grid-template-columns: minmax(0, 1fr);
    gap: 1rem;
  }
  ol {
    max-height: 17rem;
  }
}
@container (width < 28rem) {
  .controls {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: 0.25rem 0.75rem;
  }
  .controls input {
    grid-column: 1 / -1;
    grid-row: 1;
    width: 100%;
  }
  .options label {
    font-size: 0.8125rem;
  }
  .options a {
    padding-inline: 0;
  }
  .size {
    font-size: 0.75rem;
  }
}
</style>
