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
  /** Shown next to the name, or in its place, so the reader can tell who this is. */
  inviterEmail: string | null;
  /** The invited address: the only one that can accept. */
  to: string;
  url: string;
  expiresInDays: number;
  /** Absolute URL. A relative src can't resolve inside a mail client. */
  logoUrl: string;
};

const DIRECTION_MARKS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const MAX_NAME = 80;

/** People pick these names, and we mail them to strangers. So: one line, short
 *  enough for a subject, no marks that turn the text around, and a space
 *  wherever a mail app would otherwise see a web address. */
function plain(name: string): string {
  const line = name
    .replace(DIRECTION_MARKS, "")
    .replace(/:\/\//g, " ")
    .replace(/\.(?=\p{L}{2})/gu, ". ")
    .replace(/\s+/g, " ")
    .trim();
  const letters = [...line];
  return letters.length > MAX_NAME ? `${letters.slice(0, MAX_NAME - 1).join("")}…` : line;
}

export function workspaceInviteSubject(email: WorkspaceInviteEmail): string {
  const who = plain(email.inviterName ?? "") || email.inviterEmail;
  const workspace = plain(email.workspaceName);
  return who
    ? `${who} invited you to ${workspace} on ${APP_NAME}`
    : `You're invited to ${workspace} on ${APP_NAME}`;
}

function opening({ workspaceName, inviterName, inviterEmail }: WorkspaceInviteEmail): string {
  const name = plain(inviterName ?? "");
  const who = name && inviterEmail ? `${name} (${inviterEmail})` : name || inviterEmail;
  const workspace = plain(workspaceName);
  return who
    ? `${who} invited you to join ${workspace} on ${APP_NAME}.`
    : `You've been invited to join ${workspace} on ${APP_NAME}.`;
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
          <h1 style="margin:22px 0 12px;font-size:22px;font-weight:600;letter-spacing:-0.02em;">Join ${escapeHtml(plain(email.workspaceName))}</h1>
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
    `Join ${plain(email.workspaceName)}`,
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
