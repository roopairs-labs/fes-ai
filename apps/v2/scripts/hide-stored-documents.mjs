/* Passes a Convex deploy's output on, without the contents of stored documents.
   When a document doesn't match the schema, Convex prints it, and this output
   also ends up in a public GitHub Actions log. What stays is enough to find
   it: the table, the document's ID, the path and the validator. */
import { createInterface } from "node:readline";

/* The first line comes from the Convex version we pin, the second from their
   server, which can change without us. Either one starts the hiding. */
const FAILED = "Schema validation failed";
const DOCUMENT = /^(?:\u001b\[\d+m)*((?:Document with ID "\w+"|New document) in table "\w+" does not match the schema)/;
const SAFE = /^(?:\u001b\[\d+m)*(?:Path|Validator): /;

let hiding = false;
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const document = DOCUMENT.exec(line)?.[1];
  if (document) console.log(`${document}. What it holds isn't shown, because this log is public.`);
  // From here on a line can hold stored text, whatever words are in it.
  else if (!hiding || SAFE.test(line)) console.log(line);
  hiding ||= document !== undefined || line.includes(FAILED);
}
