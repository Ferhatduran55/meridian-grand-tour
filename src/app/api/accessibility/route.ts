import {
  accessibilitySummary,
  bindingFor,
  colourBlindPalette,
  contrastScore,
  DEFAULT_BINDINGS,
  controlState,
  remap,
  type AccessibilitySettings,
  type ColourMode,
  type InputAction,
} from "@/lib/accessibility";
import { queryString } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * Accessibility inspector — bindings, control semantics, palettes and the
 * contrast of the interface against its own surfaces:
 *
 *   /api/accessibility?mode=protanopia&phone=toggle&code=KeyZ&action=horn
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const mode = queryString(url, "mode", "standard") as ColourMode;
  const phoneMode = queryString(url, "phone", "toggle") as "hold" | "toggle";
  // default to a key that is already owned, so the conflict path is exercised
  const code = queryString(url, "code", "KeyW");
  const action = queryString(url, "action", "horn") as InputAction;

  const settings: AccessibilitySettings = {
    bindings: DEFAULT_BINDINGS,
    phoneMode,
    lightsMode: "toggle",
    colourMode: ["standard", "protanopia", "deuteranopia", "tritanopia"].includes(mode)
      ? mode
      : "standard",
    reducedMotion: false,
  };

  const before = bindingFor(DEFAULT_BINDINGS, "KeyH");
  const remapped = remap(DEFAULT_BINDINGS, action, code);
  const after = bindingFor(remapped.bindings, code);
  const freeRemap = remap(DEFAULT_BINDINGS, "horn", "KeyZ");

  return Response.json(
    {
      ok: true,
      summary: accessibilitySummary(settings),
      remap: {
        requested: action,
        code,
        previousOwner: remapped.cleared,
        nowBoundTo: after,
        before,
        freeKeyOwner: freeRemap.cleared,
      },
      toggles: {
        holdPress: controlState("hold", true, false, false),
        holdRelease: controlState("hold", false, true, true),
        toggleFirstPress: controlState("toggle", true, false, false),
        toggleHeld: controlState("toggle", true, true, true),
        toggleRelease: controlState("toggle", false, true, true),
        toggleSecondPress: controlState("toggle", true, false, true),
      },
      palettes: {
        standard: colourBlindPalette("standard"),
        protanopia: colourBlindPalette("protanopia"),
        deuteranopia: colourBlindPalette("deuteranopia"),
        tritanopia: colourBlindPalette("tritanopia"),
      },
      contrastChecks: {
        blackOnWhite: contrastScore("#000000", "#FFFFFF"),
        paperOnVinyl: contrastScore("#E8E2D4", "#0E1211"),
        amberOnVinyl: contrastScore("#FFB25C", "#0E1211"),
        mutedOnVinyl: contrastScore("#8B9A94", "#0E1211"),
      },
      rules: {
        noBindingConflicts: Object.values(DEFAULT_BINDINGS)
          .flat()
          .filter((key, index, all) => all.indexOf(key) !== index).length === 0,
        rebindTakesTheKey: remapped.cleared !== null && after === action,
        rebindFreesTheOldOwner: remapped.cleared === "throttle",
        rebindToAFreeKey: freeRemap.cleared === null && freeRemap.bindings.horn.includes("KeyZ"),
        rebindAddsTheKey: remapped.bindings[action].includes(code),
        bindingForResolves: bindingFor(DEFAULT_BINDINGS, "KeyW") === "throttle",
        unknownKeyIsUnbound: bindingFor(DEFAULT_BINDINGS, "F13") === null,
        holdFollowsInput:
          controlState("hold", true, false, false) && !controlState("hold", false, true, true),
        toggleIsEdgeTriggered:
          controlState("toggle", true, false, false) === true &&
          controlState("toggle", true, true, true) === true,
        toggleReleaseHolds: controlState("toggle", false, true, true) === true,
        secondPressSwitchesOff: controlState("toggle", true, false, true) === false,
        contrastBlackWhiteIs21: Math.abs(contrastScore("#000000", "#FFFFFF") - 21) < 0.01,
        textIsReadable: contrastScore("#E8E2D4", "#0E1211") >= 4.5,
        warningsAreReadable: contrastScore("#FFB25C", "#0E1211") >= 4.5,
        colourModesDiffer: colourBlindPalette("protanopia").ok !== colourBlindPalette("standard").ok,
      },
    },
    { headers: { "cache-control": "no-store, max-age=0" } },
  );
}
