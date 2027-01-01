// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
/** One row of the Deck. A missing value is left out or null, never zero. */
export type FlightModel = {
  /** Picks the rocket's shape as the website does. Default: name and effort. */
  id?: string;
  /** The name on the chart. */
  name: string;
  /** Maker id of the published data, for example "openai". */
  maker: string;
  effort?: string;
  ability?: number | null;
  cost?: number | null;
  time?: number | null;
};
/** Anything drawImage takes, or its URL, in the shape of the Deck (580 x 528). */
export type DeckPicture = Exclude<CanvasImageSource, SVGImageElement> | string;
/** The Deck per state of the count. `rest`: the Deck without the lettering of its keys. */
export type DeckPictures = { bright: DeckPicture } & Partial<
  Record<"three" | "two" | "one" | "launch" | "rest", DeckPicture>
>;
/** A hull on the screen, in points from the top left of the canvas. */
export type RocketBox = {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
};
export type LaunchFlightOptions = {
  /** In the document. The flight sets its size, and lays a second clear canvas under it until dispose. */
  canvas: HTMLCanvasElement;
  /** The screen, in points. */
  size: { w: number; h: number };
  /** Pixels per point, at most 2 are used. Default: devicePixelRatio. */
  scale?: number;
  /** Where the caller's Deck stands on the screen, in points. */
  deckRect: { x: number; y: number; w: number; h: number };
  deckPicture: DeckPicture | DeckPictures;
  theme?: "silver" | "black";
  language?: "en" | "zh";
  /**
   * At most ten. A model without ability, cost or time does not fly; it still counts for the grade of the
   * others' fuel. At least one must fly.
   */
  models: readonly FlightModel[];
  /** The cost that reads as 1×. Default 1: `cost` is the multiple already. */
  costUnit?: number;
  /** Where art/rockets/ and brands/ are served, with the slash at the end. Default: next to the bundle. */
  assetBase?: string;
  /** Fade from page to rest and back. Default: the system's setting. */
  reducedMotion?: boolean;
};
export type LaunchFlight = {
  /** Every asset is here and every shader is warm. Rejects when a rocket's surface or the picture is missing. */
  ready: Promise<void>;
  /** Starts the count of three. Throws before `ready`; does nothing while a flight is on. */
  ignite(): void;
  /** Count or flight: go to the rest position now. */
  skip(): void;
  /** Redraw once at rest. Await before replacing models again. Turn is in degrees,
   * left reserves screen points and focus is the id to bring forward. */
  updateRest(view: { models?: readonly FlightModel[]; turn?: number; left?: number; focus?: string | null }): Promise<void>;
  /** From rest: the way back. During count or flight: fade to the page. */
  back(): void;
  /** Stops the clock, frees the graphics card and removes the second canvas. The canvas cannot be used again. */
  dispose(): void;
  /** The hulls of the last frame. Empty while the page stands. */
  rocketBoxes(): RocketBox[];
  /** The rest position is reached. Returns the function that removes the listener. */
  onSettled(listener: () => void): () => void;
  /** The page stands as it was. The last picture of the way back stays until dispose or the next ignition. */
  onReturned(listener: () => void): () => void;
};
export function createLaunchFlight(options: LaunchFlightOptions): LaunchFlight;
