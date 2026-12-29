import { tool, type Tool } from "ai";

import { checkedSchema } from "../checkedSchema";
import { frameIntegrationData } from "../dataFrame";
import { saysShortened } from "./blockAnswer";
import {
  BROKEN_NOTE,
  cutTextNote,
  doubtNotes,
  LISTS_IN_ANSWER,
  NOT_WORKED_OUT,
  shortenedListNote,
  UNREAD,
  UNREAD_NOTE,
  wholeListNote,
} from "./notes";
import { COMPARISONS, QueryError } from "./query";
import { type AppDoubt, partialListLine } from "./partialReply";
import { type AnswerQuery, doubtAbout, readKept, WORK } from "./readKept";
import { type AppAnswer, fieldNames, type ReadShape, readShape } from "./shape";
import { firstLook } from "./view";

/* An app's whole answer, for as long as the reply that asked for it. It lives
   in the memory of the action that writes the reply and is never saved, so it
   ends with it. Reading it calls no app: a list is asked for once, whatever is
   then worked out from it. */

/** The most text kept for one reply. One answer always fits: the client
 *  refuses a larger one unread (MAX_MCP_BODY_BYTES). */
const MAX_KEPT_CHARS = 4 * 1024 * 1024;
/** A list this short is counted right by reading it. */
const SHORT_LIST = 10;
const MAX_LISTS_NAMED = 8;
const MAX_FIELDS_NAMED = 25;
const MAX_NAMES_CHARS = 1500;

export type AnsweredCall<Server> = {
  server: Server;
  /** The call's arguments, as JSON. */
  request?: string;
  answer: AppAnswer;
  /** Some of the actions in the call didn't work. */
  partly: boolean;
  /** Someone approved this call, so it runs once. */
  approved: boolean;
};

export type KeptAnswer<Server> = AnsweredCall<Server> & { number: number; size: number };

/** What the model reads of an answer: text from the app, and our note. */
export type AnswerView = { text: string; note?: string };

/** The lists and their fields. These are the app's words, so they go in its block. */
function namesOf({ lists }: ReadShape): string {
  const named = lists.slice(0, MAX_LISTS_NAMED).map(({ path, rows }) => {
    const fields = fieldNames(rows).slice(0, MAX_FIELDS_NAMED).join(", ");
    return `- ${path}: ${rows.length} rows. Fields: ${fields}`;
  });
  return `${LISTS_IN_ANSWER}\n${named.join("\n")}`.slice(0, MAX_NAMES_CHARS);
}

export function createKeptAnswers<Server extends { name: string }>({
  maxChars,
  whyNot,
}: {
  /** The most of an answer the model gets at a time. */
  maxChars: number;
  /** Asked before each read: why this app's answer can't be read any more, or
   *  null when it can. The same checks as a call to the app. */
  whyNot: (server: Server) => Promise<string | null>;
}) {
  let kept: KeptAnswer<Server>[] = [];
  let given = 0;
  const doubts: AppDoubt[] = [];

  const keep = (call: AnsweredCall<Server>): number => {
    given += 1;
    const size = call.answer.texts.reduce((sum, text) => sum + text.length, 0);
    kept.push({ ...call, number: given, size });
    while (kept.length > 1 && kept.reduce((sum, answer) => sum + answer.size, 0) > MAX_KEPT_CHARS) kept.shift();
    return given;
  };

  /** Keeps an answer the model can't be left to count, and says what it sees.
   *  `text` is the answer as it is, cut to `maxChars`. */
  const view = (call: AnsweredCall<Server>, { text, truncated }: { text: string; truncated: boolean }): AnswerView => {
    if (call.answer.block?.ok === false) {
      doubts.push({ app: call.server.name, about: "unread" });
      return { text: UNREAD, note: UNREAD_NOTE };
    }
    if (call.answer.block && saysShortened(call.answer.block)) doubts.push({ app: call.server.name, about: "shortened" });
    const shape = readShape(call.answer);
    const [list] = shape.lists;
    const app = call.server.name;
    if (shape.broken) doubts.push({ app, about: "broken" });
    if (!list) {
      const broken = shape.broken ? BROKEN_NOTE : undefined;
      if (!truncated) return { text, ...(broken ? { note: broken } : {}) };
      return { text, note: [cutTextNote(keep(call), maxChars), broken].filter(Boolean).join("\n") };
    }
    const doubtful = doubtAbout(shape, call);
    if (doubtful && !shape.broken) doubts.push({ app, about: doubtful });
    const long = shape.lists.some(({ rows }) => rows.length >= SHORT_LIST && typeof rows[0] === "object");
    if (!truncated && !doubtful && !long && list.rows.length < SHORT_LIST) return { text };
    const names = namesOf(shape);
    const shown = truncated ? (firstLook(shape.json, list, shape.said, maxChars - names.length - 2) ?? text) : text;
    const number = keep(call);
    return {
      text: `${shown}\n\n${names}`,
      note: [
        truncated ? shortenedListNote(number) : wholeListNote(number),
        ...doubtNotes(doubtful, call.approved),
        ...(shape.broken ? [BROKEN_NOTE] : []),
      ].join("\n"),
    };
  };

  const readTool: Tool = tool({
    description:
      "Works on everything a connected app sent for an earlier call in this reply, also what didn't fit. Counts, adds up, filters, orders and pages through its rows. Use it for every count and total from an app's list. It only reads FES AI's own copy and never calls the app. Amounts are added as the app wrote them, and some apps write cents.",
    inputSchema: checkedSchema<AnswerQuery & { answer?: number }>({
      type: "object",
      properties: {
        answer: { type: "number", description: "Which kept answer. Omit for the latest." },
        work: {
          type: "string",
          enum: [...WORK],
          description:
            '"count" counts the rows that fit. "sum" adds up `field`, one total for each currency. "rows" shows them. "text" shows the answer as the app wrote it, or all of one row\'s long `field`.',
        },
        list: { type: "string", description: "Which list, by the path given with the answer. Omit for the first one." },
        where: {
          type: "array",
          description: "Only rows that fit all of these.",
          items: {
            type: "object",
            properties: {
              field: { type: "string", description: 'A field, or a path such as "total.amount".' },
              is: { type: "string", enum: [...COMPARISONS] },
              value: { type: "string", description: "A word, a number or a date (2026-01-31). Upper and lower case are the same." },
            },
            required: ["field", "is"],
          },
        },
        field: { type: "string", description: 'The field to add up, or to read in full with "text".' },
        groupBy: { type: "string", description: "Count or add up separately for each value of this field." },
        uniqueBy: { type: "string", description: "Keep one row for each value of this field." },
        sortBy: { type: "string", description: 'Order "rows" by this field.' },
        descending: { type: "boolean", description: "Highest or latest first." },
        fields: { type: "array", items: { type: "string" }, description: 'Only these fields in "rows", so that more rows fit.' },
        limit: { type: "number", description: 'At most this many "rows".' },
        start: { type: "number", description: "Go on from here: the `next` of the last result." },
        headerRow: { type: "boolean", description: "The first row of a table holds the names of its columns." },
      },
      required: ["work"],
    }),
    execute: async ({ answer, ...query }) => {
      const found = answer == null ? kept.at(-1) : kept.find(({ number }) => number === answer);
      if (!found) {
        return kept.length === 0
          ? "No answer from an app is kept in this reply. Only a long answer or a list of a call in this reply is."
          : `There is no answer ${answer}. Kept: ${kept.map(({ number }) => number).join(", ")}.`;
      }
      const refused = await whyNot(found.server);
      if (refused) {
        kept = kept.filter(({ server }) => server !== found.server);
        return refused;
      }
      try {
        const { data, notes } = readKept(found, query, maxChars);
        return [frameIntegrationData(found.server.name, data), ...notes].join("\n");
      } catch (error) {
        if (!(error instanceof QueryError)) throw error;
        return `${frameIntegrationData(found.server.name, error.message)}\n${NOT_WORKED_OUT} Correct the input and try again.`;
      }
    },
  });

  return {
    view,
    readTool,
    /** What a finished reply still has to say about the lists it used. */
    missingFrom: (reply: string) => partialListLine(reply, doubts),
  };
}
