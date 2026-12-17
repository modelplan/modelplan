// SPDX-License-Identifier: MIT
import type { WireCockpitData } from '../generated/wire.js';
import type { CockpitView, PageAction } from './bridge.js';
import type { PluginReports } from './plugin-host.js';
import { expireSessionActivity } from './session-activity.js';

export interface DeckModel {
  /** The admitted display with session activity projected at the given time. */
  readonly data: WireCockpitData;
  /** The original delivery, retained for deadline and appearance redraws. */
  readonly received: WireCockpitData;
  readonly now: number;
}

export function deckModel(received: WireCockpitData, now: number): DeckModel {
  return { data: expireSessionActivity(received, now), received, now };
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

export interface CockpitSkin {
  mount(root: HTMLElement, actions: CockpitActions): {
    readonly view: Omit<CockpitView, 'render'>;
    dispose(): void;
  };
  render(model: DeckModel): void;
  geometry(): CockpitGeometry;
  /** Selectors resolved against the mounted skin when a target is needed. */
  readonly tourTargets: Readonly<Record<string, readonly string[]>>;
  readonly visualScenes: readonly string[];
}
