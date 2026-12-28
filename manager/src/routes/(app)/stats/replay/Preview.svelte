<script lang="ts">
import { t } from '#lib/i18n.ts';
import { icons } from '#lib/icons.ts';
import { type Frame, type Heatmap, project, type RecordedPage } from '#lib/replay.ts';
import { type Layer, paint } from './heat.ts';

let {
  page,
  frame,
  heat,
  layer = 'clicks',
  onready,
}: {
  page: RecordedPage;
  frame?: Frame;
  heat?: Heatmap;
  layer?: Layer;
  onready?: (id: number) => void;
} = $props();

let viewer: HTMLIFrameElement;
let area: HTMLDivElement;
let bounds: HTMLDivElement;
let canvas = $state<HTMLCanvasElement>();
let available = $state(0);
let limit = $state(0);
let fullWidth = $state(0);
let fullHeight = $state(0);
let status = $state<'loading' | 'ready' | 'missing'>('loading');
const box = $derived(frame?.box ?? heat?.box);
const width = $derived(box?.[0] ?? page.width);
const height = $derived(box?.[1] ?? page.height);
const documentWidth = $derived(Math.max(width, fullWidth || box?.[2] || width));
const documentHeight = $derived(Math.max(height, fullHeight || box?.[3] || height));
const scale = $derived(Math.min(1, (available || 1) / width, (limit || 1) / height));
const projection = $derived(frame && project(frame, documentWidth, documentHeight));
const offsetX = $derived(projection?.x ?? 0);
const offsetY = $derived(projection?.y ?? 0);
const loaded = () => {
  status = viewer.contentDocument?.documentElement.hasAttribute('data-eile-frame')
    ? 'ready'
    : 'missing';
  onready?.(page.id);
};

// Масштаб меняет высоту самой области просмотра. Обновляем его в следующем
// кадре, чтобы вход в полноэкранный режим не зацикливал ResizeObserver.
$effect(() => {
  let pending = 0;
  const measure = () => {
    pending = 0;
    available = area.clientWidth;
    limit = bounds.clientHeight;
  };
  const observer = new ResizeObserver(() => {
    pending ||= requestAnimationFrame(measure);
  });
  observer.observe(area);
  observer.observe(bounds);
  measure();
  return () => (observer.disconnect(), cancelAnimationFrame(pending));
});

// Воспроизведение — в окне исходной ширины и высоты, даже на телефоне.
// Высота документа может измениться при поздней загрузке картинок или шрифтов.
$effect(() => {
  const doc = status === 'ready' && viewer.contentDocument;
  if (doc) {
    const measure = () => {
      fullWidth = doc.documentElement.scrollWidth;
      fullHeight = doc.documentElement.scrollHeight;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(doc.documentElement);
    if (doc.body) observer.observe(doc.body);
    measure();
    return () => observer.disconnect();
  }
});

const scroll = () => {
  if (heat && status === 'ready') {
    viewer.contentWindow?.scrollTo(area.scrollLeft / scale, area.scrollTop / scale);
  }
};

let previousScale = 0;
$effect(() => {
  if (status === 'ready') {
    if (heat) {
      if (previousScale && previousScale !== scale) {
        area.scrollLeft *= scale / previousScale;
        area.scrollTop *= scale / previousScale;
      }
      previousScale = scale;
      scroll();
    } else viewer.contentWindow?.scrollTo(offsetX, offsetY);
  }
});

$effect(() => {
  if (canvas && heat && layer !== 'depth')
    paint(canvas, heat, layer, documentWidth, documentHeight);
});

export function jump(fraction: number) {
  area.scrollTop = (fraction * documentHeight - height / 2) * scale;
}
</script>

<div class="preview">
  <div class="limit" bind:this={bounds}></div>
  <!-- Карта прокручивается стрелками и клавишами Page Up / Page Down. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div
    class="area"
    class:map={!!heat}
    bind:this={area}
    tabindex={heat ? 0 : undefined}
    role={heat ? 'region' : undefined}
    aria-label={heat ? t('replay.scrollMap') : undefined}
    onscroll={scroll}
    style:height={`${Math.ceil(height * scale)}px`}
  >
    <div
      class="sheet"
      style:width={`${(heat ? documentWidth : width) * scale}px`}
      style:height={`${(heat ? documentHeight : height) * scale}px`}
    >
      <div class="window" style:height={`${height * scale}px`} style:width={`${width * scale}px`}>
        <iframe
          bind:this={viewer}
          src={`/manager/api/stats/replay/frame/${page.id}`}
          sandbox="allow-same-origin"
          referrerpolicy="origin"
          tabindex="-1"
          inert
          title={t('replay.frame', { path: page.path })}
          onload={loaded}
          style:width={`${width}px`}
          style:height={`${height}px`}
          style:transform={`scale(${scale})`}
          class:visible={status === 'ready'}
        ></iframe>
        {#if status !== 'ready'}
          <span class="placeholder"
            >{t(status === 'missing' ? 'replay.missing' : 'common.loading')}</span
          >
        {/if}
        {#if projection?.press}
          {@const point = projection.press}
          <span
            class="pulse"
            aria-hidden="true"
            style:left={`${point.x * scale}px`}
            style:top={`${point.y * scale}px`}
            style:transform={`translate(-50%, -50%) scale(${0.45 + point.age})`}
            style:opacity={1 - point.age}
          ></span>
        {/if}
        {#if projection?.cursor}
          <span
            class="pointer"
            aria-hidden="true"
            style:left={`${projection.cursor.x * scale}px`}
            style:top={`${projection.cursor.y * scale}px`}>{@html icons.pointer}</span
          >
        {/if}
      </div>
      {#if heat && layer === 'depth'}
        <div class="bands" aria-hidden="true">
          {#each heat.reach as count, i (i)}
            {@const amount = count / heat.views}
            <div style:--reach={`${Math.round(amount * 55)}%`}></div>
          {/each}
        </div>
      {:else if heat}
        <canvas aria-hidden="true" bind:this={canvas}></canvas>
      {/if}
    </div>
  </div>
</div>

<style>
.preview {
  position: relative;
  min-width: 0;
  background: var(--sunken);
  border-radius: var(--radius-l);
  border: 0.0625rem solid var(--line);
  overflow: clip;
}
.limit {
  position: absolute;
  height: var(--replay-height, clamp(16rem, 54dvh, 44rem));
  width: 0;
  visibility: hidden;
}
.area {
  overflow: hidden;
  outline-offset: -0.1875rem;
}
.area.map {
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--muted) var(--sunken);
}
.sheet {
  position: relative;
  margin-inline: auto;
}
.window {
  position: sticky;
  top: 0;
  left: 0;
  overflow: hidden;
  background: var(--surface);
}
iframe {
  position: absolute;
  inset: 0;
  border: 0;
  pointer-events: none;
  visibility: hidden;
  transform-origin: 0 0;
  background: white;
}
iframe.visible {
  visibility: visible;
}
.placeholder {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: 0.875rem;
  color: var(--muted);
  padding: 1rem;
  text-align: center;
}
.pointer,
.pulse,
canvas,
.bands {
  position: absolute;
  pointer-events: none;
}
.pointer {
  transform: translate(-16%, -16%);
  filter: drop-shadow(0 0.1rem 0.125rem rgb(0 0 0 / 0.4));
}
.pointer :global(svg) {
  width: 1.5rem;
  height: 1.5rem;
  fill: var(--accent);
  stroke: var(--accent-text);
  stroke-width: 1.5;
}
.pulse {
  width: 2rem;
  height: 2rem;
  border-radius: 50%;
  border: 0.2rem solid var(--accent);
  outline: 0.125rem solid var(--accent-text);
  background: color-mix(in oklab, var(--accent) 45%, transparent);
}
canvas,
.bands {
  inset: 0;
  width: 100%;
  height: 100%;
}
.bands {
  display: grid;
  grid-template-rows: repeat(10, 1fr);
}
.bands div {
  border-bottom: 0.0625rem dashed var(--accent);
  background: color-mix(in oklab, var(--accent) var(--reach), transparent);
}
</style>
