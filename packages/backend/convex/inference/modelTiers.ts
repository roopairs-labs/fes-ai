// The model tiers and what each one takes: plain settings, apart from
// billing.ts. That file loads the billing and model clients, and the reads and
// writes of a reply only need these.

// Internal tier keys are persisted in the DB and wired into billing gates, so
// they never change even as the user-facing lineup does. Current labels (see
// app/data/models.ts): Fast=Free (free-only), Basic=Fast, Max=Heavy. The old
// `Pro` tier (Sonnet) is retired — legacy rows still carry the key (the schema
// validator keeps accepting it) but resolveModelKey folds it into Auto.
export const MODEL_IDS = {
  Auto: "openrouter/auto",
  Fast: "openai/gpt-5.4-nano",
  Basic: "moonshotai/kimi-k2.6",
  Max: "x-ai/grok-4.5",
  Image: "openai/gpt-image-2",
} as const;

export type ModelKey = keyof typeof MODEL_IDS;

// Which tiers accept raw binary file blocks (PDFs and friends) in the prompt.
// Mirrors each model's OpenRouter `input_modalities`: kimi-k2.6 and
// gpt-5.4-nano are text+image only, so documents reach them as text extracted
// at upload — a file block would hard-fail the request. Keep in sync with
// ATTACHMENT_LIMITS in app/lib/attachment-upload.ts.
export const MODEL_ACCEPTS_NATIVE_FILES: Record<ModelKey, boolean> = {
  Auto: true,
  Fast: false,
  Basic: false,
  Max: true,
  // Image takes pictures, not documents; it never builds file blocks anyway.
  Image: false,
};

// The Free model (the `Fast` key) belongs to the free tier alone — paid plans run Fast
// (`Basic`) and Heavy (`Max`) instead. A paid customer can still arrive with
// `Fast` persisted (an old thread, stale localStorage), so rather than gating
// them out we quietly route the request to their Fast tier.
export function effectiveModelKeyFor(
  modelKey: ModelKey,
  isPaid: boolean,
): ModelKey {
  return isPaid && modelKey === "Fast" ? "Basic" : modelKey;
}

// Free uploads are allowed but capped at 1 MB per file (images excepted — they
// are auto-compressed before upload); any paid plan lifts the cap. Mirrors
// FREE_MAX_FILE_BYTES in app/lib/attachment-upload.ts — keep the two in sync.
export const FREE_MAX_FILE_BYTES = 1024 * 1024;

// Unknowns fold into Auto — that includes custom catalog slugs on purpose:
// they bill and gate under the Auto key while the slug itself serves the
// request via the override path (streamModelConfigInternal's `custom`).
export function resolveModelKey(model: string | undefined): ModelKey {
  if (model && Object.prototype.hasOwnProperty.call(MODEL_IDS, model)) {
    return model as ModelKey;
  }
  return "Auto";
}
