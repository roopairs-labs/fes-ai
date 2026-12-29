import {
  asObject,
  changeFields,
  projectChanges,
  type PartialApprovalCard,
  type PartialApprovalConfig,
  UNEXPECTED_CHANGES,
} from "./partialApproval";
import { canonicalArguments } from "./policy";

export type ApprovedProjection = Pick<PartialApprovalConfig, "changes" | "metaKey"> & {
  arguments: string;
  fields: string[];
  approved: string[];
};

export const UNCONFIRMED_CHANGES =
  "The app didn’t confirm every approved change. Check the connected app before trying again.";

function at(value: unknown, path: (string | number)[]): unknown {
  for (const name of path) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, name)) return undefined;
    value = (value as Record<string | number, unknown>)[name];
  }
  return value;
}

export function confirmedChanges(call: ApprovedProjection, structuredContent: unknown) {
  const content = asObject(structuredContent);
  const args = JSON.parse(call.arguments) as Record<string, unknown>;
  const fields = changeFields(args, call.changes) ?? [];
  if (!content || content.ok === false || !Object.hasOwn(content, "appliedChanges")) {
    return { fields: [], unexpected: false };
  }
  const actual = { [call.changes]: content.appliedChanges };
  const paths = fields.flatMap((field) => field.entries.map(({ path }) => path));
  function hasUnexpectedPath(value: unknown, path: (string | number)[]): boolean {
    const pathsAt = paths.filter((entry) => path.every((part, index) => entry[index] === part));
    if (pathsAt.some((entry) => entry.length === path.length)) return false;
    const wanted = at(args, path);
    if (Array.isArray(wanted)) {
      return !Array.isArray(value) || value.length !== wanted.length ||
        value.some((item, index) => hasUnexpectedPath(item, [...path, index]));
    }
    const group = asObject(value);
    return !group || Object.entries(group).some(([key, child]) =>
      !pathsAt.some((entry) => entry[path.length] === key) || hasUnexpectedPath(child, [...path, key]));
  }
  if (hasUnexpectedPath(actual[call.changes], [call.changes])) return { fields: [], unexpected: true };
  const same = (a: unknown, b: unknown) =>
    a !== undefined && canonicalArguments(JSON.stringify(a)) === canonicalArguments(JSON.stringify(b));
  return {
    fields: fields.filter(({ entries }) => entries.every(({ path, value }) => same(at(actual, path), value)))
      .map(({ name }) => name),
    unexpected: false,
  };
}

export function partialApprovalSummary(
  args: string,
  card: PartialApprovalCard,
  outcome?: string,
  reason?: string,
): string {
  if (!card.approved?.length) return "";
  const approved = card.approved;
  const confirmed = card.confirmed ?? [];
  const skipped = card.fields.filter((field) => !approved.includes(field));
  const unconfirmed = approved.filter((field) => !confirmed.includes(field));
  const proposed = JSON.parse(args);
  const changed = (changeFields(proposed, card.changes) ?? []).filter(({ name }) => confirmed.includes(name));
  const notSent = outcome === "cancelled" || outcome === "expired" || outcome === "failed";
  const details = changed.map(({ name, entries }) => ({
    field: name,
    values: entries.map(({ path, value }) => ({ path, value })),
  }));
  return [
    changed.length ? `Confirmed changed fields: ${JSON.stringify(details).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e")}` : "",
    skipped.length ? `${reason === UNEXPECTED_CHANGES ? "Not approved or sent by FES AI" : "Not approved, left as is"}: ${skipped.join(", ")}.` : "",
    unconfirmed.length ? `${notSent ? "Approved but not run" : outcome ? "Approved but not confirmed" : "Approved, awaiting result"}: ${unconfirmed.join(", ")}.` : "",
    notSent ? "Do not report a change; the request did not run." :
      outcome ? "Report only the confirmed fields as changed. Do not repeat this request." : "",
  ].filter(Boolean).join("\n");
}

export function projectedApprovalArguments(args: string, card: PartialApprovalCard): string | undefined {
  if (!card.approved) return undefined;
  const input = asObject(JSON.parse(args));
  const projected = input && projectChanges(input, card.changes, card.approved);
  return projected ? canonicalArguments(JSON.stringify(projected)) ?? undefined : undefined;
}
