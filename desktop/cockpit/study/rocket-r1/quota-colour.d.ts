// SPDX-License-Identifier: MIT
export const DEFAULT_RED: number, DEFAULT_YELLOW: number;
export function effectiveRedBelow(value: unknown): number;
export function effectiveYellowBelow(value: unknown, red: number): number;
export function quotaColour(remaining: number | null, options?: {fresh?: boolean; forecast?: boolean; red?: number; yellow?: number}): 'none' | 'normal' | 'warning' | 'critical';
