<script lang="ts">
import { t } from '#lib/i18n.ts';
import { icons } from '#lib/icons.ts';
import { failed } from '#lib/notices.svelte.ts';

let { target }: { target: HTMLElement | undefined } = $props();
let full = $state(false);
const label = $derived(t(full ? 'replay.minimize' : 'replay.maximize'));
const update = () => (full = document.fullscreenElement === target);
const toggle = () =>
  (full ? document.exitFullscreen() : target?.requestFullscreen())?.then(undefined, failed);

$effect(() => {
  document.addEventListener('fullscreenchange', update);
  return () => document.removeEventListener('fullscreenchange', update);
});
</script>

{#if target && document.fullscreenEnabled}
  <button
    type="button"
    class="button ghost icon fullscreen"
    onclick={toggle}
    title={label}
    aria-label={label}>{@html full ? icons.minimize : icons.maximize}</button
  >
{/if}

<style>
@media (pointer: coarse) {
  .fullscreen {
    min-width: 2.75rem;
    min-height: 2.75rem;
  }
}
</style>
