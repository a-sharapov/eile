<script lang="ts">
import { api } from '#lib/api.ts';
import { ask } from '#lib/dialog.svelte.ts';
import { t } from '#lib/i18n.ts';
import { icons } from '#lib/icons.ts';
import { defineLoad } from '#lib/loading.svelte.ts';
import { failed, notify } from '#lib/notices.svelte.ts';
import type { Recording } from '#lib/replay.ts';
import { can } from '#lib/session.svelte.ts';
import LoadState from '#lib/ui/LoadState.svelte';
import { setQuery } from '../query.ts';
import Playback from './Playback.svelte';

let { visit }: { visit: string } = $props();
const url = $derived(`/stats/replay/visits/${/^[0-9a-f]{24}$/.test(visit) ? visit : 'unknown'}`);
let recording = $state.raw<Recording | null>(null);
let playing = $state(true);
const loading = defineLoad(() => api.get<Recording>(url).then((_) => (recording = _)));
$effect(() => void loading.retry());

const remove = () => (
  (playing = false),
  ask({
    title: t('replay.deleteTitle'),
    body: t('replay.deleteBody'),
    confirm: t('replay.delete'),
    tone: 'danger',
  }).then(
    (yes) =>
      void (
        yes &&
        api
          .send('DELETE', url)
          .then(() => (notify(t('replay.deleted')), setQuery({ visit: null, offset: null })))
          .then(undefined, failed)
      )
  )
);
</script>

<LoadState load={loading}>
  {#if recording}
    <Playback {recording} bind:playing />
    <div class="foot">
      <p>{t('replay.currentVersion')}</p>
      {#if can('analytics.edit')}
        <button class="button ghost danger" type="button" onclick={remove}
          >{@html icons.trash}{t('replay.delete')}</button
        >
      {/if}
    </div>
  {/if}
</LoadState>

<style>
.foot {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
  margin-top: 1rem;
  color: var(--muted);
  font-size: 0.8125rem;
}
p {
  margin: 0;
  max-width: 68ch;
}
</style>
