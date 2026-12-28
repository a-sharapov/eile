<script lang="ts">
import { api } from '#lib/api.ts';
import { t, tn } from '#lib/i18n.ts';
import { icons } from '#lib/icons.ts';
import { defineLoad } from '#lib/loading.svelte.ts';
import { type Heatmap, hotspots } from '#lib/replay.ts';
import EdgeState from '#lib/ui/EdgeState.svelte';
import LoadState from '#lib/ui/LoadState.svelte';
import Fullscreen from './Fullscreen.svelte';
import { type Layer, spectrum } from './heat.ts';
import Preview from './Preview.svelte';

let { query, visits }: { query: string; visits: string } = $props();

let data = $state.raw<Heatmap | null>(null);
let preview = $state<Preview>();
let screen = $state<HTMLDivElement>();
let layer = $state<Layer>('clicks');
const _LAYERS = ['clicks', 'moves', 'depth'] as const;
const loading = defineLoad(() =>
  api.get<Heatmap>(`/stats/replay/map?${query}`).then((_) => (data = _))
);
$effect(() => void loading.retry());
const bands = $derived(
  data?.reach.map((n, i) => ({
    depth: (i + 1) * 10,
    share: Math.round((n * 100) / (data?.views || 1)),
  })) ?? []
);
const description = $derived(
  data && layer !== 'depth' && data[layer] > 0
    ? hotspots(data, layer)
        .map((region) =>
          t('replay.region', {
            ...region,
            count: tn(layer === 'clicks' ? 'replay.clickCount' : 'replay.moveCount', region.count),
          })
        )
        .join(' ')
    : ''
);
</script>

<LoadState load={loading}>
  {#if data?.page}
    <div class="heat" bind:this={screen}>
      <div class="tools">
        <div class="layers" role="group" aria-label={t('replay.activity')}>
          {#each _LAYERS as id (id)}
            <button type="button" aria-pressed={id === layer} onclick={() => (layer = id)}
              >{t(`replay.${id}`)}</button
            >
          {/each}
        </div>
        <div class="summary">
          <span
            >{tn('stats.viewsCount', data.views)}
            {#if layer !== 'depth'}
              · {tn(
                layer === 'clicks' ? 'replay.clickCount' : 'replay.moveCount',
                data[layer]
              )}{/if}
          </span>
          <Fullscreen target={screen} />
        </div>
      </div>
      {#if layer !== 'depth' && !data[layer]}
        <p class="notice">{t(layer === 'clicks' ? 'replay.noClicks' : 'replay.noMoves')}</p>
      {/if}
      <div class="sr-only" aria-live="polite" aria-atomic="true">
        {#if description}{t('replay.hotspots')} {description}{/if}
      </div>
      <div class="content">
        <div class="main">
          <Preview bind:this={preview} page={data.page} heat={data} {layer} />
          <div class="legend">
            <span>{data.page.width} × {data.page.height}</span>
            {#if layer !== 'depth' && data[layer] > 0}
              <span class="key"
                >{t('replay.few')}<span style:background={`linear-gradient(to right, ${spectrum})`}
                ></span>{t('replay.many')}</span
              >
            {/if}
          </div>
          <p>
            {t('replay.currentVersion')}
            {#if data.limited}{t('replay.limited')}{/if}
          </p>
        </div>
        <section>
          <h2>{t('replay.reach')}</h2>
          <p>{t('replay.reachHint')}</p>
          <ol>
            {#each bands as band (band.depth)}
              {@const description = t('replay.reachAt', band)}
              <li>
                <button
                  type="button"
                  aria-label={description}
                  title={description}
                  onclick={() => preview?.jump(band.depth / 100)}
                >
                  <span>{band.depth}%</span>
                  <span class="track"><span style:width={`${band.share}%`}></span></span>
                  <strong>{band.share}%</strong>
                </button>
              </li>
            {/each}
          </ol>
          <a class="button" href={visits}>{@html icons.route}{t('replay.showVisits')}</a>
        </section>
      </div>
    </div>
  {:else}
    <EdgeState kind="missing" heading="h2" title={t('replay.empty')} text={t('replay.emptyHint')} />
  {/if}
</LoadState>

<style>
.heat {
  container-type: inline-size;
  font-variant-numeric: tabular-nums;
  min-width: 0;
}
.tools,
.layers,
.legend,
.key {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.75rem;
}
.tools {
  justify-content: space-between;
  margin-bottom: 1rem;
}
.layers {
  gap: 0.125rem;
  padding: 0.1875rem;
  border-radius: calc(var(--radius) + 0.1875rem);
  background: var(--hover);
}
.layers button {
  background: transparent;
  border-color: transparent;
  box-shadow: none;
  min-height: 2rem;
  padding: 0 0.75rem;
  color: var(--muted);
}
.layers button[aria-pressed='true'] {
  color: var(--text);
  background: var(--selected);
  border-color: var(--line);
  box-shadow: var(--shadow-s);
}
.summary {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.875rem;
  font-weight: 550;
}
.heat:fullscreen {
  --replay-height: max(10rem, 100dvh - 11rem);
  padding: 1rem;
  background: var(--canvas);
  overflow: auto;
}
.heat:fullscreen .content {
  grid-template-columns: minmax(0, 1fr);
}
.heat:fullscreen section {
  display: none;
}
.content {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(15rem, 27%);
  gap: 1.5rem;
  align-items: start;
}
.legend,
p {
  color: var(--muted);
  font-size: 0.8125rem;
  line-height: 1.5;
  margin: 0.5rem 0 0;
}
.notice {
  margin: 0 0 0.75rem;
}
.legend {
  justify-content: space-between;
}
.key {
  gap: 0.5rem;
  font-size: 0.75rem;
}
.key span {
  width: 5.5rem;
  height: 0.5rem;
  border-radius: var(--radius);
}
h2 {
  font-size: 1rem;
  margin: 0;
}
ol {
  padding: 0;
  margin: 0.75rem 0;
  list-style: none;
}
li button {
  display: grid;
  grid-template-columns: 2.5rem 1fr 2.5rem;
  align-items: center;
  min-height: 2rem;
  width: 100%;
  padding: 0 0.375rem;
  background: transparent;
  box-shadow: none;
  border: 0;
  text-align: right;
  color: var(--muted);
  font-size: 0.8125rem;
  font-variant-numeric: tabular-nums;
}
li strong {
  color: var(--text);
  font-weight: 600;
}
.track,
.track span {
  display: block;
  height: 0.45rem;
  background: var(--sunken);
  border-radius: var(--radius);
}
.track span {
  background: var(--accent);
}
@container (width < 49rem) {
  .content {
    grid-template-columns: minmax(0, 1fr);
    gap: 1rem;
  }
  li button {
    min-height: 2.5rem;
  }
}
@container (width < 30rem) {
  .layers {
    width: 100%;
  }
  .tools {
    gap: 0.25rem;
  }
  .summary {
    width: 100%;
    justify-content: space-between;
  }
  .layers button {
    flex: 1;
    padding-inline: 0.25rem;
    font-size: 0.8125rem;
  }
}
@media (pointer: coarse) {
  .layers button,
  li button {
    min-height: 2.75rem;
  }
}
</style>
