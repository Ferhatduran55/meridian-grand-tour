/**
 * Accessibility & input — what the keys do, how the controls behave and
 * what the colours say to someone who does not see them the way we do.
 *
 * Pure, so every rule here can be tested: the binding table, the
 * hold-versus-toggle semantics, the palettes and the WCAG contrast maths
 * are the same ones the interface uses.
 */

export type InputAction =
  | "throttle"
  | "brake"
  | "steerLeft"
  | "steerRight"
  | "handbrake"
  | "camera"
  | "phone"
  | "lights"
  | "hazards"
  | "horn"
  | "reset"
  | "emote"
  | "mount"
  | "indicatorLeft"
  | "indicatorRight"
  | "pickup"
  | "dropoff"
  | "refuel";

export type Bindings = Record<InputAction, string[]>;

export const DEFAULT_BINDINGS: Bindings = {
  throttle: ["KeyW", "ArrowUp"],
  brake: ["KeyS", "ArrowDown"],
  steerLeft: ["KeyA", "ArrowLeft"],
  steerRight: ["KeyD", "ArrowRight"],
  handbrake: ["Space"],
  camera: ["KeyC"],
  phone: ["Tab", "KeyP"],
  lights: ["KeyL"],
  hazards: ["KeyB"],
  horn: ["KeyH"],
  reset: ["KeyR"],
  emote: ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5"],
  mount: ["KeyM"],
  indicatorLeft: ["KeyQ"],
  indicatorRight: ["KeyE"],
  pickup: ["KeyF"],
  dropoff: ["KeyG"],
  refuel: ["KeyT"],
};

export const ACTION_LABELS: Record<InputAction, string> = {
  throttle: "Throttle",
  brake: "Brake",
  steerLeft: "Steer left",
  steerRight: "Steer right",
  handbrake: "Handbrake",
  camera: "Camera",
  phone: "Phone",
  lights: "Headlights",
  hazards: "Hazards",
  horn: "Horn",
  reset: "Reset car",
  emote: "Emotes",
  mount: "Mount on dash",
  indicatorLeft: "Indicator left",
  indicatorRight: "Indicator right",
  pickup: "Offer a lift",
  dropoff: "Let passenger out",
  refuel: "Refuel",
};

/**
 * Rebind a key. A key belongs to one action, so assigning it elsewhere
 * takes it away from whoever had it — and says who that was.
 */
export function remap(
  bindings: Bindings,
  action: InputAction,
  code: string,
): { bindings: Bindings; cleared: InputAction | null } {
  const next: Bindings = { ...bindings };
  let cleared: InputAction | null = null;

  for (const key of Object.keys(next) as InputAction[]) {
    if (key === action) continue;
    if (next[key].includes(code)) {
      next[key] = next[key].filter((entry) => entry !== code);
      cleared = key;
    }
  }

  next[action] = [...next[action].filter((entry) => entry !== code), code];
  return { bindings: next, cleared };
}

export function bindingFor(bindings: Bindings, code: string): InputAction | null {
  for (const key of Object.keys(bindings) as InputAction[]) {
    if (bindings[key].includes(code)) return key;
  }
  return null;
}

/**
 * Hold-versus-toggle. `hold` follows the input exactly; `toggle` flips on
 * the press **edge** and holds that value until the next edge — so the
 * press, the hold, the release and the second press all behave the way a
 * driver expects.
 */
export function controlState(
  mode: "hold" | "toggle",
  pressed: boolean,
  wasPressed: boolean,
  state: boolean,
): boolean {
  if (mode === "hold") return pressed;
  const edge = pressed && !wasPressed;
  return edge ? !state : state;
}

export type ColourMode = "standard" | "protanopia" | "deuteranopia" | "tritanopia";

/**
 * Indicator palette. Red/green is the pairing that fails most colour
 * vision deficiencies, so those modes lean on blue/orange and brightness.
 */
export function colourBlindPalette(mode: ColourMode): {
  ok: string;
  warn: string;
  bad: string;
  live: string;
} {
  switch (mode) {
    case "protanopia":
    case "deuteranopia":
      return { ok: "#4FA3FF", warn: "#FFB25C", bad: "#FF6B4A", live: "#7FD8FF" };
    case "tritanopia":
      return { ok: "#5FD0A8", warn: "#FFB25C", bad: "#FF5C8A", live: "#9BE8FF" };
    default:
      return { ok: "#2FA97F", warn: "#FFB25C", bad: "#FF4B36", live: "#FFB25C" };
  }
}

/** WCAG relative luminance. */
export function relativeLuminance(hex: string): number {
  const value = hex.replace("#", "");
  const full =
    value.length === 3
      ? value
          .split("")
          .map((c) => c + c)
          .join("")
      : value;
  const channels = [0, 2, 4].map((offset) => {
    const c = parseInt(full.slice(offset, offset + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/** WCAG contrast ratio between two colours (1–21). */
export function contrastScore(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
}

export type AccessibilitySettings = {
  bindings: Bindings;
  phoneMode: "hold" | "toggle";
  lightsMode: "hold" | "toggle";
  colourMode: ColourMode;
  reducedMotion: boolean;
};

export function accessibilitySummary(settings: AccessibilitySettings) {
  const palette = colourBlindPalette(settings.colourMode);
  return {
    actions: Object.keys(settings.bindings).length,
    boundKeys: Object.values(settings.bindings).reduce((sum, keys) => sum + keys.length, 0),
    phoneMode: settings.phoneMode,
    lightsMode: settings.lightsMode,
    colourMode: settings.colourMode,
    reducedMotion: settings.reducedMotion,
    palette,
    // the interface's own colours, checked against its own surfaces
    contrast: {
      paperOnVinyl: contrastScore("#E8E2D4", "#0E1211"),
      amberOnVinyl: contrastScore("#FFB25C", "#0E1211"),
      mutedOnVinyl: contrastScore("#8B9A94", "#0E1211"),
      okOnVinyl: contrastScore(palette.ok, "#0E1211"),
      badOnVinyl: contrastScore(palette.bad, "#0E1211"),
    },
  };
}
