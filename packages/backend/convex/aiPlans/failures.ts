import { planName } from "./providers";
import type { AiPlanProvider } from "./tables";

/* What a provider says when a request fails can repeat anything it was sent, or
   say something about the account. So only its short names for the problem go
   on from here, never its words. */

type Named = { type?: unknown; code?: unknown };
type Said = Named & { error?: unknown; response?: { error?: unknown } | null };

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;
const nameIn = (value: unknown) =>
  typeof value === "string" && /^[\w.:-]{1,64}$/.test(value) ? value : undefined;

/** The failure in the shape model clients read, from a response's body or an
 *  event in its stream. */
export function withoutWords(provider: AiPlanProvider, said: unknown) {
  const all: Said = isObject(said) ? said : {};
  const inner = all.error ?? all.response?.error;
  const { type, code }: Named = isObject(inner) ? inner : all;
  return {
    error: {
      message: `${planName(provider)} couldn't answer this request.`,
      type: nameIn(type),
      code: nameIn(code) ?? nameIn(inner),
    },
  };
}

/** A failed response without its words. It keeps what a retry goes by. */
export function plainFailure(provider: AiPlanProvider, response: Response, body: unknown): Response {
  const headers = new Headers();
  for (const name of ["retry-after", "retry-after-ms"]) {
    const value = response.headers.get(name);
    if (value && /^[\d.]{1,12}$/.test(value)) headers.set(name, value);
  }
  return Response.json(withoutWords(provider, body), { status: response.status, headers });
}
