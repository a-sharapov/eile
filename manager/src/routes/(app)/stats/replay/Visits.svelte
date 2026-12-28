<script lang="ts">
import { number, t, tn } from '#lib/i18n.ts';
import { icons } from '#lib/icons.ts';
import { elapsed, type ReplayReport } from '#lib/replay.ts';
import { setQuery, withQuery } from '../query.ts';
import { pageName, screenIcon, screenName, when } from './labels.ts';

let { report }: { report: ReplayReport } = $props();
const turn = (step: number) =>
  setQuery(
    {
      offset: String(Math.max(0, report.offset + step * report.limit)),
    },
    true
  );
</script>

<div class="visits">
  <div class="row heading" aria-hidden="true">
    <span></span><span>{t('replay.start')}</span>
    <span>{t('replay.entry')}</span><span>{t('replay.layout')}</span>
    <span class="count">{t('stats.pages')}</span>
    <span class="count">{t('replay.clicks')}</span>
    <span class="count">{t('replay.duration')}</span>
  </div>
  <ul aria-label={t('replay.visits')}>
    {#each report.visits as visit (visit.visit)}
      {@const date = when(visit.started, report.timeZone)}
      <li>
        <a class="row" href={withQuery({ visit: visit.visit }).href}>
          <span class="play">{@html icons.play}</span>
          <time datetime={new Date(visit.started).toISOString()}
            ><span class="sr-only">{t('replay.play')} · </span>{date}</time
          >
          <span class="path code" title={visit.path}>{pageName(visit.path)}</span>
          <span class="screen" title={screenName(visit.layout)}
            >{@html screenIcon(visit.layout)}<span>{screenName(visit.layout)}</span></span
          >
          <span class="count pages"
            ><span aria-hidden="true">{number(visit.pages)}</span><span class="sr-only"
              >{tn('replay.pageCount', visit.pages)}</span
            ></span
          >
          <span class="count clicks"
            ><span aria-hidden="true">{number(visit.clicks)}</span><span class="sr-only"
              >{tn('replay.clickCount', visit.clicks)}</span
            ></span
          >
          <span class="count duration"
            ><span class="sr-only">{t('replay.duration')}</span> {elapsed(visit.duration)}</span
          >
          <span class="summary"
            >{tn('replay.pageCount', visit.pages)} · {tn('replay.clickCount', visit.clicks)}</span
          >
        </a>
      </li>
    {/each}
  </ul>
</div>

{#if report.offset > 0 || report.more}
  <nav aria-label={t('pager.label')}>
    <button
      class="button icon"
      type="button"
      disabled={!report.offset}
      aria-label={t('pager.prev')}
      onclick={() => turn(-1)}>{@html icons.chevronLeft}</button
    >
    <span>{number(report.offset + 1)}–{number(report.offset + report.visits.length)}</span>
    <button
      class="button icon"
      type="button"
      disabled={!report.more}
      aria-label={t('pager.next')}
      onclick={() => turn(1)}>{@html icons.chevron}</button
    >
  </nav>
{/if}

<style>
.visits {
  container-type: inline-size;
  border: 0.0625rem solid var(--line);
  border-radius: var(--radius-l);
  overflow: clip;
  font-variant-numeric: tabular-nums;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
.row {
  display: grid;
  grid-template-columns: 2rem 11rem minmax(0, 1fr) 8rem 5rem 5rem 4rem;
  gap: 0.75rem;
  align-items: center;
  padding: 0.75rem 1rem;
  color: var(--text);
  text-decoration: none;
  font-size: 0.875rem;
}
.heading {
  background: var(--sunken);
  color: var(--muted);
  font-size: 0.75rem;
  font-weight: 600;
  letter-spacing: 0.01em;
  padding-block: 0.625rem;
}
a.row {
  border-top: 0.0625rem solid var(--line);
  outline-offset: -0.15rem;
}
a:hover,
a:focus-visible {
  background: var(--hover);
}
.play {
  display: grid;
  place-items: center;
  color: var(--accent);
  background: var(--accent-soft);
  border-radius: var(--radius);
  width: 2rem;
  height: 2rem;
}
a:hover .play,
a:focus-visible .play {
  color: var(--accent-text);
  background: var(--accent);
}
.row :global(svg) {
  width: 1rem;
  height: 1rem;
  flex: none;
}
.screen {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  color: var(--muted);
  font-size: 0.8125rem;
}
time {
  font-weight: 550;
}
.path {
  font-size: 0.8125rem;
  text-overflow: ellipsis;
  white-space: nowrap;
  overflow: hidden;
}
.count {
  text-align: right;
}
.summary {
  display: none;
}
nav {
  display: flex;
  align-items: center;
  justify-content: end;
  gap: 0.875rem;
  font-size: 0.875rem;
  margin-top: 1rem;
}
@container (width < 51rem) {
  .heading {
    display: none;
  }
  li:first-child a {
    border-top: 0;
  }
  .row {
    grid-template-columns: 2rem minmax(0, 1fr) auto auto;
    grid-template-areas: 'play start screen duration' 'play path path path' '. summary summary summary';
    gap: 0.25rem 0.625rem;
  }
  .play {
    grid-area: play;
  }
  time {
    grid-area: start;
  }
  .path {
    grid-area: path;
  }
  .screen {
    grid-area: screen;
  }
  .duration {
    grid-area: duration;
  }
  .pages,
  .clicks {
    display: none;
  }
  .summary {
    display: block;
    grid-area: summary;
    font-size: 0.8125rem;
    color: var(--muted);
  }
}
@container (width < 31rem) {
  .row {
    font-size: 0.8125rem;
    padding: 0.875rem 0.625rem;
    gap: 0.35rem 0.5rem;
  }
  .screen span {
    position: absolute;
    clip-path: inset(50%);
    width: 0.0625rem;
    height: 0.0625rem;
    overflow: hidden;
  }
}
</style>
