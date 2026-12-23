// SPDX-License-Identifier: MIT
/** Pass the view's names to omit unneeded snapshot dates. Omit peers when those names are unknown. */
export function shortModelName(name: string, peers?: readonly string[]): string;
export function observedModelName(published?: string | null, display?: string | null):
  { kind: 'published' | 'unlisted' | 'unknown'; name: string };
export function displayEffort<T extends { effort: string; star?: boolean; ability?: number | null; cost?: number | null }>(
  efforts: readonly T[], recommended: string): { effort: T | null; isStar: boolean };
export function comparableAcrossModels(effort?: { provisional?: boolean } | null): boolean;
export function keyEffort(model: { recommended: string; efforts: readonly { effort: string }[] }, current: string | null): string | null;
