import { afterEach, expect, mock, spyOn, test } from "bun:test";

import { ImageReferenceError, resolveImageReferences } from "../convex/inference/image";

/* A reference image with no storage row is fetched from the URL its
   message row carries. That URL is untrusted: https to a public host only,
   no redirects, a capped read, and no word of what the far host answered. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  mock.restore();
});

const storage = { get: async () => null };
type Call = { url: string; init?: RequestInit };
function stubFetch(answer: (url: string) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return answer(String(input));
  }) as typeof fetch;
  return calls;
}
async function refusal(url: string): Promise<string> {
  try {
    await resolveImageReferences({ storage, references: [{ name: "part.png", type: "image/png", url }] });
  } catch (error) {
    expect(error).toBeInstanceOf(ImageReferenceError);
    return (error as Error).message;
  }
  return "";
}
const png = (bytes: number, headers: Record<string, string> = {}) =>
  new Response(new Uint8Array(bytes), { status: 200, headers: { "content-type": "image/png", ...headers } });

test.each([
  ["cloud metadata", "http://169.254.169.254/latest/meta-data/"],
  ["plain http", "http://example.com/a.png"],
  ["loopback", "https://127.0.0.1/a.png"],
  ["a private network", "https://10.0.0.5/a.png"],
  ["a .internal name", "https://db.internal/a.png"],
  ["not a URL", "nonsense"],
])("%s: refused before any request", async (_label, url) => {
  const calls = stubFetch(() => png(10));
  expect(await refusal(url)).toBe('reference image "part.png" couldn\'t be downloaded');
  expect(calls).toHaveLength(0);
});

test("a redirect is not followed", async () => {
  const calls = stubFetch(() => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }));
  expect(await refusal("https://example.com/a.png")).toBe('reference image "part.png" couldn\'t be downloaded');
  expect(calls).toHaveLength(1);
  expect(calls[0]!.init?.redirect).toBe("manual");
});

test("the far host's status and body are never echoed", async () => {
  stubFetch(() => new Response("secret internal page", { status: 403 }));
  const message = await refusal("https://example.com/a.png");
  expect(message).toBe('reference image "part.png" couldn\'t be downloaded');
  expect(message).not.toMatch(/403|secret/);
});

test.each<[string, (signal?: AbortSignal | null) => Promise<Response>]>([
  ["never answers", (signal) => new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)))],
  [
    "stops halfway through the image",
    async (signal) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(16));
            signal?.addEventListener("abort", () => controller.error(signal.reason));
          },
        }),
        { headers: { "content-type": "image/png" } },
      ),
  ],
])("a host that %s is given up on", async (_label, answer) => {
  const soon = AbortSignal.timeout(5);
  const limit = spyOn(AbortSignal, "timeout").mockReturnValue(soon);
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => answer(init?.signal)) as typeof fetch;
  expect(await refusal("https://example.com/a.png")).toBe('reference image "part.png" couldn\'t be downloaded');
  expect(limit.mock.calls).toEqual([[30_000]]);
});

test("a body over the cap is not read whole, by its declared length or as it streams", async () => {
  stubFetch(() => png(10, { "content-length": String(50 * 1024 * 1024) }));
  expect(await refusal("https://example.com/a.png")).toBe('reference image "part.png" is too large to send');
  let pulled = 0;
  stubFetch(
    () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled += 1;
            if (pulled > 40) return controller.close();
            controller.enqueue(new Uint8Array(1024 * 1024));
          },
        }),
        { status: 200, headers: { "content-type": "image/png" } },
      ),
  );
  expect(await refusal("https://example.com/a.png")).toBe('reference image "part.png" is too large to send');
  expect(pulled).toBeLessThan(40);
});

test("a legacy data URL over the cap is refused too", async () => {
  const big = `data:image/png;base64,${"A".repeat(12 * 1024 * 1024)}`;
  expect(await refusal(big)).toMatch(/too large to send/);
});

test("control: a public https image is read and inlined", async () => {
  stubFetch(() => png(16));
  const [resolved] = await resolveImageReferences({
    storage,
    references: [{ name: "part.png", type: "image/png", url: "https://example.com/a.png" }],
  });
  expect(resolved!.url.startsWith("data:image/png;base64,")).toBe(true);
  // A non-image content type from the far host doesn't become the media type.
  stubFetch(() => new Response(new Uint8Array(4), { status: 200, headers: { "content-type": "text/html" } }));
  const [typed] = await resolveImageReferences({
    storage,
    references: [{ name: "part.png", type: "image/jpeg", url: "https://example.com/a.png" }],
  });
  expect(typed!.url.startsWith("data:image/jpeg;base64,")).toBe(true);
});

/* A generated image the Images API hands back as a link (we never ask for
   links; OpenRouter returns a signed https storage link when a request
   does) is an outside address in a provider's reply: https to a public host
   only, no redirect, a capped read. An item that fails is skipped; none
   left is an empty response. */

import { callOpenRouterImageGeneration, ImageEmptyResponseError, MAX_GENERATED_IMAGE_BYTES } from "../convex/inference/image";

async function generated(data: object[], onLink: (url: string) => Response) {
  const calls = stubFetch((url) =>
    url === "https://openrouter.ai/api/v1/images"
      ? new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "application/json" } })
      : onLink(url),
  );
  const links = () => calls.filter((call) => call.url !== "https://openrouter.ai/api/v1/images");
  try {
    const { images } = await callOpenRouterImageGeneration({ apiKey: "k", prompt: "a pump", inputReferences: [] });
    return { images, links: links(), error: undefined as unknown };
  } catch (error) {
    return { images: [], links: links(), error };
  }
}
test.each([
  ["cloud metadata", "http://169.254.169.254/latest/meta-data/"],
  ["loopback", "https://127.0.0.1/out.png"],
  ["a private network", "https://192.168.1.9/out.png"],
])("a generated image link to %s is never fetched", async (_label, url) => {
  const result = await generated([{ url, media_type: "image/png" }], () => png(10));
  expect(result.links).toHaveLength(0);
  expect(result.error).toBeInstanceOf(ImageEmptyResponseError);
});

test("a generated image link that redirects is not followed", async () => {
  const result = await generated([{ url: "https://storage.example.com/out.png" }], () =>
    new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }),
  );
  expect(result.links).toHaveLength(1);
  expect(result.links[0]!.init?.redirect).toBe("manual");
  expect(result.error).toBeInstanceOf(ImageEmptyResponseError);
});

test("a generated image link over the cap is not read whole", async () => {
  const declared = await generated([{ url: "https://storage.example.com/out.png" }], () =>
    png(10, { "content-length": String(MAX_GENERATED_IMAGE_BYTES + 1) }),
  );
  expect(declared.error).toBeInstanceOf(ImageEmptyResponseError);
  const streamed = await generated([{ url: "https://storage.example.com/out.png" }], () => png(MAX_GENERATED_IMAGE_BYTES + 1));
  expect(streamed.error).toBeInstanceOf(ImageEmptyResponseError);
});

test("controls: inline bytes, a data URL and a public https link all come through", async () => {
  const result = await generated(
    [
      { b64_json: btoa("abc"), media_type: "image/png" },
      { url: `data:image/webp;base64,${btoa("defg")}` },
      { url: "https://storage.example.com/out.png" },
    ],
    () => png(7, { "content-type": "image/jpeg" }),
  );
  expect(result.error).toBeUndefined();
  expect(result.images.map((image) => [image.mediaType, image.blob.size])).toEqual([
    ["image/png", 3],
    ["image/webp", 4],
    ["image/jpeg", 7],
  ]);
});
