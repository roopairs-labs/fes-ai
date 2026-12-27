import { jsonSchema, TypeValidationError, type JSONSchema7 } from "ai";

type Field = NonNullable<JSONSchema7["properties"]>[string];

/** `jsonSchema`, with the types checked. The AI SDK shows a tool's schema to the
 *  model and passes on whatever comes back, so a list can arrive where the tool
 *  expects text, and the database then refuses to save it. A tool that saves its
 *  input uses this instead: the model hears which value is wrong and can call the
 *  tool again. Only types are checked, because the tools trim what's too long. */
export function checkedSchema<T>(schema: JSONSchema7) {
  return jsonSchema<T>(schema, {
    validate: (input) => {
      const problem = wrongType(schema, input, "input");
      return problem
        ? { success: false, error: refusal(input, problem) }
        : { success: true, value: input as T };
    },
  });
}

/** An error the AI SDK passes on as it is. It wraps any other in words that start
 *  with the whole input, and the model would read a long document twice. */
function refusal(input: unknown, problem: string) {
  const error = new TypeValidationError({ value: input, cause: problem });
  error.message = problem;
  return error;
}

/** The first value of the wrong type, as a sentence for the model. */
function wrongType(field: Field, value: unknown, at: string): string | null {
  if (typeof field === "boolean") return null;
  if (field.type === "string" || field.type === "number" || field.type === "boolean") {
    return typeof value === field.type ? null : `${at} must be a ${field.type}`;
  }
  if (field.type === "array") {
    if (!Array.isArray(value)) return `${at} must be an array`;
    for (const [index, item] of value.entries()) {
      const problem = wrongType(field.items as Field, item, `${at}[${index}]`);
      if (problem) return problem;
    }
  }
  if (field.type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return `${at} must be an object`;
    }
    for (const [name, inner] of Object.entries(field.properties ?? {})) {
      const given = (value as Record<string, unknown>)[name];
      // Models send null for an optional value they leave out.
      if (given == null && !field.required?.includes(name)) continue;
      const problem = wrongType(inner, given, `${at}.${name}`);
      if (problem) return problem;
    }
  }
  return null;
}
