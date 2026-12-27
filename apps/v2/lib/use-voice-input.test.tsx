// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { act } from "react";

import { mountInTest } from "@/components/team/mount-in-test";
import type { VoiceInput } from "./use-voice-input";

/* A recording from the mic button to its words in the message box, given up
   at every point along the way. The hook runs for real. The microphone, the
   recorder, the upload and Convex are stood in for, and only while this
   file's tests run. */

/** What the page is still waiting for, oldest first. A test answers by hand. */
let waiting: ((error?: Error) => void)[];
/** Everything it asked for, in order. */
let asked: string[];
function ask<T>(what: string, reply: () => T | Promise<T>) {
  asked.push(what);
  return new Promise<T>((resolve, reject) => {
    waiting.push((error) => (error ? reject(error) : resolve(reply())));
  });
}

/** What is being said into the microphone. */
let speech: string;
let microphones: { on: boolean }[];
const microphonesOn = () => microphones.filter(({ on }) => on).length;
const openMicrophone = () =>
  ask("a microphone", () => {
    const microphone = { on: true };
    microphones.push(microphone);
    return { getTracks: () => [{ stop: () => void (microphone.on = false) }] };
  });

class Recorder {
  static isTypeSupported = () => true;
  mimeType = "audio/webm";
  state = "inactive";
  recorded = "";
  ondataavailable?: (event: { data: Blob }) => void;
  onerror?: () => void;
  onstop?: () => void;
  start() {
    this.state = "recording";
    this.recorded = speech.padEnd(2048);
  }
  /* Like a real one, it hands the clip over a moment after it stops. */
  stop() {
    this.state = "inactive";
    waiting.push((error) => {
      if (error) return this.onerror?.();
      this.ondataavailable?.({ data: new Blob([this.recorded]) });
      this.onstop?.();
    });
  }
}

/** The clip's upload, and whether it was stopped. */
let upload: { body: Blob; signal?: AbortSignal };
const send = (_url: string, request: typeof upload) => {
  const { signal } = request;
  if (signal?.aborted) return Promise.reject(signal.reason);
  upload = request;
  return Promise.race([
    ask("an upload", () => ({ ok: true, json: async () => ({ storageId: "clip" }) })),
    new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason))),
  ]);
};
const uploadLink = () => ask("an upload link", () => "https://upload.test/file");
/* The words are whatever was said in the clip that went up. */
const transcribe = () =>
  ask("the words", async () => ({ text: (await upload.body.text()).trim().replace(/\s+/g, " ") }));

let active = false;
/* Copied before mocking: a mock replaces what the live module object holds. */
const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useMutation: (ref: never) => (active ? uploadLink : convex.useMutation(ref)),
  useAction: (ref: never) => (active ? transcribe : convex.useAction(ref)),
}));
const { useVoiceInput } = await import("./use-voice-input");

const globals = globalThis as Record<string, unknown>;
const realFetch = globals.fetch;
const DEVICES = {
  mediaDevices: { getUserMedia: openMicrophone },
  permissions: { query: () => ask("permission", () => ({ state: "granted" })) },
};
beforeAll(() => {
  active = true;
  Object.assign(globals, { MediaRecorder: Recorder, fetch: send });
  for (const [name, value] of Object.entries(DEVICES)) {
    Object.defineProperty(navigator, name, { configurable: true, value });
  }
});
afterAll(() => {
  active = false;
  globals.fetch = realFetch;
  delete globals.MediaRecorder;
  for (const name of Object.keys(DEVICES)) Reflect.deleteProperty(navigator, name);
});

let voice: VoiceInput;
let heard: string[];
const show = (next: VoiceInput) => void (voice = next);
const hear = (text: string) => void heard.push(text);
function Composer({ onRender }: { onRender: (voice: VoiceInput) => void }) {
  onRender(useVoiceInput({ onTranscript: hear }));
  return null;
}
let page: Awaited<ReturnType<typeof mountInTest>>;
beforeEach(async () => {
  waiting = [];
  asked = [];
  microphones = [];
  heard = [];
  speech = "The fryer trips.";
  page = await mountInTest(<Composer onRender={show} />);
});
afterEach(() => page.unmount());

const press = (button: "start" | "stop" | "cancel" | "grant") => act(async () => voice[button]());
const leavePage = () => page.render(null);
const answer = (reply = waiting.shift(), error?: Error) => act(async () => reply?.(error));
const answerAll = async (error?: Error) => {
  while (waiting.length > 0) await answer(waiting.shift(), error);
};

/* The way from the mic button to the words, one step at a time. */
const STEPS = [
  ["it checks for permission", () => press("start")],
  ["the microphone opens", () => answer()],
  ["it records", () => answer()],
  ["the recorder finishes", () => press("stop")],
  ["it waits for an upload link", () => answer()],
  ["the clip uploads", () => answer()],
  ["the words are on their way", () => answer()],
] as const;
type Step = (typeof STEPS)[number][0];
async function recordUntil(step: Step) {
  for (const [name, go] of STEPS) {
    await go();
    if (name === step) return;
  }
}
type Case = { step: Step; late: string; error?: Error };
const CASES = STEPS.flatMap(([step]): Case[] => [
  { step, late: "arrives" },
  { step, late: "fails", error: new Error("offline") },
]);

test("what was said lands in the message box, and the microphone is off", async () => {
  await recordUntil("the words are on their way");
  await answer();
  expect(heard).toEqual(["The fryer trips."]);
  expect(voice.status).toBe("idle");
  expect(microphonesOn()).toBe(0);
});

test("Try again after a clip that failed makes a new recording", async () => {
  await recordUntil("the words are on their way");
  await answer(waiting.shift(), new Error("offline"));
  expect([voice.status, heard]).toEqual(["error", []]);

  speech = "The walk-in is warm.";
  await press("grant");
  await answer();
  expect([voice.status, voice.error]).toEqual(["recording", null]);
  await press("stop");
  await answerAll();
  expect(heard).toEqual(["The walk-in is warm."]);
  expect(microphonesOn()).toBe(0);
});

test.each(CASES)("Discard while $step is the end of it, even when what it waited for $late", async ({ step, error }: Case) => {
  await recordUntil(step);
  const before = asked.length;
  await press("cancel");
  await answerAll(error);
  expect(heard).toEqual([]);
  expect([voice.status, voice.error]).toEqual(["idle", null]);
  expect(asked.slice(before)).toEqual([]);
  expect(microphonesOn()).toBe(0);
});

test.each(CASES)("a recording started after Discard while $step is left alone when the old one $late", async ({ step, error }: Case) => {
  await recordUntil(step);
  await press("cancel");
  const old = waiting.splice(0);
  speech = "The walk-in is warm.";
  await recordUntil("it records");
  for (const reply of old) await answer(reply, error);
  expect(voice.status).toBe("recording");
  expect(microphonesOn()).toBe(1);

  await press("stop");
  await answerAll();
  expect(heard).toEqual(["The walk-in is warm."]);
  expect(microphonesOn()).toBe(0);
});

test.each(STEPS)("leaving the page while %s is the end of it too", async (step: Step) => {
  await recordUntil(step);
  const before = asked.length;
  await leavePage();
  await answerAll();
  expect(heard).toEqual([]);
  expect(asked.slice(before)).toEqual([]);
  expect(microphonesOn()).toBe(0);
});

test.each([
  ["Discard", () => press("cancel")],
  ["leaving the page", leavePage],
])("%s stops a clip that is still uploading", async (_way: string, giveUp: () => Promise<void>) => {
  await recordUntil("the clip uploads");
  await giveUp();
  expect(upload.signal?.aborted).toBe(true);
});

test.each([
  ["it checks for permission"],
  ["the microphone opens"],
  ["it records"],
] as const)("a second press on the mic button while %s still makes one recording", async (step: Step) => {
  await recordUntil(step);
  await press("start");
  await answerAll();
  expect(voice.status).toBe("recording");
  expect(microphonesOn()).toBe(1);

  await press("stop");
  await answerAll();
  expect(heard).toEqual(["The fryer trips."]);
  expect(microphonesOn()).toBe(0);
});
