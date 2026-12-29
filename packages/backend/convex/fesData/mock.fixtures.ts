import { readTextCapped } from "../inference/urlSafety";
import { createFesDataClient } from "./client";
import contract from "./contract/fes-data-contract.v1.json";
import { createMock } from "./contract/mock";

/* FES Data as the copied mock answers it. Nothing here opens a connection. */

export const BASE = "https://fes-data.test";
export const KEY = "made-up-key-0000";

export const mock = createMock(contract);

export const examples = contract.examples as unknown as {
  tool: keyof typeof contract.tools;
  name: string;
  input: Record<string, unknown>;
  status: number;
  response: Record<string, unknown>;
}[];

export function example(name: string) {
  const found = examples.find((item) => item.name === name);
  if (!found) throw new Error(`No example called ${name}`);
  return found;
}

/** The mock as a `fetch`, with a chance to spoil its answer. */
export function mockFetch(spoil?: (answer: Response) => Response | Promise<Response>) {
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const fetch = (async (url: string, init?: RequestInit) => {
    requests.push({ url, init });
    const answer = mock.fetch(new Request(url, { method: init?.method, headers: init?.headers }));
    return spoil ? spoil(answer) : answer;
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

export function mockClient(spoil?: (answer: Response) => Response | Promise<Response>) {
  const { fetch, requests } = mockFetch(spoil);
  return { client: createFesDataClient({ baseUrl: BASE, key: KEY }, { fetch }), requests };
}

/** The same answer with its body changed. */
export async function withBody(answer: Response, change: (body: any) => unknown): Promise<Response> {
  const body = JSON.parse(await readTextCapped(answer));
  return Response.json(change(body), { status: answer.status, headers: answer.headers });
}
