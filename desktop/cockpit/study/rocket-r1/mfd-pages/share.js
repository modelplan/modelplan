// SPDX-License-Identifier: MIT
// b8-owner-77/78 (D515): ONE share text for the fader card and the Models page. A share is a fraction 0..1 of the window's named-model tokens
// (model-card.ts cardTotal); under half a percent reads "<1%", no usage reads "—".
export const shareLabel = share => {
  if (!Number.isFinite(share) || share <= 0) return '—';
  const p = Math.round(share * 100);
  return p < 1 ? '<1%' : p + '%';
};
