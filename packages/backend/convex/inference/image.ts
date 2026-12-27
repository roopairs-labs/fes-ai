import type { Id } from "../_generated/dataModel";
import { callOutbound, OutboundTimeoutError } from "../outbound/call";
import { dataUrlBytes } from "../uploads/limits";
import { MODEL_IDS } from "./billing";
import { errorForLog } from "./turnErrors";
import { assertSafeFetchUrl, readBytesCapped, readJsonCapped, readTextCapped, ResponseTooLargeError } from "./urlSafety";

// Everything the Image tier needs to talk to OpenRouter's unified Images API
// (POST /api/v1/images). It's a single non-streaming request/response — no AI
// SDK involved — that hands back the generated image bytes plus the exact USD
// cost, which the caller feeds through the normal usage deduction.

const OPENROUTER_IMAGES_URL = "https://openrouter.ai/api/v1/images";

// Fixed generation quality for gpt-image-2. Deliberately not user-tunable.
const IMAGE_QUALITY = "medium";

// The one and only image model. No fallbacks, no retries: one request, and a
// paint is gpt-image-2 or it fails, loudly. Beware that OpenRouter's OpenAI
// image upstream rate-limits by origin region, and Convex's shared egress can
// sit behind a tripped breaker for hours — every call instant-429s while the
// same request from anywhere else succeeds. When that happens, paints fail
// until the breaker clears (or an OPENAI_API_KEY direct path is added to
// sidestep OpenRouter).
const IMAGE_MODEL = MODEL_IDS.Image;

// Time limit on one paint, with everything it takes to read the picture.
// OpenAI's image guide says a complex prompt can take up to 2 minutes.
const PAINT_TIMEOUT_MS = 5 * 60 * 1000;

// Time limit on downloading a reference image from its link.
const REFERENCE_TIMEOUT_MS = 30 * 1000;

// A reference image as the rest of the backend knows it: a row in storage,
// sometimes with a hosted URL already hydrated onto it.
export type ImageReferenceSource = {
  name: string;
  type?: string;
  url?: string;
  storageId?: Id<"_storage">;
};

// A reference image as the Images API takes it: one URL, always a data URL by
// the time it leaves resolveImageReferences.
export type ImageInputReference = {
  name: string;
  url: string;
};

export type GeneratedImage = {
  blob: Blob;
  mediaType: string;
};

type ImageReferenceStorage = {
  get(storageId: Id<"_storage">): Promise<Blob | null>;
};

// Reference bytes are inlined into the request, so they live in the action's
// isolate alongside the base64 blow-up (~4/3 of the raw size). Uploads are
// compressed client-side and generated images run ~1-2MB, so these caps only
// ever trip on something pathological — better a readable error than an
// out-of-memory kill mid-turn.
const MAX_REFERENCE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_REFERENCE_BYTES = 20 * 1024 * 1024;

// A reference image we couldn't turn into bytes. Separate from the transport
// error so the message reads like the local problem it is.
export class ImageReferenceError extends Error {}

export function bytesToBase64(bytes: Uint8Array): string {
  // String.fromCharCode is applied in chunks — spreading a multi-MB array in
  // one call blows the argument limit.
  const CHUNK = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return btoa(binary);
}

/**
 * Turn stored reference images into inline data URLs for `input_references`.
 *
 * The Images API accepts a reference as either a public web URL or a base64
 * data URL, and it fetches web URLs itself behind a strict allowlist —
 * Convex storage links don't clear it ("Unsupported URL, public internet
 * addresses only"), so every paint with a reference image died at the door.
 * We read the bytes out of storage and hand over data URLs instead, which
 * takes the provider's fetcher out of the loop entirely.
 */
export async function resolveImageReferences({
  storage,
  references,
  abortSignal,
}: {
  storage: ImageReferenceStorage;
  references: readonly ImageReferenceSource[];
  abortSignal?: AbortSignal;
}): Promise<ImageInputReference[]> {
  const resolved: ImageInputReference[] = [];
  let totalBytes = 0;

  for (const reference of references) {
    // Legacy inline attachments already carry a data URL: passed through,
    // under the same caps as stored bytes.
    if (reference.url?.startsWith("data:")) {
      const size = dataUrlBytes(reference.url);
      checkReferenceSize(reference.name, size);
      totalBytes += size;
      if (totalBytes > MAX_TOTAL_REFERENCE_BYTES) {
        throw new ImageReferenceError(
          "the reference images on this turn are too large to send together",
        );
      }
      resolved.push({ name: reference.name, url: reference.url });
      continue;
    }

    const blob = await readReferenceBlob(storage, reference, abortSignal);
    checkReferenceSize(reference.name, blob.size);
    totalBytes += blob.size;
    if (totalBytes > MAX_TOTAL_REFERENCE_BYTES) {
      throw new ImageReferenceError(
        "the reference images on this turn are too large to send together",
      );
    }

    const bytes = new Uint8Array(await blob.arrayBuffer());
    const mediaType = blob.type || reference.type || "image/png";
    resolved.push({
      name: reference.name,
      url: `data:${mediaType};base64,${bytesToBase64(bytes)}`,
    });
  }

  return resolved;
}

function checkReferenceSize(name: string, bytes: number): void {
  if (bytes > MAX_REFERENCE_BYTES) {
    throw new ImageReferenceError(
      `reference image "${name}" is too large to send (${Math.round(bytes / (1024 * 1024))}MB)`,
    );
  }
}

async function readReferenceBlob(
  storage: ImageReferenceStorage,
  reference: ImageReferenceSource,
  abortSignal: AbortSignal | undefined,
): Promise<Blob> {
  if (reference.storageId) {
    const blob = await storage.get(reference.storageId);
    if (!blob) {
      throw new ImageReferenceError(
        `reference image "${reference.name}" is no longer available`,
      );
    }
    return blob;
  }

  // No storage row (an older attachment that only kept its hosted URL):
  // fetch the bytes ourselves rather than asking the provider to. The URL
  // came from a message row, so it is treated as untrusted: https to a
  // public host only (urlSafety.ts), no redirects followed, the body read
  // under the reference cap. A failure never says what the far host
  // answered (no status, no body), so this can't be used to probe hosts.
  if (reference.url) {
    const unavailable = new ImageReferenceError(
      `reference image "${reference.name}" couldn't be downloaded`,
    );
    let url: URL;
    try {
      url = assertSafeFetchUrl(reference.url);
    } catch {
      console.warn("image_reference_url_refused");
      throw unavailable;
    }
    return await callOutbound(
      "Reference image",
      async (signal) => {
        let response: Response;
        try {
          response = await fetch(url, { redirect: "manual", signal });
        } catch {
          console.warn("image_reference_fetch_failed", { host: url.hostname });
          throw unavailable;
        }
        if (!response.ok) {
          console.warn("image_reference_fetch_status", { host: url.hostname, status: response.status });
          await response.body?.cancel().catch(() => {});
          throw unavailable;
        }
        let bytes: Uint8Array;
        try {
          bytes = await readBytesCapped(response, MAX_REFERENCE_BYTES);
        } catch (error) {
          if (error instanceof ResponseTooLargeError) {
            throw new ImageReferenceError(`reference image "${reference.name}" is too large to send`);
          }
          throw unavailable;
        }
        const declared = response.headers.get("content-type") ?? "";
        const type = declared.startsWith("image/") ? declared : (reference.type ?? "");
        return new Blob([bytes as BlobPart], { type });
      },
      { timeoutMs: REFERENCE_TIMEOUT_MS, signal: abortSignal },
    ).catch((error: unknown) => {
      throw error instanceof OutboundTimeoutError ? unavailable : error;
    });
  }

  throw new ImageReferenceError(
    `reference image "${reference.name}" has no readable source`,
  );
}

// The Images API takes a single prompt string rather than a message history,
// so reference images are described in a preamble: the user's own attachments
// keep their @<file name> handles (matching what the composer showed them),
// and the previously generated image — the edit target on follow-up turns —
// is always listed last, in the same order the images ride in
// `input_references`.
export function buildImagePrompt({
  text,
  userImages,
  hasPreviousImage,
}: {
  text: string;
  userImages: readonly { name: string }[];
  hasPreviousImage: boolean;
}): string {
  const lines: string[] = [];

  if (userImages.length > 0 || hasPreviousImage) {
    const labels = userImages.map(
      (image, index) => `image ${index + 1} = @${image.name}`,
    );
    if (hasPreviousImage) {
      labels.push(
        `image ${userImages.length + 1} = the image you previously generated in this conversation; when the request is an edit or follow-up, apply it to this one unless told otherwise`,
      );
    }
    lines.push(`Reference images, in order: ${labels.join("; ")}.`);
  }

  const trimmed = text.trim();
  if (trimmed) {
    lines.push(trimmed);
  } else if (hasPreviousImage) {
    lines.push("Refine the previous image.");
  } else if (userImages.length > 0) {
    lines.push("Generate an image based on the reference image(s).");
  }

  return lines.join("\n\n");
}

function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function truncateForError(text: string, max = 400): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > max ? `${collapsed.slice(0, max)}…` : collapsed;
}

// One transport error, carrying the provider's status and response body so
// the failure lands in the logs and on the message with its real reason.
export class ImageGenerationHttpError extends Error {
  readonly status: number;

  constructor(status: number, detail: string) {
    super(
      `image generation failed (${status})${
        detail ? `: ${truncateForError(detail)}` : ""
      }`,
    );
    this.name = "ImageGenerationHttpError";
    this.status = status;
  }
}

// A 200 with no picture in it. Reads as a 502 to everything that already
// handles transport errors, but stays tellable apart: a model that answered
// and chose not to paint (a refusal, usually) is not a provider outage.
export class ImageEmptyResponseError extends ImageGenerationHttpError {
  constructor() {
    super(502, "the model returned no image");
  }
}

/**
 * Generate images through OpenRouter's unified Images API: exactly one
 * gpt-image-2 request, no retries, given up on with an OutboundTimeoutError
 * after PAINT_TIMEOUT_MS. A failure is console.error'd with the
 * provider's status before it propagates, so a dead paint is never silent in
 * the logs. The provider's words are left to the caller, which knows whether
 * the chat is a private one.
 */
export type ImageOutputFormat = "png" | "jpeg" | "webp";

export async function callOpenRouterImageGeneration({
  apiKey,
  prompt,
  inputReferences,
  abortSignal,
  model = IMAGE_MODEL,
  quality = IMAGE_QUALITY,
  outputFormat,
  aspectRatio,
  resolution,
}: {
  apiKey: string;
  prompt: string;
  inputReferences: readonly ImageInputReference[];
  abortSignal?: AbortSignal;
  // Admin override for the Image tier (convex/models.ts); defaults to the
  // hardcoded gpt-image-2.
  model?: string;
  // gpt-image-2's quality knob. `null` leaves it out of the request, for
  // models that don't take one.
  quality?: string | null;
  // The provider's default (PNG) unless a caller asks for something lighter.
  outputFormat?: ImageOutputFormat;
  // One of the provider's ratios ("4:3"). Edits otherwise come back in the
  // model's default shape, not the source's.
  aspectRatio?: string;
  // "1K", "2K"... Some providers bill by it and default to the dear one.
  resolution?: string;
}): Promise<{ images: GeneratedImage[]; cost?: number; model: string }> {
  try {
    const result = await callOutbound(
      "OpenRouter images",
      (signal) =>
        requestImageGeneration({
          apiKey,
          model,
          prompt,
          inputReferences,
          abortSignal: signal,
          quality,
          outputFormat,
          aspectRatio,
          resolution,
        }),
      { timeoutMs: PAINT_TIMEOUT_MS, signal: abortSignal },
    );
    return { ...result, model };
  } catch (error) {
    if (!abortSignal?.aborted) {
      console.error(
        `image generation failed (${model})`,
        errorForLog(error, { isPrivate: true }),
      );
    }
    throw error;
  }
}

/** A generated image read from a link is held to this. Larger than the
 *  reference cap: a 4K PNG can pass 8 MiB, and inline (`b64_json`) outputs
 *  of that size already come through. */
export const MAX_GENERATED_IMAGE_BYTES = 16 * 1024 * 1024;

/** The most of one answer from the Images API we read. A picture in it is a
 *  third longer than its file (base64), and a job runs out of memory at about
 *  32 MiB. */
const MAX_IMAGES_ANSWER_BYTES = 30 * 1024 * 1024;

/**
 * One `data[].url` from the Images API. We never ask for links (no
 * `response_format`, so the default inline `b64_json` comes back), but
 * OpenRouter answers with a signed https storage link when a request does,
 * and a data URL is accepted too. The link is still a URL in a provider's
 * reply, so it is fetched like any other outside address: https to a public
 * host only, no redirect followed (a signed storage link doesn't redirect),
 * the body read under MAX_GENERATED_IMAGE_BYTES. An item that fails any of
 * that is skipped (none left reads as an empty response), and the far host's
 * status never reaches the user. A cancelled turn still throws.
 */
async function readGeneratedImageUrl(
  raw: string,
  fallbackType: string,
  abortSignal: AbortSignal | undefined,
): Promise<GeneratedImage | null> {
  if (raw.startsWith("data:")) {
    const match = /^data:(image\/[\w.+-]+)?(?:;[^,]*)?;base64,([\s\S]*)$/.exec(raw);
    if (!match || dataUrlBytes(raw) > MAX_GENERATED_IMAGE_BYTES) {
      console.warn("generated_image_data_url_refused");
      return null;
    }
    const mediaType = match[1] ?? fallbackType;
    let bytes: Uint8Array;
    try {
      bytes = decodeBase64(match[2]!);
    } catch {
      console.warn("generated_image_data_url_refused");
      return null;
    }
    return { blob: new Blob([bytes as BlobPart], { type: mediaType }), mediaType };
  }
  let url: URL;
  try {
    url = assertSafeFetchUrl(raw);
  } catch {
    console.warn("generated_image_url_refused");
    return null;
  }
  let response: Response;
  try {
    response = await fetch(url, { redirect: "manual", signal: abortSignal });
  } catch (error) {
    if (abortSignal?.aborted) throw error;
    console.warn("generated_image_fetch_failed", { host: url.hostname });
    return null;
  }
  if (!response.ok) {
    console.warn("generated_image_fetch_status", { host: url.hostname, status: response.status });
    await response.body?.cancel().catch(() => {});
    return null;
  }
  let bytes: Uint8Array;
  try {
    bytes = await readBytesCapped(response, MAX_GENERATED_IMAGE_BYTES);
  } catch (error) {
    if (abortSignal?.aborted) throw error;
    console.warn(
      error instanceof ResponseTooLargeError ? "generated_image_too_large" : "generated_image_read_failed",
      { host: url.hostname },
    );
    return null;
  }
  const declared = response.headers.get("content-type") ?? "";
  const mediaType = declared.startsWith("image/") ? declared : fallbackType;
  return { blob: new Blob([bytes as BlobPart], { type: mediaType }), mediaType };
}

async function requestImageGeneration({
  apiKey,
  model,
  prompt,
  inputReferences,
  abortSignal,
  quality,
  outputFormat,
  aspectRatio,
  resolution,
}: {
  apiKey: string;
  model: string;
  prompt: string;
  inputReferences: readonly ImageInputReference[];
  abortSignal?: AbortSignal;
  quality: string | null;
  outputFormat?: ImageOutputFormat;
  aspectRatio?: string;
  resolution?: string;
}): Promise<{ images: GeneratedImage[]; cost?: number }> {
  const body: Record<string, unknown> = {
    model,
    prompt,
    ...(quality ? { quality } : {}),
    ...(outputFormat ? { output_format: outputFormat } : {}),
    ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
    ...(resolution ? { resolution } : {}),
  };
  if (inputReferences.length > 0) {
    // Always data URLs by now — see resolveImageReferences for why we never
    // hand the provider a link to fetch.
    body.input_references = inputReferences.map((reference) => ({
      type: "image_url",
      image_url: { url: reference.url },
    }));
  }

  const response = await fetch(OPENROUTER_IMAGES_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: abortSignal,
  });

  if (!response.ok) {
    const detail = await readTextCapped(response).catch(() => "");
    throw new ImageGenerationHttpError(response.status, detail);
  }

  const payload = (await readJsonCapped(response, MAX_IMAGES_ANSWER_BYTES)) as {
    data?: {
      b64_json?: string;
      url?: string;
      media_type?: string;
    }[];
    usage?: { cost?: number };
  };

  const images: GeneratedImage[] = [];
  for (const item of payload.data ?? []) {
    const mediaType = item.media_type || "image/png";
    if (item.b64_json) {
      const bytes = decodeBase64(item.b64_json);
      images.push({
        blob: new Blob([bytes.buffer as ArrayBuffer], { type: mediaType }),
        mediaType,
      });
    } else if (item.url) {
      const image = await readGeneratedImageUrl(item.url, mediaType, abortSignal);
      if (image) images.push(image);
    }
  }

  if (images.length === 0) {
    throw new ImageEmptyResponseError();
  }

  const cost = payload.usage?.cost;
  return { images, cost: typeof cost === "number" ? cost : undefined };
}
