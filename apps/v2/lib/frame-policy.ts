/* The frame rules on the app's pages. next.config.ts sends them with every
   page as a Content-Security-Policy header.

   Who may show a page in a frame (`frame-ancestors`): only the app itself.

   Where a frame on a page may go (`frame-src`): the browser holds a frame to
   it when it opens and on every move after that. A frame the page fills itself
   (`srcdoc`, the print frame) opens without it, and is held to it after that.

   `'self'` covers the app's own two, /artifact-frame and /mermaid-frame.
   Listing just those paths would be tighter, but a path needs a host in front
   of it, the server doesn't know every host (lib/frame-origin.ts), and Safari
   up to 26.4 matches nothing against a wildcard host with a path. */

const ELSEWHERE = [
  // Clerk's bot check on sign-up and its fraud checks
  // (https://clerk.com/docs/guides/secure/best-practices/csp-headers).
  "https://challenges.cloudflare.com",
  "https://*.protect.clerk.com",
  // Mail and phone links in an artifact. Its sandbox already stops them, and
  // refusing them here would put the browser's error page in its place.
  "mailto:",
  "tel:",
];

/** `vercelEnv` is Vercel's name for the deployment, unset anywhere else. */
export function framePolicy(vercelEnv: string | undefined): string {
  // The comment toolbar Vercel adds to preview deployments.
  const preview = vercelEnv === "preview" ? ["https://vercel.live"] : [];
  const opens = ["frame-src 'self'", ...ELSEWHERE, ...preview].join(" ");
  return `frame-ancestors 'self'; ${opens}`;
}
