import { getDocumentSize, type Value } from "convex/values";

/* The console's review queues hold what people submitted, so one row can be
   large. A call reads up to half of what Convex allows (16 MiB), which leaves
   room for the last row and everything else the call reads. */
const MAX_BYTES_READ = 8 * 1024 * 1024;

/** Rows in order, until they add up to MAX_BYTES_READ or there are `limit` of them. */
export async function readWithinBudget<Row extends object>(
  rows: AsyncIterable<Row>,
  limit: number,
): Promise<Row[]> {
  const read: Row[] = [];
  let bytes = 0;
  for await (const row of rows) {
    read.push(row);
    bytes += getDocumentSize(row as Record<string, Value>);
    if (read.length >= limit || bytes >= MAX_BYTES_READ) break;
  }
  return read;
}
