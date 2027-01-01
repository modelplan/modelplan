// SPDX-License-Identifier: MIT
import { providerMarkFile, providerMarkInk } from '../../provider-marks.js';
import { teProviderMonogram } from '../../../generated/catalogue.js';
import { teParams } from '../../../generated/te-params.js';
import { labelCanvas, labelFont } from './label.js';
import { escapeHTML as html } from './tape.js';

// Match DockVendorFallback.mark, ignoring the duplicate-account suffix.
function initials(name: string) {
  if (!name) return '';
  const letters = [...(name.split(' · ')[0] ?? name)].filter(c => /[\p{L}\p{N}]/u.test(c)).slice(0, 2);
  return teProviderMonogram(globalThis.document?.documentElement.lang || 'en', {
    initial: letters[0]?.toUpperCase() ?? '?', second: letters[1] ?? '',
  });
}

// Measure the actual drawing in a square, including the transparent margins of object-fit:contain.
// The same ink-area rule and limits apply to the native marks. A wide wordmark can use the gaps
// on either side of the slot. Dense marks keep a minimum span for legibility.
const placements = new Map<string, { scale: number; x: number; y: number }>();
function measure(mark: HTMLImageElement | HTMLCanvasElement) {
  const side = 256, canvas = mark instanceof HTMLCanvasElement ? mark : document.createElement('canvas');
  canvas.width = canvas.height = side;
  const ctx = labelCanvas(canvas);
  if (!ctx) return;
  if (mark instanceof HTMLImageElement) {
    const factor = side / Math.max(mark.naturalWidth, mark.naturalHeight);
    const w = mark.naturalWidth * factor, h = mark.naturalHeight * factor;
    ctx.drawImage(mark, (side - w) / 2, (side - h) / 2, w, h);
  } else {
    ctx.font = labelFont(teParams.deckPrint.bold, side / 2, getComputedStyle(mark).fontFamily);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(mark.textContent!, side / 2, side / 2);
  }
  // A WKWebView can display an image from its resource scheme while denying
  // canvas readback. Keep the artwork in its slot and let the display finish.
  let ink;
  try {
    ink = providerMarkInk(ctx, side);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'SecurityError') return;
    throw error;
  }
  const { left, right, top, bottom, area } = ink;
  if (right <= left || bottom <= top) return { scale: 1, x: 0, y: 0 };
  const { inkArea, minimumSpan, maximumSpan, maximumWidth, wideAspect } = teParams.providerOptics;
  const width = right - left, height = bottom - top;
  const span = Math.max(width, height);
  const weight = Math.max(minimumSpan, Math.sqrt(inkArea * span * span / area));
  const widthLimit = width > height * wideAspect ? maximumWidth : maximumSpan;
  const scale = Math.min(weight / span, widthLimit / width, maximumSpan / height) * side;
  const x = (side - left - right) * scale / (2 * side);
  const y = (side - top - bottom) * scale / (2 * side);
  return { scale, x, y };
}

const pendingDisclosures = new WeakSet<HTMLDetailsElement>();

export function fitBrands(root: Element) {
  for (const slot of root.getElementsByClassName('te-vendor')) {
    const mark = slot.firstElementChild;
    if (!(mark instanceof HTMLImageElement || mark instanceof HTMLCanvasElement)) continue;
    if (mark.style.left) continue;
    const fit = () => {
      const pixels = (mark.parentElement?.offsetWidth ?? 0) * window.devicePixelRatio;
      // The disclosure can close between requesting the image and its load event.
      if (!pixels) {
        const disclosure = mark.closest('details');
        if (disclosure && !disclosure.open && !pendingDisclosures.has(disclosure)) {
          pendingDisclosures.add(disclosure);
          disclosure.addEventListener('toggle', () => {
            pendingDisclosures.delete(disclosure);
            if (disclosure.open) fitBrands(disclosure);
          }, { once: true });
        }
        return;
      }
      const key = mark instanceof HTMLImageElement ? mark.src : '';
      const placement = placements.get(key) ?? measure(mark);
      if (!placement) return;
      if (key) placements.set(key, placement);
      const { x, y } = placement;
      // Round the artwork inward at the backing scale. A centred fractional width can
      // otherwise expand to the next pixel on both edges when WebKit snaps the image.
      const scale = Math.floor(placement.scale * pixels) / pixels;
      // Give the vector its final raster size. Enlarging a 14px raster blurs the small strokes.
      mark.style.width = mark.style.height = `${scale * 100}%`;
      mark.style.left = `${(x + (1 - scale) / 2) * 100}%`;
      mark.style.top = `${(y + (1 - scale) / 2) * 100}%`;
    };
    if (mark instanceof HTMLImageElement && !mark.naturalWidth) mark.addEventListener('load', fit, { once: true });
    else fit();
  }
}

// The initials are for a name the provider table does not declare, never for a provider (#2987).
/** The same mark for the native shell: the artwork's name without its variant, or the initials. */
export const brandLegend = (id: string, name: string): { icon?: string; detail?: string } => {
  const icon = providerMarkFile(id)?.replace(/(-white)?\.\w+$/, ''), detail = initials(name);
  return icon ? { icon } : detail ? { detail } : {};
};

export const brand = (id: string, name: string) => {
  const file = providerMarkFile(id);
  return file
    ? `<span class="te-vendor" aria-hidden="true"><img alt="" src="assets/brands/${file}"></span>`
    : `<span class="te-vendor" aria-hidden="true"><canvas>${html(initials(name))}</canvas></span>`;
};
