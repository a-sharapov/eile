<script lang="ts">
import { page } from '$app/state';
import { untrack } from 'svelte';
import { api } from '#lib/api.ts';
import { t, tn } from '#lib/i18n.ts';
import { icons } from '#lib/icons.ts';
import { describeLoad } from '#lib/notices.svelte.ts';
import type { ReplayReport } from '#lib/replay.ts';
import { can } from '#lib/session.svelte.ts';
import EdgeState from '#lib/ui/EdgeState.svelte';
import LoadState from '#lib/ui/LoadState.svelte';
import { type QueryPatch, setQuery, withQuery } from '../query.ts';
import { layouts, pageName, screenName } from './labels.ts';
import MapView from './MapView.svelte';
import Visits from './Visits.svelte';

let { map, settings }: { map: boolean; settings: string } = $props();

const params = $derived(page.url.searchParams);
const period = $derived(params.has('from') ? 'custom' : params.get('days') || '7');
let custom = $derived(period === 'custom');
const filter = (patch: QueryPatch) => setQuery({ ...patch, offset: null });
const reset = () => filter({ days: null, from: null, to: null, path: null, layout: null });

const changePeriod = (days: string) => (
  (custom = days === 'custom'),
  void (!custom && filter({ days, from: null, to: null }))
);
const apply = (event: SubmitEvent & { currentTarget: HTMLFormElement }) => {
  event.preventDefault();
  const values = new FormData(event.currentTarget);
  const { 0: from, 1: to } = [String(values.get('from')), String(values.get('to'))].toSorted();
  void filter({ days: null, from: from!, to: to! });
};

let report = $state.raw<ReplayReport | null>(null);
let busy = $state(false);
const status = $state({ ready: false, error: null as string | null });

// Ответ на более ранний запрос не подменит новые фильтры.
let serial = 0;
const query = $derived(page.url.search);
const retry = () => {
  const request = ++serial;
  busy = true;
  status.error = null;
  return api
    .get<ReplayReport>(`/stats/replay${query}`)
    .then(
      (_) => void (request === serial && ((report = _), (status.ready = true))),
      (error) => void (request === serial && (status.error = describeLoad(error)))
    )
    .finally(() => void (request === serial && (busy = false)));
};
$effect(() => void ((_: string) => untrack(retry))(query));

const paths = $derived([...new Set(report?.paths.map((_) => _.path) ?? [])]);
const selected = $derived(
  report?.path ||
    (map
      ? (report?.paths.find((_) => !report?.layout || _.layout === report.layout)?.path ?? paths[0])
      : '') ||
    ''
);
const choices = $derived(report?.paths.filter((_) => _.path === selected) ?? []);
const layout = $derived(report?.layout || (map ? choices[0]?.layout : '') || '');

const choosePath = (path: string) =>
  filter({
    path,
    layout:
      map && !report?.paths.some((_) => _.path === path && _.layout === layout) ? null : layout,
  });
const heatQuery = $derived(
  new URLSearchParams({
    from: report?.from ?? '',
    to: report?.to ?? '',
    path: selected,
    layout,
  }).toString()
);
const filtered = $derived(!!(report?.path || report?.layout || report?.offset));
</script>

{#snippet setup()}
  {#if can('site.edit')}
    <a class="button primary" href={settings}>{@html icons.settings}{t('stats.settings')}</a>
  {/if}
{/snippet}

{#snippet clear()}
  <button type="button" class="button" onclick={reset}>{t('replay.reset')}</button>
{/snippet}

{#if status.error}{@render clear()}{/if}
<LoadState load={{ state: status, retry }}>
  {#if report}
    {#if !report.enabled && !report.paths.length && report.days <= 7 && !filtered && !params.has('from') && !params.has('days')}
      <EdgeState
        kind="missing"
        heading="h2"
        title={t('replay.offTitle')}
        text={t('replay.offText')}
        actions={setup}
      />
    {:else}
      <div class="report" aria-busy={busy}>
        <div class="filters">
          <label>
            {t('stats.period')}
            <select
              value={custom ? 'custom' : period}
              onchange={(e) => changePeriod(e.currentTarget.value)}
            >
              <option value="1">{t('replay.today')}</option>
              <option value="7">{t('stats.days7')}</option>
              <option value="30">{t('stats.days30')}</option>
              <option value="custom">{t('stats.custom')}</option>
            </select>
          </label>
          <label class="page-filter">
            {t('stats.page')}
            <select
              value={selected}
              disabled={map && !paths.length && !selected}
              onchange={(e) => choosePath(e.currentTarget.value)}
            >
              {#if !map}<option value="">{t('replay.allPages')}</option>{/if}
              {#if selected && !paths.includes(selected)}<option value={selected}
                  >{pageName(selected)}</option
                >{/if}
              {#each paths as path (path)}<option value={path}>{pageName(path)}</option>{/each}
            </select>
          </label>
          <label title={t('replay.screenSize')}>
            {t('replay.layout')}
            <select
              value={layout}
              disabled={map && !choices.length}
              onchange={(e) => filter({ layout: e.currentTarget.value, path: selected })}
            >
              {#if !map}<option value="">{t('replay.allLayouts')}</option>{/if}
              {#each layouts as size (size)}
                <option value={size} disabled={map && !choices.some((_) => _.layout === size)}
                  >{screenName(size)}</option
                >
              {/each}
            </select>
          </label>
        </div>
        {#if custom}
          <form onsubmit={apply}>
            <label
              >{t('stats.from')}<input
                type="date"
                name="from"
                required
                value={report.from}
                max={report.today}
              /></label
            >
            <label
              >{t('stats.to')}<input
                type="date"
                name="to"
                required
                value={report.to}
                max={report.today}
              /></label
            >
            <button type="submit" class="button">{t('stats.show')}</button>
          </form>
        {/if}
        <p class="meta">
          {#if !report.enabled}<strong>{t('replay.paused')}</strong>{/if}
          {t('replay.status', {
            sample: report.sample,
            period: tn('statsSettings.retentionDays', report.days),
            zone: report.timeZone,
          })}
          {#if report.enabled && report.consent}{t('replay.waiting')}{/if}
        </p>
        {#if !report.paths.length}
          <EdgeState
            kind="missing"
            heading="h2"
            title={t(report.enabled ? 'replay.empty' : 'replay.offTitle')}
            text={t(report.enabled ? 'replay.emptyHint' : 'replay.offText')}
            actions={!report.enabled ? setup : filtered || params.has('from') ? clear : undefined}
          />
        {:else if map && choices.some((_) => _.layout === layout)}
          {#key heatQuery}
            <MapView
              query={heatQuery}
              visits={withQuery({ tab: null, layout, path: selected, offset: null }).href}
            />
          {/key}
        {:else if !map && report.visits.length}
          <Visits {report} />
        {:else}
          <EdgeState
            kind="missing"
            heading="h2"
            title={t('replay.noMatch')}
            text={t('replay.noMatchHint')}
            actions={clear}
          />
        {/if}
      </div>
    {/if}
  {/if}
</LoadState>

<style>
.report {
  container-type: inline-size;
  min-width: 0;
}
.filters,
form {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  align-items: end;
  margin-bottom: 0.875rem;
}
label {
  min-width: 0;
  flex: 1 1 9rem;
}
.page-filter {
  flex-grow: 3;
}
select,
input {
  width: 100%;
  min-width: 0;
  text-overflow: ellipsis;
}
form {
  max-width: 33rem;
}
.meta {
  font-size: 0.8125rem;
  color: var(--muted);
  margin: 0 0 1.25rem;
  line-height: 1.5;
}
@container (width < 32rem) {
  .page-filter {
    order: 1;
    flex-basis: 100%;
  }
  label {
    flex-basis: 8rem;
  }
}
</style>
