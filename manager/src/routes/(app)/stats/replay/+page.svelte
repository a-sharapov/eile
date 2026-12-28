<script lang="ts">
import { resolve } from '$app/paths';
import { page } from '$app/state';
import { t } from '#lib/i18n.ts';
import { icons } from '#lib/icons.ts';
import { can } from '#lib/session.svelte.ts';
import PageHeader from '#lib/ui/PageHeader.svelte';
import Tabs from '#lib/ui/Tabs.svelte';
import { setQuery, withQuery } from '../query.ts';
import StatsTabs from '../StatsTabs.svelte';
import Player from './Player.svelte';
import Report from './Report.svelte';

let round = $state(0);
const visit = $derived(page.url.searchParams.get('visit'));
let tab = $derived(page.url.searchParams.get('tab') === 'map' ? 'map' : 'visits');
const pick = (next: string) => (
  (tab = next),
  void setQuery({ tab: next === 'map' ? next : null, offset: null })
);
const settings = `${resolve('/(app)/settings')}?tab=stats#replay`;
</script>

<svelte:head
  ><title
    >{t(visit ? 'replay.recording' : 'replay.title')} — {t('stats.title')} — {t('app.name')}</title
  ></svelte:head
>

{#snippet actions()}
  {#if visit}
    <a class="button" href={withQuery({ visit: null, tab: null }).href}
      >{@html icons.chevronLeft}{t('replay.back')}</a
    >
  {:else}
    {#if can('site.edit')}
      <a class="button ghost" href={settings}>{@html icons.settings}{t('stats.settings')}</a>
    {/if}
    <button
      type="button"
      class="button refresh"
      title={t('stats.refresh')}
      aria-label={t('stats.refresh')}
      onclick={() => (round += 1)}>{@html icons.refresh}<span>{t('stats.refresh')}</span></button
    >
  {/if}
{/snippet}

{#snippet visits()}
  {#if tab === 'visits'}<Report {settings} map={false} />{/if}
{/snippet}
{#snippet heat()}
  {#if tab === 'map'}<Report {settings} map />{/if}
{/snippet}

<PageHeader title={t(visit ? 'replay.recording' : 'replay.title')} {actions} />
{#if visit}
  {#key visit}<Player {visit} />{/key}
{:else}
  <StatsTabs />
  {#key round}
    <Tabs
      label={t('replay.mode')}
      bind:current={() => tab, pick}
      tabs={[
        { id: 'visits', label: t('replay.visits'), content: visits },
        { id: 'map', label: t('replay.map'), content: heat },
      ]}
    />
  {/key}
{/if}

<style>
@container page-bar (width < 26rem) {
  .refresh {
    padding-inline: 0.75rem;
  }
  .refresh span {
    display: none;
  }
}
</style>
