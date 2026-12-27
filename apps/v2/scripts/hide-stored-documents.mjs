/* Passes a Convex deploy's output on, without the contents of stored documents.
   When a document doesn't match the schema, Convex prints it, and this output
   also ends up in a public GitHub Actions log. What stays is enough to find
   it: the table, the document's ID, the path and the validator. */
import { createInterface } from "node:readline";

const REFUSED = " does not match the schema";
const SAFE = /^(\u001b\[\d+m)*(Path|Validator): /;

let refused = false;
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  // From here on a line can hold stored text, whatever words are in it.
  if (refused) {
    if (SAFE.test(line)) console.log(line);
    continue;
  }
  const end = line.indexOf(REFUSED);
  refused = end !== -1;
  console.log(
    refused
      ? `${line.slice(0, end)}${REFUSED}. What it holds isn't shown, because this log is public.`
      : line,
  );
}
