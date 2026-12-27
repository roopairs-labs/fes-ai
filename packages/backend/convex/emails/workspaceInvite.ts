/**
 * The email that invites someone into a workspace: who asked them, which
 * workspace, one button. Hand-written HTML with inline styles, for the same
 * reasons as platinumInvite.ts.
 *
 * It leaves out the role, which an admin can still change after this is sent;
 * the invite page shows the current one.
 */

import { APP_NAME } from "../site";
import { escapeHtml } from "./platinumInvite";

export type WorkspaceInviteEmail = {
  workspaceName: string;
  /** The person inviting them, or null when we have no name for them. */
  inviterName: string | null;
  /** Shown next to the name, so the reader can tell who this is. */
  inviterEmail: string | null;
  /** The invited address: the only one that can accept. */
  to: string;
  url: string;
  expiresInDays: number;
  /** Absolute URL. A relative src can't resolve inside a mail client. */
  logoUrl: string;
};

/** One line, and short enough for a subject. */
function oneLine(value: string, max = 80): string {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export function workspaceInviteSubject({
  workspaceName,
  inviterName,
}: Pick<WorkspaceInviteEmail, "workspaceName" | "inviterName">): string {
  const workspace = oneLine(workspaceName);
  return inviterName
    ? `${oneLine(inviterName)} invited you to ${workspace} on ${APP_NAME}`
    : `You're invited to ${workspace} on ${APP_NAME}`;
}

function opening({ workspaceName, inviterName, inviterEmail }: WorkspaceInviteEmail): string {
  const workspace = oneLine(workspaceName);
  if (!inviterName) return `You've been invited to join ${workspace} on ${APP_NAME}.`;
  const who = inviterEmail ? `${oneLine(inviterName)} (${inviterEmail})` : oneLine(inviterName);
  return `${who} invited you to join ${workspace} on ${APP_NAME}.`;
}

function closing({ to, expiresInDays }: WorkspaceInviteEmail): string {
  return `This invite is for ${to} and expires in ${expiresInDays} days. If you weren't expecting it, you can ignore this email.`;
}

export function workspaceInviteHtml(email: WorkspaceInviteEmail): string {
  const url = escapeHtml(email.url);
  return `<!doctype html>
<html>
  <body style="margin:0;padding:32px 16px;background:#f3f3f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#141414;">
    <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:20px;">
      <tr>
        <td style="padding:32px;">
          <img src="${escapeHtml(email.logoUrl)}" width="30" height="30" alt="${APP_NAME}" style="display:block;border:0;outline:none;text-decoration:none;" />
          <h1 style="margin:22px 0 12px;font-size:22px;font-weight:600;letter-spacing:-0.02em;">Join ${escapeHtml(oneLine(email.workspaceName))}</h1>
          <p style="margin:0 0 28px;font-size:15px;line-height:1.6;color:#3f3f3f;">${escapeHtml(opening(email))}</p>
          <a href="${url}" style="display:inline-block;padding:13px 22px;background:#141414;color:#ffffff;border-radius:999px;font-size:14px;font-weight:600;text-decoration:none;">Accept invite</a>
          <p style="margin:28px 0 0;font-size:12.5px;line-height:1.6;color:#6b6b6b;">${escapeHtml(closing(email))}</p>
          <p style="margin:12px 0 0;font-size:12.5px;line-height:1.6;color:#6b6b6b;word-break:break-all;">${url}</p>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export function workspaceInviteText(email: WorkspaceInviteEmail): string {
  return [
    `Join ${oneLine(email.workspaceName)}`,
    "",
    opening(email),
    "",
    "Accept invite:",
    email.url,
    "",
    closing(email),
    "",
    APP_NAME,
  ].join("\n");
}
