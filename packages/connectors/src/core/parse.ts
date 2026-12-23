import { z } from "zod";
import { SourceFormatError } from "./errors";

/** The one place source data becomes typed. Everything past this trusts the shape. */
export function parseWith<T extends z.ZodType>(
  source: string,
  schema: T,
  data: unknown,
): z.output<T> {
  const result = schema.safeParse(data);
  if (!result.success) throw new SourceFormatError(source, z.prettifyError(result.error));
  return result.data;
}

export function parseJsonText(source: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new SourceFormatError(source, "response was not JSON");
  }
}

/** Sources send coordinates and ids as numbers or strings; accept both at the edge. */
export const looseNumber = z.union([z.number(), z.string()]).nullish();
export const looseString = z.string().nullish();
