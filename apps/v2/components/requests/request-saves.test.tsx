// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { ConvexError } from "convex/values";
import { renderToStaticMarkup } from "react-dom/server";

import * as toasts from "@/lib/toasts";
import { NOT_SAVED_LINE, RECORDED_LINE, STILL_SAVING_LINE } from "./request-copy";
import { forgetSave, saveFor, showingCard, subscribeToSaves, trackSave } from "./request-saves";
import { attemptAfter } from "./request-service-button";
import { buildRequest, initialFields, RequestServiceForm } from "./request-service-form";

const company = { name: "Bay Cold Service", phone: "(415) 555-0100", source: "fes" as const, slug: "bay-cold" };
const built = buildRequest(
  {
    ...initialFields({ equipment: "Walk-in cooler", zip: "94122" }, "Jo"),
    urgency: "today",
    problem: "Warm box since 6am",
    contactPhone: "415-555-0199",
  },
  company,
);
if (!built.ok) throw new Error(built.message);
const save = { key: "job_1", sent: built.value };

const told = spyOn(toasts, "showToast").mockImplementation(() => {});
afterEach(() => {
  told.mockClear();
});
afterAll(() => {
  told.mockRestore();
});

const send = (card: string, stillSignedIn = true) => {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  trackSave(card, save, promise, () => stillSignedIn);
  const settle = async (how: () => void) => {
    how();
    await promise.catch(() => {});
  };
  return { lands: () => settle(resolve), refused: (error: unknown) => settle(() => reject(error)) };
};

describe("a save the person has walked away from", () => {
  test("is remembered for its card, and a toast says when it is recorded", async () => {
    let heard = 0;
    const stop = subscribeToSaves(() => {
      heard++;
    });
    const sending = send("card a");
    expect(saveFor("card a")).toEqual({ ...save, state: "waiting" });
    expect(saveFor("card b")).toBeUndefined();
    forgetSave("card a");
    expect(saveFor("card a")?.state).toBe("waiting");

    await sending.lands();
    expect(attemptAfter(saveFor("card a")!)).toEqual({ receipt: true, key: "job_1" });
    expect(told.mock.calls).toEqual([[RECORDED_LINE]]);
    expect(heard).toBe(2);
    stop();
    forgetSave("card a");
    expect(saveFor("card a")).toBeUndefined();
  });

  test("comes back with everything typed and the reason when it is refused", async () => {
    const reason = "This request was already recorded with different details.";
    await send("card a").refused(new ConvexError({ code: "REQUEST_CHANGED", message: reason }));
    expect(told.mock.calls).toEqual([[NOT_SAVED_LINE]]);
    const attempt = attemptAfter(saveFor("card a")!);
    expect(attempt).toMatchObject({ receipt: false, key: "job_1" });
    const form = renderToStaticMarkup(
      <RequestServiceForm
        company={company}
        prefill={{ brand: "True" }}
        refused={attempt.refused}
        onSubmit={async () => {}}
        onCancel={() => {}}
      />,
    );
    for (const typed of ['value="Walk-in cooler"', 'value="94122"', 'value="Jo"', 'value="415-555-0199"', "Warm box since 6am", reason])
      expect(form).toContain(typed);
    expect(form).toMatch(/<input[^>]*value="today"[^>]*checked=""|<input[^>]*checked=""[^>]*value="today"/);
    expect(form).not.toContain('value="True"');
  });

  test("no toast while the card's own dialog is open, or once someone else has signed in", async () => {
    const closed = showingCard("card a");
    await send("card a").lands();
    closed();
    await send("card a", false).lands();
    expect(told).not.toHaveBeenCalled();
    await send("card a").lands();
    expect(told.mock.calls).toEqual([[RECORDED_LINE]]);
  });

  test("a refusal without a reason for people says so plainly, never in the server's words", async () => {
    await send("card a").refused(new Error("[CONVEX M(serviceRequests/requests:createBound)] Server Error"));
    expect(saveFor("card a")?.problem).toBe(NOT_SAVED_LINE);
  });

  test("while it is slow the form says so and can be closed, but stays locked", () => {
    const render = (props: { saving: boolean; slow?: boolean }) =>
      renderToStaticMarkup(
        <RequestServiceForm company={company} onSubmit={async () => {}} onCancel={() => {}} {...props} />,
      );
    const [locked, below] = render({ saving: true, slow: true }).split(/<\/fieldset>(?!.*<\/fieldset>)/);
    expect(locked).toContain('<fieldset disabled=""');
    expect(locked).toContain('type="submit"');
    expect(below).toContain(STILL_SAVING_LINE.replace(/'/g, "&#x27;"));
    expect(below).toMatch(/<button[^>]*>Close<\/button>/);
    expect(below).not.toContain('disabled=""');
    for (const props of [{ saving: true }, { saving: false }, { saving: false, slow: true }])
      expect(render(props)).not.toContain("Still saving");
  });
});
