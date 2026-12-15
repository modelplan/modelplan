// SPDX-License-Identifier: MIT
// Generated from schema/te-hardware/v1/hardware.schema.json. Do not edit.
// Schema SHA-256: 40041483de049c0b20b6a57ee5f4c19a4da8fee3dfd4677702ec9a46f020fb2d

export type HardwareTier = "L" | "M" | "H" | "XH" | "MAX";

export type HardwareCancelReason = "pointerCancel" | "lostCapture" | "windowResignedKey" | "formChanged" | "systemSleep" | "controlRemoved" | "controlDisabled" | "escape" | "slidOff" | "travelled" | "releasedOutside" | "disabled" | "objectChanged" | "wrongButton" | "superseded";

export type HardwareDragMode = "rim" | "capCentre";

export type HardwareDragPhase = "began" | "changed" | "ended" | "cancelled";

export type HardwareScrollSource = "wheel" | "trackpad";

export type HardwareHoldPhase = "started" | "ended";

export type HardwareStepDirection = "increase" | "decrease";

export type HardwareSliderPhase = "detentCrossed" | "committed";

export type HardwareModifier = "meta" | "shift" | "control" | "alt";

export type HardwareFocusDirection = "next" | "prev";

export type HardwareLampState = "off" | "white" | "orange";

export interface HardwareCommit {
  readonly kind: "commit";
  readonly partId: string;
  readonly pointerGen: number;
}

export interface HardwareCancel {
  readonly kind: "cancel";
  readonly partId: string;
  readonly pointerGen: number;
  readonly reason: HardwareCancelReason;
}

export interface HardwareKnobStep {
  readonly kind: "knobStep";
  readonly partId: string;
  readonly tier: HardwareTier;
}

export interface HardwareKnobDrag {
  readonly kind: "knobDrag";
  readonly partId: string;
  readonly pointerGen: number;
  readonly mode: HardwareDragMode;
  readonly phase: HardwareDragPhase;
  readonly tier?: HardwareTier;
}

export interface HardwareKnobScroll {
  readonly kind: "knobScroll";
  readonly partId: string;
  readonly source: HardwareScrollSource;
  readonly tier: HardwareTier;
}

export interface HardwareKnobHold {
  readonly kind: "knobHold";
  readonly partId: string;
  readonly phase: HardwareHoldPhase;
}

export interface HardwareKnobPreviewExit {
  readonly kind: "knobPreviewExit";
  readonly partId: string;
}

export interface HardwareKnobEndStop {
  readonly kind: "knobEndStop";
  readonly partId: string;
  readonly direction: HardwareStepDirection;
}

export interface HardwareSlider {
  readonly kind: "slider";
  readonly partId: string;
  readonly phase: HardwareSliderPhase;
  readonly position: number;
}

export interface HardwareKey {
  readonly kind: "key";
  readonly key: string;
  readonly code: string;
  readonly modifiers: ReadonlyArray<HardwareModifier>;
  readonly isRepeat: boolean;
}

export interface HardwareFocusChanged {
  readonly kind: "focusChanged";
  readonly partId?: string;
}

export type HardwareInputEvent = HardwareCommit | HardwareCancel | HardwareKnobStep | HardwareKnobDrag | HardwareKnobScroll | HardwareKnobHold | HardwareKnobPreviewExit | HardwareKnobEndStop | HardwareSlider | HardwareKey | HardwareFocusChanged;

export interface HardwareFocusExit {
  readonly kind: "focusExit";
  readonly partId: string;
  readonly direction: HardwareFocusDirection;
}

export interface HardwareFocusRequest {
  readonly kind: "focusRequest";
  readonly partId: string;
}

export type HardwareFocus = HardwareFocusExit | HardwareFocusRequest;

export interface HardwareLamp {
  readonly partId: string;
  readonly state: HardwareLampState;
  readonly breathing?: boolean;
}

export interface HardwareDisabledPart {
  readonly partId: string;
  readonly reason: string;
}

export interface HardwareInput {
  readonly context: string;
  readonly viewRevision: number;
  readonly event: HardwareInputEvent;
}

export interface HardwareFrame {
  readonly context: string;
  readonly viewRevision: number;
  readonly lamps: ReadonlyArray<HardwareLamp>;
  readonly disabled: ReadonlyArray<HardwareDisabledPart>;
  readonly currentTier?: HardwareTier;
  readonly previewTier?: HardwareTier;
  readonly sliderPosition?: number;
  readonly a11ySummary: string;
  readonly focus?: HardwareFocus;
}
