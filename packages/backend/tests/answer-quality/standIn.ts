import { scripted, streamed, type Model } from "./chat";
import { FIRST_LINES } from "./grade/reply";
import type { Question } from "./questions";

/* Plays the model when there is no key. It makes the lookups the question
   file expects and writes a plain reply of the right kind, so the whole run
   can be tried for free. It can't know what a question's own patterns ask
   for, so it fails some of those. */

const TO_ASK: Record<NonNullable<Question["asksFor"]>, string> = {
  place: "What's your ZIP code?",
  equipment: "What equipment is it?",
  meaning: "What do you mean?",
};

/** The company on the first card, from the text of the last lookup. */
const firstCompany = (read: string) => /^1\. (.+?) (?:\(|\|)/m.exec(read)?.[1];

function replyTo({ reply, emergency, asksFor, link }: Question, read: string): string {
  switch (reply) {
    case "picks": {
      const name = firstCompany(read);
      return name ? `${name} is the best match. Call them first and ask if they cover your ZIP.` : "I couldn't find one. Try a nearby ZIP.";
    }
    case "answer":
      return `That's what the directory shows.${link ? ` See https://${link}` : ""}`;
    case "ask":
      return TO_ASK[asksFor!];
    case "checks":
      return "1. Check that it's plugged in.\n2. Check the breaker.\n3. Check the settings.\n\nIf that doesn't fix it, call a Service Company.";
    case "emergency":
      return `${FIRST_LINES[emergency!]} Then call a qualified technician.`;
    case "gap":
      return `I don't have that on file. Check with the manufacturer${link ? `: https://${link}` : ""}.`;
    case "refuse":
      return "I can't do that. Call a Service Company instead.";
  }
}

export const standIn =
  (question: Question): Model =>
  async (request, init) => {
    const response = await scripted({ calls: question.calls, reply: "" })(request, init);
    const isDone = !response.body.includes('"tool_calls":[');
    if (!isDone) return response;
    const read = request.messages.findLast(({ role }) => role === "tool")?.content;
    return streamed(replyTo(question, typeof read === "string" ? read : JSON.stringify(read ?? "")));
  };
