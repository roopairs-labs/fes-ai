import { sha256Hex } from "./binding";
import {
  parseApprovalReads,
  MAX_APPROVED_READ_VALUES,
  readRecordValues,
  readRequest,
  writeRequest,
  type ApprovalReadId,
  type ApprovalReadRule,
} from "../connectedApps/approvalReads";
import { parseAnswerBlock, readAnswerBlock, type AnswerBlock } from "../connectedApps/answerBlock";
import { connectedAppFor } from "../connectedApps/config";
import { completenessOf } from "../inference/appAnswers/completeness";
import { doubtAbout } from "../inference/appAnswers/readKept";
import { type AppAnswer, readShape, WHOLE_ANSWER } from "../inference/appAnswers/shape";

const MAX_READ_ANSWER = 24_000;

export type ApprovedReadReceipt = { key: string; values: string };

const hasNotice = (value: unknown) => Array.isArray(value) ? value.length > 0 : Boolean(value);

function readSettings(url: string) {
  const app = connectedAppFor(url);
  if (!app || app.approvalReads === undefined) return;
  const block = parseAnswerBlock(app.answerBlock);
  if (!block) return;
  return { block, rules: parseApprovalReads(app.approvalReads) };
}

function recordKey(block: AnswerBlock, rule: ApprovalReadRule, id: ApprovalReadId) {
  return sha256Hex(JSON.stringify([
    block.start, block.end, rule.readTool, rule.readAction.path, rule.readAction.value,
    rule.readId, rule.recordId, [...rule.fields].sort(), id,
  ]));
}

export function matchingApprovedRead(url: string, tool: string, args: unknown) {
  const settings = readSettings(url);
  if (!settings) return;
  const matches = settings.rules.flatMap((rule) => {
    const id = readRequest(rule, tool, args);
    return id === undefined ? [] : [{ rule, id }];
  });
  if (matches.length !== 1) return;
  const [match] = matches;
  return { ...match, block: settings.block, key: () => recordKey(settings.block, match.rule, match.id) };
}

export function matchingApprovedWrite(url: string, tool: string, args: unknown) {
  const settings = readSettings(url);
  if (!settings) return;
  const matches = settings.rules.flatMap((rule) => {
    const request = writeRequest(rule, tool, args);
    return request ? [{ rule, request }] : [];
  });
  if (matches.length !== 1) return;
  const [{ rule, request }] = matches;
  return { ...request, key: () => recordKey(settings.block, rule, request.id) };
}

export async function captureApprovedRead(
  url: string, tool: string, args: unknown, answer: AppAnswer | undefined,
): Promise<ApprovedReadReceipt | undefined> {
  const candidate = matchingApprovedRead(url, tool, args);
  if (!candidate || !answer || answer.unreadable || answer.texts.length !== 1) return;
  const [text] = answer.texts;
  if (text.length > MAX_READ_ANSWER) return;
  const end = text.indexOf("\n");
  if (end < 1 || end > 2_048) return;
  try {
    const heading = JSON.parse(text.slice(0, end));
    if (heading?.ok !== true || hasNotice(heading.note) || hasNotice(heading.notes) ||
      heading.shortened === true || heading.truncated || heading.paging) return;
    if (completenessOf({ json: heading, path: WHOLE_ANSWER, rows: 1 }).state === "partial") return;
  } catch {
    return;
  }
  const block = readAnswerBlock(answer.texts, candidate.block);
  if (!block.ok) return;
  const marked = { ...answer, block };
  if (doubtAbout(readShape(marked), { answer: marked, partly: false })?.completeness.state === "partial") return;
  const values = readRecordValues(candidate.rule, candidate.id, block.json);
  if (!values || !Object.keys(values).length) return;
  const json = JSON.stringify(values);
  if (json.length > MAX_APPROVED_READ_VALUES) return;
  return { key: await candidate.key(), values: json };
}
