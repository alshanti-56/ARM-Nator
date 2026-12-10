import { EMPTY_KSPLAYER_METAL_CONTROLS } from "./ksplayer-metal-controls";

export const BACKEND = "ksplayer-metal" as const;
export const POLL_INTERVAL_MS = 500;

export const DEFAULT_PICTURE = {
  brightness: 0,
  contrast: 0,
  blackLevel: 0,
  saturation: 0,
  gamma: 0,
} as const;

export const DEFAULT_CONTROLS = EMPTY_KSPLAYER_METAL_CONTROLS;
