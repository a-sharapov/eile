<script lang="ts">
import { resolve } from '$app/paths';
import { page } from '$app/state';
import { api } from '#lib/api.ts';
import { ask } from '#lib/dialog.svelte.ts';
import { t, tn } from '#lib/i18n.ts';
import { icons } from '#lib/icons.ts';
import { defineLoad } from '#lib/loading.svelte.ts';
import { failed, notify } from '#lib/notices.svelte.ts';
import type { StatsSettings } from '#lib/types.ts';
import LoadState from '#lib/ui/LoadState.svelte';

let settings = $state<StatsSettings | null>(null);
// Ссылки-цели правятся текстом, по одной в строке: список собирается при сохранении.
let links = $state('');
let busy = $state(false);
let clearing = $state(false);
let recorded = $state(false);

const accept = (next: StatsSettings): void => (
  (settings = next),
  (recorded = next.replay),
  void (links = next.goalLinks.join('\n'))
);

const loading = defineLoad(() => api.get<StatsSettings>('/stats/settings').then(accept));
$effect(() => void loading.retry());

// Секция появляется только после ответа API, когда навигация уже закончилась.
$effect(() => {
  if (loading.state.ready && page.url.hash === '#replay') {
    const frame = requestAnimationFrame(() =>
      document.getElementById('replay')?.scrollIntoView({ block: 'start' })
    );
    return () => cancelAnimationFrame(frame);
  }
});

// Пояса — из браузера: тот же список IANA, что у сервера.
const _ZONES = Intl.supportedValuesOf('timeZone');

const _RETENTION = [0, 90, 180, 365, 730, 1825];

const save = (event: SubmitEvent) => (
  event.preventDefault(),
  busy ||
    !settings ||
    ((busy = true),
    api
      .send<StatsSettings>('PUT', '/stats/settings', {
        ...settings,
        replayDays: Number(settings.replayDays),
        replaySample: Number(settings.replaySample),
        retentionDays: Number(settings.retentionDays),
        goalLinks: links
          .split('\n')
          .map((_) => _.trim())
          .filter(Boolean),
      })
      .then((_) => (accept(_), notify(t('statsSettings.saved'))))
      .then(undefined, failed)
      .finally(() => (busy = false)))
);

const clearReplays = () =>
  ask({
    title: t('replay.clearTitle'),
    body: t('replay.clearBody'),
    confirm: t('replay.clear'),
    tone: 'danger',
  }).then(
    (yes) =>
      void (
        yes &&
        !clearing &&
        ((clearing = true),
        api
          .send('DELETE', '/stats/replay')
          .then(() => notify(t('replay.cleared')), failed)
          .finally(() => (clearing = false)))
      )
  );

// Образец для политики конфиденциальности сайта: о самом счёте Eile, на языках сайтов, а не менеджера.
const _PRIVACY = [
  {
    language: 'Deutsch',
    text: 'Um zu sehen, wie unsere Website genutzt wird, zählt unser Server die Seitenaufrufe selbst, ohne Cookies und ohne Dienste Dritter. Dafür wird auf Ihrem Endgerät nichts gespeichert und nichts ausgelesen. Aus Ihrer IP-Adresse und der Browserkennung (User-Agent), die Ihr Browser bei jedem Seitenaufruf ohnehin übermittelt, bildet der Server zusammen mit einem täglich neu erzeugten Zufallswert einen gekürzten Hashwert; die IP-Adresse selbst wird dafür nicht gespeichert. Der Zufallswert liegt nur im Arbeitsspeicher und wird um Mitternacht verworfen, die Hashwerte des Tages werden gelöscht. Dauerhaft bleiben nur zusammengefasste Zahlen pro Tag: aufgerufene Seiten, die Domain der Website, von der Sie gekommen sind, Kampagnenparameter (utm_*), die Einstiegsseite, die Geräteklasse (Smartphone, Tablet, Desktop) und die Sprache. Ebenfalls nur als Zahl erfassen wir, ob ein Formular abgeschickt oder ein Weiterleitungslink unserer Website genutzt wurde. Wir können diese Daten nicht Ihrer Person zuordnen und Sie an späteren Tagen nicht wiedererkennen. Rechtsgrundlage ist unser berechtigtes Interesse an einer datensparsamen Reichweitenmessung (Art. 6 Abs. 1 lit. f DSGVO).',
    beacon:
      'Klicks auf ausgewählte Links meldet ein kleines Skript ohne Cookies an unseren Server; übermittelt wird nur, welcher dieser Links angeklickt wurde.',
  },
  {
    language: 'English',
    text: 'To see how our website is used, our server counts page views itself, without cookies and without third-party services. Nothing is stored on or read from your device for this. From your IP address and the browser identifier (user agent) that your browser sends with every page request anyway, the server forms a shortened hash together with a random value created anew every day; the IP address itself is not stored. The random value is kept only in memory and is discarded at midnight, and that day’s hashes are deleted. What remains are summed-up numbers per day: pages viewed, the domain of the website you came from, campaign parameters (utm_*), the entry page, the device class (phone, tablet, desktop) and the language. Whether a form was sent or a redirect link of our website was used is also recorded only as a number. We cannot link this data to you or recognise you on later days. The legal basis is our legitimate interest in privacy-friendly audience measurement (Art. 6(1)(f) GDPR).',
    beacon:
      'Clicks on selected links are reported to our server by a small script without cookies; it sends only which of these links was clicked.',
  },
];

const copy = (text: string) =>
  navigator.clipboard.writeText(text).then(() => notify(t('common.copied')), failed);
</script>

<LoadState load={loading}>
  {#if settings}
    <form novalidate onsubmit={save}>
      <section class="form-section">
        <header>
          <h2>{t('statsSettings.title')}</h2>
          <p>{t('statsSettings.intro')}</p>
        </header>
        <div class="fields">
          <label class="option">
            <input type="checkbox" bind:checked={settings.enabled} />
            <span
              ><strong>{t('statsSettings.enabled')}</strong><small class="help"
                >{t('statsSettings.enabledHint')}</small
              ></span
            >
          </label>
          <div class="fields-2">
            <label>
              {t('statsSettings.timeZone')}
              <input
                class="code"
                list="stats-zones"
                bind:value={settings.timeZone}
                placeholder={Intl.DateTimeFormat().resolvedOptions().timeZone}
                spellcheck="false"
                autocomplete="off"
              />
              <datalist id="stats-zones">
                {#each _ZONES as zone (zone)}<option value={zone}></option>{/each}
              </datalist>
              <small>{t('statsSettings.timeZoneHint')}</small>
            </label>
            <label>
              {t('statsSettings.retention')}
              <select bind:value={settings.retentionDays}>
                {#each _RETENTION as days (days)}<option value={days}
                    >{days === 0
                      ? t('statsSettings.retentionForever')
                      : tn('statsSettings.retentionDays', days)}</option
                  >{/each}
              </select>
              <small>{t('statsSettings.retentionHint')}</small>
            </label>
          </div>
        </div>
      </section>
      <section class="form-section">
        <header>
          <h2>{t('statsSettings.goalsTitle')}</h2>
          <p>{t('statsSettings.goalsIntro')}</p>
        </header>
        <div class="fields">
          <label class="option">
            <input type="checkbox" bind:checked={settings.beacon} />
            <span
              ><strong>{t('statsSettings.beacon')}</strong><small class="help"
                >{t('statsSettings.beaconHint')}</small
              ></span
            >
          </label>
          <label>
            {t('statsSettings.links')}
            <textarea
              class="code"
              rows="4"
              bind:value={links}
              placeholder="https://app.example.com/signup"
              spellcheck="false"></textarea>
            <small>{t('statsSettings.linksHint')}</small>
          </label>
        </div>
      </section>
      <section class="form-section" id="replay">
        <header>
          <h2>{t('replay.title')}</h2>
          <p>{t('replay.settingsIntro')}</p>
          <a href={`${resolve('/(app)/help')}#analytics-replay`}>{t('replay.guide')}</a>
        </header>
        <div class="fields">
          <label class="option">
            <input type="checkbox" disabled={!settings.enabled} bind:checked={settings.replay} />
            <span
              ><strong>{t('replay.enable')}</strong><small class="help"
                >{t(settings.enabled ? 'replay.enableHint' : 'replay.needsStats')}</small
              ></span
            >
          </label>
          {#if settings.replay}
            <div class="fields-2">
              <label>
                {t('replay.sample')}
                <input
                  type="number"
                  inputmode="numeric"
                  min="1"
                  max="100"
                  step="1"
                  bind:value={settings.replaySample}
                />
                <small>{t('replay.sampleHint')}</small>
              </label>
              <label>
                {t('replay.retention')}
                <input
                  type="number"
                  inputmode="numeric"
                  min="1"
                  max="30"
                  step="1"
                  bind:value={settings.replayDays}
                />
                <small>{t('replay.retentionHint')}</small>
              </label>
            </div>
            <label class="option">
              <input type="checkbox" bind:checked={settings.replayConsent} />
              <span
                ><strong>{t('replay.consent')}</strong><small class="help"
                  >{t('replay.consentHint')}</small
                ></span
              >
            </label>
          {/if}
          <div class="row">
            <a class="button ghost" href={resolve('/(app)/stats/replay')}
              >{@html icons.click}{t('replay.open')}</a
            >
            <button
              type="button"
              class="button ghost danger"
              disabled={clearing}
              onclick={clearReplays}>{@html icons.trash}{t('replay.clear')}</button
            >
          </div>
        </div>
      </section>
      <section class="form-section">
        <div class="fields save">
          <div class="row">
            <button class="button primary" aria-disabled={busy}>{t('statsSettings.save')}</button>
            <a class="button ghost" href={resolve('/(app)/stats')}
              >{@html icons.chart}{t('statsSettings.view')}</a
            >
          </div>
        </div>
      </section>
    </form>
    <section class="form-section">
      <header>
        <h2>{t('statsSettings.privacyTitle')}</h2>
        {#if !settings.replay && !recorded}<p>{t('statsSettings.privacyIntro')}</p>{/if}
      </header>
      <div class="fields">
        {#if settings.replay || recorded}
          <p class="sample">{t('replay.privacy')}</p>
        {:else}
          {#each _PRIVACY as sample (sample.language)}
            <details class="sample">
              <summary>{sample.language}</summary>
              <p>{sample.text}</p>
              {#if settings.beacon}<p>{sample.beacon}</p>{/if}
              <button
                type="button"
                class="button ghost"
                onclick={() =>
                  copy(settings?.beacon ? `${sample.text} ${sample.beacon}` : sample.text)}
                >{@html icons.copy}{t('common.copy')}</button
              >
            </details>
          {/each}
        {/if}
      </div>
    </section>
  {/if}
</LoadState>

<style>
form {
  display: contents;
}

.save {
  grid-column: -2 / -1;
}

#replay {
  scroll-margin-top: 5rem;
}

header a,
p.sample {
  font-size: 0.875rem;
}

.row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.sample {
  padding: 0.75rem 1rem;
  border: 0.0625rem solid var(--line);
  border-radius: var(--radius-l);
  background: var(--surface);
}

.sample summary {
  font-size: 0.875rem;
  font-weight: 600;
  cursor: pointer;
}

.sample p {
  margin: 0.75rem 0;
  font-size: 0.875rem;
  line-height: 1.55;
  text-wrap: pretty;
}
</style>
