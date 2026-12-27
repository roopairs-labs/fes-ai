/* Small decisions behind the results map, kept pure so they can be tested
   without MapLibre or a browser. */

export type MapLoadState = "loading" | "ready" | "failed";
export type MapLoadEvent = "load" | "error" | "no-style" | "deadline" | "no-webgl";

/** How long the style may take before the map gives up and says so. */
export const STYLE_LOAD_DEADLINE_MS = 15_000;

/** A tile or glyph error before the first paint is not fatal on its own: the
 *  map fails only when WebGL is missing or the style can't be fetched or
 *  misses the deadline, and a load that does arrive always wins. */
export function nextLoadState(state: MapLoadState, event: MapLoadEvent): MapLoadState {
  switch (event) {
    case "load":
      return "ready";
    case "no-webgl":
      return "failed";
    case "no-style":
    case "deadline":
      return state === "loading" ? "failed" : state;
    case "error":
      return state;
  }
}

type ProbeCanvas = {
  getContext(kind: string): { getExtension(name: string): { loseContext(): void } | null } | null;
};

/** Whether WebGL works here, from one throwaway context that is released at once. */
export function probeWebGL(createCanvas: () => ProbeCanvas): boolean {
  try {
    const canvas = createCanvas();
    const context = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    if (!context) return false;
    context.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

let webgl: boolean | null = null;

/** probeWebGL once per page. */
export function canUseWebGL(): boolean {
  webgl ??= probeWebGL(() => document.createElement("canvas") as unknown as ProbeCanvas);
  return webgl;
}

/** Frame every pin only until the person moves the map or picks a row. */
export function shouldAutoFrame({
  userMoved,
  selectedFrom,
}: {
  userMoved: boolean;
  selectedFrom: "list" | "map" | null;
}): boolean {
  return !userMoved && selectedFrom !== "list";
}
