/* Passes a Convex deploy's output on, without the contents of stored documents.
   When a document doesn't match the schema, Convex prints it, and this output
   also ends up in a public GitHub Actions log. What stays is enough to find
   it: the table, the document's ID, the path and the validator. */
import { createInterface } from "node:readline";

/* Convex says that it failed, then names the document. The first line comes from
   the version we pin, the second from their server, which can change without us.
   Either one starts the hiding, wherever it is in its line. */
const FAILED = "Schema validation failed";
const DOCUMENT = /(?:Document with ID "\w+"|New document) in table "\w+" does not match the schema/;
/* What comes after these words can already be the document. */
const CUT = /^.*?(?:Schema validation failed\.?|does not match the schema)/;
const SAFE = /^(?:\u001b\[\d+m)*(?:Path|Validator): /;

let hiding = false;
let named = false;
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  // Only once: after that, the same words can come from the document itself.
  const document = named ? undefined : DOCUMENT.exec(line)?.[0];
  const start = CUT.exec(line)?.[0] ?? line;
  if (document) {
    named = true;
    console.log(`${document}. What it holds isn't shown, because this log is public.`);
  } else if (!hiding) {
    console.log(start);
  } else if (SAFE.test(line)) {
    console.log(line);
  }
  // From here on a line can hold stored text, whatever words are in it.
  hiding ||= named || start !== line || line.includes(FAILED);
}
