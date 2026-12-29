import { expect, test } from "./support/fixtures";

/* FES Data's three kinds of answer in a chat, from the contract's made-up
   examples. Its switch is off in production, so this needs a run of its own:
   E2E_FES_DATA=on bun run test:e2e fes-data */

test.skip(process.env.E2E_FES_DATA !== "on", "Needs E2E_FES_DATA=on, so that there is FES Data to ask.");

const MACHINE = "eq_ewg765aebm2mmere";

const CASES = [
  {
    name: "depends on the serial number, so it asks",
    question: "Which water inlet valve does my FQ-450A take?",
    call: { tool: "get_equipment_parts", input: { equipment: MACHINE, query: "water inlet valve" } },
    shows: ["Depends on the serial number", "What is the serial number?"],
  },
  {
    name: "confirmed, with its source and date",
    question: "Water inlet valve for FQ-450A serial 2311-00042?",
    call: {
      tool: "get_equipment_parts",
      input: { equipment: MACHINE, query: "water inlet valve", serial: "2311-00042" },
    },
    shows: ["Source:", "Checked Dec 14, 2026"],
  },
  {
    name: "unknown, said plainly",
    question: "Is that door hinge still supplied?",
    call: { tool: "get_part", input: { part: "pt_bqd4wxyze9fy3tc8" } },
    shows: ["Not known", "The parts list doesn't say whether it is still supplied."],
  },
  {
    name: "an old price carries its date and says it may have changed",
    question: "What does the water inlet valve cost?",
    call: { tool: "get_offers", input: { part: "pt_6tzt14pqpeqz3s5c" } },
    shows: ["It may have changed.", "Price on Aug 2, 2026"],
  },
  {
    name: "depends on what no lookup can take, so it lists what each answer would be",
    question: "What current does the condenser fan motor draw?",
    call: { tool: "get_part", input: { part: "pt_ffg7s47sm7ekg5bt" } },
    shows: ["Is the label on the motor white or yellow?", "0.4 A", "0.7 A"],
  },
  {
    name: "a failure says the data isn't available",
    question: "Offers for the example part that fails?",
    call: { tool: "get_offers", input: { part: "EXAMPLE-INTERNAL" } },
    shows: ["FES Data isn't available right now."],
  },
];

for (const { name, question, call, shows } of CASES) {
  test(name, async ({ browserName, page, setReply, signIn }) => {
    const asked = `${question} (${browserName})`;
    const answer = "Here is what FES Data has.";
    await setReply({ to: asked, steps: [call, { text: answer }] });
    await signIn();
    await page.goto("/");

    await page.getByPlaceholder("Ask anything").fill(asked);
    await page.getByPlaceholder("Ask anything").press("Enter");
    await expect(page.getByText(answer)).toBeVisible();
    for (const text of shows) await expect(page.getByRole("main").getByText(text).first()).toBeVisible();

    /* The card is saved with the reply. */
    await page.reload();
    await expect(page.getByRole("main").getByText(shows[0]!).first()).toBeVisible();
  });
}
