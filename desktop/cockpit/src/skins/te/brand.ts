// SPDX-License-Identifier: MIT
import { providerMarkFile } from '../../provider-marks.js';
import { escapeHTML as html } from './tape.js';

const initials = (name: string) => name.slice(0, 2);

// The initials are for a name the provider table does not declare, never for a provider (#2987).
/** The same mark for the native shell: the artwork's name without its variant, or the initials. */
export const brandLegend = (id: string, name: string): { icon?: string; detail?: string } => {
  const icon = providerMarkFile(id)?.replace(/(-white)?\.\w+$/, ''), detail = initials(name);
  return icon ? { icon } : detail ? { detail } : {};
};

export const brand = (id: string, name: string) => {
  const file = providerMarkFile(id);
  return file ? `<img class="te-vendor" alt="" src="assets/brands/${file}">` :
    `<span class="te-vendor" aria-hidden="true">${html(initials(name))}</span>`;
};
