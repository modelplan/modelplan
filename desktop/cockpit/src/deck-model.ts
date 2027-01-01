// SPDX-License-Identifier: MIT
import type { WireCockpitData } from '../generated/wire.js';
import type { CockpitView, PageAction } from './bridge.js';
import type { PluginReports } from './plugin-host.js';
import { expireSessionActivity, nextSessionActivityDeadline } from './session-activity.js';
import { projectQuota, quotaDeadline, type QuotaRow } from './display/quota.js';
import { pluginInputs, type PluginDisplayInputs } from './display/plugin-inputs.js';
import { displayPages } from './display/pages.js';
import { drawnNews, type NewsEvent } from './news-clock.js';
import { nextUsageDeadline } from './display/usage.js';
import type { CockpitRange } from './range.js';

export interface DeckModel extends ReturnType<typeof displayPages> {
  readonly now: number;
  readonly plugins: () => PluginDisplayInputs;
  readonly quota: (managed: boolean, scope: string) => ReturnType<typeof projectQuota>;
  readonly news: (at: number) => readonly NewsEvent[];
  readonly nextDeadline: (rows: QuotaRow[], usageRange?: CockpitRange) => number;
  readonly at: (instant: number) => DeckModel;
}

/** The delivery stays in the projector. A tick samples it again, including any newly expired activity. */
export function deckModel(received: WireCockpitData, now: number): DeckModel {
  const data = expireSessionActivity(received, now);
  return Object.freeze<DeckModel>({
    ...displayPages(data), now,
    plugins: () => pluginInputs(data, now),
    quota: (managed, scope) => projectQuota(data, now, managed, scope),
    news: at => drawnNews(data, at).map(({ id, status, publishedAt, expiresAt, confirmedAt, schedule }) =>
      ({ id, status, publishedAt, expiresAt, confirmedAt, schedule: schedule && { through: schedule.through } })),
    nextDeadline: (rows, usageRange = '30d') => Math.min(quotaDeadline(rows, now) ?? Infinity, nextSessionActivityDeadline(received, now),
      data.history?.coverage === 'local-history' ? nextUsageDeadline(now, usageRange) : Infinity,
      data.details?.effortComparisons ? nextUsageDeadline(now, '30d') : Infinity),
    at: instant => deckModel(received, instant),
  });
}

interface DeckSize { readonly width: number; readonly height: number }
interface DeckRect extends DeckSize { readonly x: number; readonly y: number }

export interface CockpitGeometry {
  /** CSS pixels in the open page. The host scales and positions the window. */
  readonly size: DeckSize;
  readonly titleBar: DeckRect;
  readonly anchor: { readonly x: number; readonly menuBarGap: number };
  readonly hitAreas: Readonly<Record<string, DeckRect>>;
}

export interface CockpitActions {
  readonly action: (action: PageAction, tool?: string, sources?: readonly string[]) => void;
  readonly acknowledge: (ids: string[]) => void;
  readonly acknowledgeUnread: (ids: string[]) => void;
  readonly pin: (ids: string[]) => void;
  readonly plugins: PluginReports;
}

export interface CockpitSkin<Model = DeckModel> {
  mount(root: HTMLElement, actions: CockpitActions): {
    readonly view: Omit<CockpitView, 'render'>;
    dispose(): void;
  };
  render(model: Model): void;
  geometry(): CockpitGeometry;
  /** Selectors resolved against the mounted skin when a target is needed. */
  readonly tourTargets: Readonly<Record<string, readonly string[]>>;
  readonly visualScenes: readonly string[];
}
