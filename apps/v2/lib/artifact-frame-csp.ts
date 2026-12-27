/* The CSP of /artifact-frame (app/artifact-frame/route.ts).

   An artifact with data bindings has real integration data in the frame, so
   the document loads nothing from another host and makes no requests: no
   fetch, no websocket, no beacon, no outside pixel. Where the frame itself
   may go is up to the page around it (lib/frame-policy.ts). `origin` is the
   app's own origin (lib/frame-origin.ts), named next to `'self'` because
   WebKit resolves `'self'` against the sandbox's opaque origin. */

/** Convex storage serves conversation images; nothing else may be loaded. */
function imageSources(origin: string, convexUrl: string | undefined): string {
  const base = `'self' ${origin} data: blob:`;
  if (!convexUrl) return base;
  try {
    return `${base} ${new URL(convexUrl).origin}`;
  } catch {
    return base;
  }
}

export function artifactFrameCsp(origin: string, convexUrl: string | undefined): string {
  return [
    "default-src 'none'",
    // 'unsafe-eval' is required twice over: the compiled module runs through
    // `new Function`, and the Tailwind browser engine compiles at runtime.
    `script-src 'self' ${origin} 'unsafe-eval' 'wasm-unsafe-eval'`,
    // Tailwind injects a <style> element as it compiles.
    "style-src 'unsafe-inline'",
    `img-src ${imageSources(origin, convexUrl)}`,
    "font-src data:",
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    // Only the app embeds it, and opened on its own it is still sandboxed, with
    // what the iframe allows (ARTIFACT_IFRAME_SANDBOX in lib/html-frame.ts).
    "frame-ancestors 'self'",
    "sandbox allow-scripts allow-pointer-lock",
  ].join("; ");
}
