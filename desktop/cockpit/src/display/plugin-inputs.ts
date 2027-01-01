// SPDX-License-Identifier: MIT
import type { WireCockpitData, WireRow } from '../../generated/wire.js';
import { calendarFromCockpit, type CalendarData } from '../calendar-data.js';
import type { ResourceState } from '../resource-plugin.js';

/** Only the calendar uses admitted display facts. Resource samples come separately from the host. */
export interface PluginDisplayInputs {
  readonly calendar: CalendarData;
  readonly resources: ResourceState | null;
  readonly none: null;
  readonly connectable: (locale: 'en' | 'zh-CN') => readonly { id: string; vendorKey: string | null; name: string; detected: boolean }[];
}

export type PluginInputKind = 'calendar' | 'resources' | 'none';

const DETECTED = new Set<WireRow['state']>(['needs_action', 'needs_consent', 'needs_keychain']);
const NOT_CONNECTED = new Set<WireRow['state']>(['off']);
const MENU_ROWS = 5;
/** '+' menu rows: tools the engine found but that have no connected account, detected ones first. */
function connectableRows(data: WireCockpitData) {
  const rows = data.projection.rows.filter(row => row.kind === 'tool' && !row.accounts.length);
  const tools = [...rows.filter(row => DETECTED.has(row.state)), ...rows.filter(row => NOT_CONNECTED.has(row.state))].slice(0, MENU_ROWS);
  return (locale: 'en' | 'zh-CN') => tools.map(row => ({
    id: row.id, vendorKey: row.vendorKey, name: locale === 'en' ? row.name.en : row.name.zh, detected: DETECTED.has(row.state),
  }));
}

export function pluginInputs(data: WireCockpitData, now: number): PluginDisplayInputs {
  return { calendar: calendarFromCockpit(data, now), resources: null, none: null, connectable: connectableRows(data) };
}
