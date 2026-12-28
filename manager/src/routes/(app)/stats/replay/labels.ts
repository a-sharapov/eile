import { currentLanguage, t } from '#lib/i18n.ts';
import { icons } from '#lib/icons.ts';
import type { Layout } from '#lib/replay.ts';

export var layouts = ['desktop', 'tablet', 'mobile'] as const;

export var pageName = (path: string): string =>
  path === '/' ? t('settings.home') : path;

export var screenName = (layout: Layout): string =>
  t(
    (
      {
        desktop: 'stats.deviceDesktop',
        tablet: 'stats.deviceTablet',
        mobile: 'stats.deviceMobile',
      } as const
    )[layout]
  );

export var screenIcon = (layout: Layout): string =>
  ({ desktop: icons.monitor, tablet: icons.tablet, mobile: icons.smartphone })[
    layout
  ];

export var when = (ms: number, timeZone: string): string =>
  new Date(ms).toLocaleString(currentLanguage(), {
    timeZone,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
