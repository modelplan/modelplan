// SPDX-License-Identifier: MIT
// Generated from schema/te-hardware/v1/hardware.schema.json. Do not edit.
import type { Schema } from "../src/schema.js";

export type HardwareTier = "L" | "M" | "H" | "XH" | "MAX" | "UNMARKED";

export interface HardwareKnobStop {
  readonly tier?: HardwareTier;
  readonly label?: string;
  readonly angle: number;
}

export interface HardwareKnobLadder {
  readonly stops: ReadonlyArray<HardwareKnobStop>;
  readonly currentIndex?: number;
  readonly previewIndex?: number;
}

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
  readonly ladderIndex?: number;
  readonly tier: HardwareTier;
}

export interface HardwareKnobDrag {
  readonly kind: "knobDrag";
  readonly partId: string;
  readonly pointerGen: number;
  readonly mode: HardwareDragMode;
  readonly phase: HardwareDragPhase;
  readonly ladderIndex?: number;
  readonly tier?: HardwareTier;
}

export interface HardwareKnobScroll {
  readonly kind: "knobScroll";
  readonly partId: string;
  readonly source: HardwareScrollSource;
  readonly ladderIndex?: number;
  readonly tier: HardwareTier;
}

export type HardwareTapeScrollPhase = "began" | "changed" | "ended" | "momentum" | "wheel";

export interface HardwareTapeScroll {
  readonly kind: "tapeScroll";
  readonly phase: HardwareTapeScrollPhase;
  readonly x: number;
  readonly y: number;
  readonly delta: number;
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

export interface HardwareLockedKeyHint {
  readonly kind: "lockedKeyHint";
  readonly partId: string;
}

export type HardwareKnobFace = "knob" | "button";

export type HardwareLaunchDisplayState = "normal" | "preparing" | "waiting" | "three" | "two" | "one" | "skip" | "back";

export interface HardwareLaunchDisplay {
  readonly kind: "launchDisplay";
  readonly display: HardwareLaunchDisplayState;
}

export type HardwareInputEvent = HardwareCommit | HardwareCancel | HardwareKnobStep | HardwareKnobDrag | HardwareKnobScroll | HardwareTapeScroll | HardwareKnobHold | HardwareKnobPreviewExit | HardwareKnobEndStop | HardwareSlider | HardwareKey | HardwareFocusChanged | HardwareLockedKeyHint | HardwareLaunchDisplay;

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

export interface HardwareLegend {
  readonly partId: string;
  readonly text?: string;
  readonly detail?: string;
  readonly icon?: string;
  readonly recommended?: boolean;
  readonly dimmed?: boolean;
}

export interface HardwareInput {
  readonly context: string;
  readonly viewRevision: number;
  readonly event: HardwareInputEvent;
}

export interface HardwareTourRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface HardwareTour {
  readonly step: number;
  readonly rect: HardwareTourRect;
  readonly lockReason: string;
  readonly lockedParts: ReadonlyArray<string>;
}

export interface HardwareInputLock {
  readonly reason: string;
  readonly allowedParts?: ReadonlyArray<string>;
}

export interface HardwareFrame {
  readonly context: string;
  readonly viewRevision: number;
  readonly lamps: ReadonlyArray<HardwareLamp>;
  readonly disabled: ReadonlyArray<HardwareDisabledPart>;
  readonly legends?: ReadonlyArray<HardwareLegend>;
  readonly knobLadder?: HardwareKnobLadder;
  readonly currentTier?: HardwareTier;
  readonly previewTier?: HardwareTier;
  readonly recommendedTier?: HardwareTier;
  readonly fallbackTier?: HardwareTier;
  readonly knobFace?: HardwareKnobFace;
  readonly sliderPosition?: number;
  readonly sliderPreview?: number;
  readonly a11ySummary: string;
  readonly focus?: HardwareFocus;
  readonly inputLock?: HardwareInputLock;
  readonly tour?: HardwareTour;
}

export const definitions: Readonly<Record<string, Schema>> = {
  "HardwareTier": {
    "type": "string",
    "enum": [
      "L",
      "M",
      "H",
      "XH",
      "MAX",
      "UNMARKED"
    ]
  },
  "HardwareKnobStop": {
    "type": "object",
    "required": [
      "angle"
    ],
    "additionalProperties": false,
    "properties": {
      "tier": {
        "$ref": "#/$defs/HardwareTier"
      },
      "label": {
        "type": "string",
        "description": "Short display name for an unmarked stop."
      },
      "angle": {
        "type": "number",
        "description": "Drag angle in degrees, before clamping the needle to the printed scale."
      }
    }
  },
  "HardwareKnobLadder": {
    "type": "object",
    "required": [
      "stops"
    ],
    "additionalProperties": false,
    "properties": {
      "stops": {
        "type": "array",
        "minItems": 1,
        "items": {
          "$ref": "#/$defs/HardwareKnobStop"
        }
      },
      "currentIndex": {
        "type": "integer",
        "minimum": 0
      },
      "previewIndex": {
        "type": "integer",
        "minimum": 0
      }
    }
  },
  "HardwareCancelReason": {
    "type": "string",
    "enum": [
      "pointerCancel",
      "lostCapture",
      "windowResignedKey",
      "formChanged",
      "systemSleep",
      "controlRemoved",
      "controlDisabled",
      "escape",
      "slidOff",
      "travelled",
      "releasedOutside",
      "disabled",
      "objectChanged",
      "wrongButton",
      "superseded"
    ]
  },
  "HardwareDragMode": {
    "type": "string",
    "enum": [
      "rim",
      "capCentre"
    ]
  },
  "HardwareDragPhase": {
    "type": "string",
    "enum": [
      "began",
      "changed",
      "ended",
      "cancelled"
    ]
  },
  "HardwareScrollSource": {
    "type": "string",
    "enum": [
      "wheel",
      "trackpad"
    ]
  },
  "HardwareHoldPhase": {
    "type": "string",
    "enum": [
      "started",
      "ended"
    ]
  },
  "HardwareStepDirection": {
    "type": "string",
    "enum": [
      "increase",
      "decrease"
    ]
  },
  "HardwareSliderPhase": {
    "type": "string",
    "enum": [
      "detentCrossed",
      "committed"
    ]
  },
  "HardwareModifier": {
    "type": "string",
    "enum": [
      "meta",
      "shift",
      "control",
      "alt"
    ]
  },
  "HardwareFocusDirection": {
    "type": "string",
    "enum": [
      "next",
      "prev"
    ]
  },
  "HardwareLampState": {
    "type": "string",
    "enum": [
      "off",
      "white",
      "orange"
    ]
  },
  "HardwareCommit": {
    "type": "object",
    "required": [
      "kind",
      "partId",
      "pointerGen"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "commit"
      },
      "partId": {
        "type": "string",
        "minLength": 1
      },
      "pointerGen": {
        "type": "integer",
        "minimum": 0,
        "maximum": 9007199254740991
      }
    }
  },
  "HardwareCancel": {
    "type": "object",
    "required": [
      "kind",
      "partId",
      "pointerGen",
      "reason"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "cancel"
      },
      "partId": {
        "type": "string",
        "minLength": 1
      },
      "pointerGen": {
        "type": "integer",
        "minimum": 0,
        "maximum": 9007199254740991
      },
      "reason": {
        "$ref": "#/$defs/HardwareCancelReason"
      }
    }
  },
  "HardwareKnobStep": {
    "type": "object",
    "required": [
      "kind",
      "partId",
      "tier"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "knobStep"
      },
      "partId": {
        "type": "string",
        "minLength": 1
      },
      "ladderIndex": {
        "type": "integer",
        "minimum": 0,
        "description": "Zero-based stop for UNMARKED."
      },
      "tier": {
        "$ref": "#/$defs/HardwareTier"
      }
    }
  },
  "HardwareKnobDrag": {
    "type": "object",
    "required": [
      "kind",
      "partId",
      "pointerGen",
      "mode",
      "phase"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "knobDrag"
      },
      "partId": {
        "type": "string",
        "minLength": 1
      },
      "pointerGen": {
        "type": "integer",
        "minimum": 0,
        "maximum": 9007199254740991
      },
      "mode": {
        "$ref": "#/$defs/HardwareDragMode"
      },
      "phase": {
        "$ref": "#/$defs/HardwareDragPhase"
      },
      "ladderIndex": {
        "type": "integer",
        "minimum": 0,
        "description": "Zero-based stop for UNMARKED."
      },
      "tier": {
        "$ref": "#/$defs/HardwareTier"
      }
    }
  },
  "HardwareKnobScroll": {
    "type": "object",
    "required": [
      "kind",
      "partId",
      "source",
      "tier"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "knobScroll"
      },
      "partId": {
        "type": "string",
        "minLength": 1
      },
      "source": {
        "$ref": "#/$defs/HardwareScrollSource"
      },
      "ladderIndex": {
        "type": "integer",
        "minimum": 0,
        "description": "Zero-based stop for UNMARKED."
      },
      "tier": {
        "$ref": "#/$defs/HardwareTier"
      }
    }
  },
  "HardwareTapeScrollPhase": {
    "type": "string",
    "enum": [
      "began",
      "changed",
      "ended",
      "momentum",
      "wheel"
    ]
  },
  "HardwareTapeScroll": {
    "type": "object",
    "required": [
      "kind",
      "phase",
      "x",
      "y",
      "delta"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "tapeScroll"
      },
      "phase": {
        "$ref": "#/$defs/HardwareTapeScrollPhase"
      },
      "x": {
        "type": "integer"
      },
      "y": {
        "type": "integer"
      },
      "delta": {
        "type": "integer",
        "description": "Horizontal scroll in thousandths of an LCD point; positive moves towards the future."
      }
    }
  },
  "HardwareKnobHold": {
    "type": "object",
    "required": [
      "kind",
      "partId",
      "phase"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "knobHold"
      },
      "partId": {
        "type": "string",
        "minLength": 1
      },
      "phase": {
        "$ref": "#/$defs/HardwareHoldPhase"
      }
    }
  },
  "HardwareKnobPreviewExit": {
    "type": "object",
    "required": [
      "kind",
      "partId"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "knobPreviewExit"
      },
      "partId": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "HardwareKnobEndStop": {
    "type": "object",
    "required": [
      "kind",
      "partId",
      "direction"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "knobEndStop"
      },
      "partId": {
        "type": "string",
        "minLength": 1
      },
      "direction": {
        "$ref": "#/$defs/HardwareStepDirection"
      }
    }
  },
  "HardwareSlider": {
    "type": "object",
    "required": [
      "kind",
      "partId",
      "phase",
      "position"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "slider"
      },
      "partId": {
        "type": "string",
        "minLength": 1
      },
      "phase": {
        "$ref": "#/$defs/HardwareSliderPhase"
      },
      "position": {
        "type": "integer",
        "minimum": 0,
        "maximum": 2,
        "description": "Zero-based range detent: today, seven days, thirty days."
      }
    }
  },
  "HardwareKey": {
    "type": "object",
    "required": [
      "kind",
      "key",
      "code",
      "modifiers",
      "isRepeat"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "key"
      },
      "key": {
        "type": "string",
        "minLength": 1
      },
      "code": {
        "type": "string"
      },
      "modifiers": {
        "type": "array",
        "items": {
          "$ref": "#/$defs/HardwareModifier"
        }
      },
      "isRepeat": {
        "type": "boolean"
      }
    }
  },
  "HardwareFocusChanged": {
    "type": "object",
    "required": [
      "kind"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "focusChanged"
      },
      "partId": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "HardwareLockedKeyHint": {
    "type": "object",
    "required": [
      "kind",
      "partId"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "lockedKeyHint"
      },
      "partId": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "HardwareKnobFace": {
    "type": "string",
    "enum": [
      "knob",
      "button"
    ]
  },
  "HardwareLaunchDisplayState": {
    "type": "string",
    "enum": [
      "normal",
      "preparing",
      "waiting",
      "three",
      "two",
      "one",
      "skip",
      "back"
    ]
  },
  "HardwareLaunchDisplay": {
    "type": "object",
    "required": [
      "kind",
      "display"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "launchDisplay"
      },
      "display": {
        "$ref": "#/$defs/HardwareLaunchDisplayState",
        "description": "What the small display shows while the knob is the launch button; three, two and one are the countdown."
      }
    }
  },
  "HardwareInputEvent": {
    "oneOf": [
      {
        "$ref": "#/$defs/HardwareCommit"
      },
      {
        "$ref": "#/$defs/HardwareCancel"
      },
      {
        "$ref": "#/$defs/HardwareKnobStep"
      },
      {
        "$ref": "#/$defs/HardwareKnobDrag"
      },
      {
        "$ref": "#/$defs/HardwareKnobScroll"
      },
      {
        "$ref": "#/$defs/HardwareTapeScroll"
      },
      {
        "$ref": "#/$defs/HardwareKnobHold"
      },
      {
        "$ref": "#/$defs/HardwareKnobPreviewExit"
      },
      {
        "$ref": "#/$defs/HardwareKnobEndStop"
      },
      {
        "$ref": "#/$defs/HardwareSlider"
      },
      {
        "$ref": "#/$defs/HardwareKey"
      },
      {
        "$ref": "#/$defs/HardwareFocusChanged"
      },
      {
        "$ref": "#/$defs/HardwareLockedKeyHint"
      },
      {
        "$ref": "#/$defs/HardwareLaunchDisplay"
      }
    ]
  },
  "HardwareFocusExit": {
    "type": "object",
    "required": [
      "kind",
      "partId",
      "direction"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "focusExit"
      },
      "partId": {
        "type": "string",
        "minLength": 1
      },
      "direction": {
        "$ref": "#/$defs/HardwareFocusDirection"
      }
    }
  },
  "HardwareFocusRequest": {
    "type": "object",
    "required": [
      "kind",
      "partId"
    ],
    "additionalProperties": false,
    "properties": {
      "kind": {
        "const": "focusRequest"
      },
      "partId": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "HardwareFocus": {
    "oneOf": [
      {
        "$ref": "#/$defs/HardwareFocusExit"
      },
      {
        "$ref": "#/$defs/HardwareFocusRequest"
      }
    ]
  },
  "HardwareLamp": {
    "type": "object",
    "required": [
      "partId",
      "state"
    ],
    "additionalProperties": false,
    "properties": {
      "partId": {
        "type": "string",
        "minLength": 1
      },
      "state": {
        "$ref": "#/$defs/HardwareLampState"
      },
      "breathing": {
        "type": "boolean"
      }
    }
  },
  "HardwareDisabledPart": {
    "type": "object",
    "required": [
      "partId",
      "reason"
    ],
    "additionalProperties": false,
    "properties": {
      "partId": {
        "type": "string",
        "minLength": 1
      },
      "reason": {
        "type": "string",
        "minLength": 1
      }
    }
  },
  "HardwareLegend": {
    "type": "object",
    "required": [
      "partId"
    ],
    "additionalProperties": false,
    "description": "What is printed on one part, in the app language. A part without an entry is blank.",
    "properties": {
      "partId": {
        "type": "string",
        "minLength": 1
      },
      "text": {
        "type": "string",
        "minLength": 1,
        "description": "The main words. A line feed is where the page breaks a model name."
      },
      "detail": {
        "type": "string",
        "minLength": 1,
        "description": "Model key: its tier, or a dash when it is not known. More key: the count. Subscription key: the initials of a brand without artwork."
      },
      "icon": {
        "type": "string",
        "minLength": 1,
        "description": "Subscription key: antigravity, claude, copilot, cursor, deepseek, gemini, kimi, minimax, openai, opencode, qwen or zai. Other keys: alert, close, models, next, quota, usage or where."
      },
      "recommended": {
        "type": "boolean",
        "description": "The star stands before the detail."
      },
      "dimmed": {
        "type": "boolean",
        "description": "The brand of an exhausted subscription, or the number of an empty slot, is faded."
      }
    }
  },
  "HardwareInput": {
    "type": "object",
    "required": [
      "context",
      "viewRevision",
      "event"
    ],
    "additionalProperties": false,
    "properties": {
      "context": {
        "type": "string",
        "minLength": 1
      },
      "viewRevision": {
        "type": "integer",
        "minimum": 0,
        "maximum": 9007199254740991
      },
      "event": {
        "$ref": "#/$defs/HardwareInputEvent"
      }
    }
  },
  "HardwareTourRect": {
    "type": "object",
    "required": [
      "x",
      "y",
      "width",
      "height"
    ],
    "additionalProperties": false,
    "description": "Highlight in deck points, measured from the upper-left of the hull.",
    "properties": {
      "x": {
        "type": "integer",
        "minimum": 0
      },
      "y": {
        "type": "integer",
        "minimum": 0
      },
      "width": {
        "type": "integer",
        "minimum": 1
      },
      "height": {
        "type": "integer",
        "minimum": 1
      }
    }
  },
  "HardwareTour": {
    "type": "object",
    "required": [
      "step",
      "rect",
      "lockReason",
      "lockedParts"
    ],
    "additionalProperties": false,
    "properties": {
      "step": {
        "type": "integer",
        "minimum": 1,
        "maximum": 5,
        "description": "One-based tour step."
      },
      "rect": {
        "$ref": "#/$defs/HardwareTourRect"
      },
      "lockReason": {
        "type": "string",
        "minLength": 1,
        "description": "Localized explanation for controls locked during this step."
      },
      "lockedParts": {
        "type": "array",
        "items": {
          "type": "string",
          "minLength": 1
        },
        "description": "Part IDs locked during this step."
      }
    }
  },
  "HardwareInputLock": {
    "type": "object",
    "required": [
      "reason"
    ],
    "additionalProperties": false,
    "properties": {
      "reason": {
        "type": "string",
        "minLength": 1
      },
      "allowedParts": {
        "type": "array",
        "items": {
          "type": "string",
          "minLength": 1
        }
      }
    }
  },
  "HardwareFrame": {
    "type": "object",
    "required": [
      "context",
      "viewRevision",
      "lamps",
      "disabled",
      "a11ySummary"
    ],
    "additionalProperties": false,
    "properties": {
      "context": {
        "type": "string",
        "minLength": 1
      },
      "viewRevision": {
        "type": "integer",
        "minimum": 0,
        "maximum": 9007199254740991
      },
      "lamps": {
        "type": "array",
        "items": {
          "$ref": "#/$defs/HardwareLamp"
        }
      },
      "disabled": {
        "type": "array",
        "items": {
          "$ref": "#/$defs/HardwareDisabledPart"
        }
      },
      "legends": {
        "type": "array",
        "items": {
          "$ref": "#/$defs/HardwareLegend"
        }
      },
      "knobLadder": {
        "$ref": "#/$defs/HardwareKnobLadder",
        "description": "Model order and zero-based positions when the ladder contains unmarked stops."
      },
      "currentTier": {
        "$ref": "#/$defs/HardwareTier"
      },
      "previewTier": {
        "$ref": "#/$defs/HardwareTier"
      },
      "recommendedTier": {
        "$ref": "#/$defs/HardwareTier",
        "description": "Where the star stands on the knob's scale."
      },
      "fallbackTier": {
        "$ref": "#/$defs/HardwareTier",
        "description": "Published resting detent when there is no current or recommended tier."
      },
      "knobFace": {
        "$ref": "#/$defs/HardwareKnobFace",
        "description": "The face the knob should take: button while a 3D view that can be launched is shown. Omitted means knob. A shell that cannot launch keeps the knob."
      },
      "sliderPosition": {
        "type": "integer",
        "minimum": 0,
        "maximum": 2,
        "description": "Zero-based range detent: today, seven days, thirty days."
      },
      "sliderPreview": {
        "type": "integer",
        "minimum": 0,
        "maximum": 3000,
        "description": "Preview mark along the lever, in thousandths of one detent width from the start of the track. Omitted at Now."
      },
      "a11ySummary": {
        "type": "string"
      },
      "focus": {
        "$ref": "#/$defs/HardwareFocus"
      },
      "inputLock": {
        "$ref": "#/$defs/HardwareInputLock",
        "description": "The page overlay owns input; only allowedParts can still handle hull actions."
      },
      "tour": {
        "$ref": "#/$defs/HardwareTour",
        "description": "Present while the tour is open. Disabled parts still describe the underlying controls."
      }
    }
  }
};
