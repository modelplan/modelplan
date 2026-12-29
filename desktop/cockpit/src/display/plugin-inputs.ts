// SPDX-License-Identifier: MIT
import type { WireCockpitData } from '../../generated/wire.js';
import { calendarFromCockpit, type CalendarData } from '../calendar-data.js';
import type { ResourceState } from '../resource-plugin.js';

/** Only the calendar uses admitted display facts. Resource samples come separately from the host. */
export interface PluginDisplayInputs {
  readonly calendar: CalendarData;
  readonly resources: ResourceState | null;
  readonly none: null;
}

export type PluginInputKind = keyof PluginDisplayInputs;

export function pluginInputs(data: WireCockpitData, now: number): PluginDisplayInputs {
  return { calendar: calendarFromCockpit(data, now), resources: null, none: null };
}
