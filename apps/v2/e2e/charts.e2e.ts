import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";
import type { Reply } from "./support/model";

type Box = { words: string | null; left: number; top: number; right: number; bottom: number };

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

/** Asks for a chart and waits for the words under it. */
async function sendForChart(page: Page, setReply: (reply: Reply) => Promise<void>, chart: Record<string, unknown>) {
  const question = `Can you chart this? ${chart.title}`;
  await setReply({ to: question, steps: [{ tool: "createChart", input: chart }, { text: "Here it is." }] });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Here it is.")).toBeVisible();
}

/** Asks for a chart and waits until it is drawn. */
async function askForChart(page: Page, setReply: (reply: Reply) => Promise<void>, chart: Record<string, unknown>) {
  await sendForChart(page, setReply, chart);
  await expect(page.locator("svg.recharts-surface text").first()).toBeVisible();
}

const boxesOf = (texts: Locator): Promise<Box[]> =>
  texts.evaluateAll((nodes) =>
    nodes.map((node) => {
      const { left, top, right, bottom } = node.getBoundingClientRect();
      return { words: node.textContent, left, top, right, bottom };
    }),
  );

/** Pairs of words printed on top of each other. The room a font keeps above and
 *  below its letters may touch. */
const overlaps = (boxes: Box[]) =>
  boxes.flatMap((one, index) =>
    boxes
      .slice(index + 1)
      .filter(
        (other) =>
          Math.min(one.right, other.right) - Math.max(one.left, other.left) > 3 &&
          Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top) > 3,
      )
      .map((other) => `${one.words} / ${other.words}`),
  );

/** The words in the picture someone downloads, laid out in the page to measure
 *  them, and how wide the picture is. */
async function downloadedWords(page: Page) {
  await page.evaluate(() => {
    const original = URL.createObjectURL;
    URL.createObjectURL = (file) => {
      if (file instanceof Blob && file.type.startsWith("image/svg"))
        void file.text().then((markup) => {
          const shown = document.createElement("div");
          shown.id = "downloaded";
          shown.style.cssText = "position:absolute;inset:0 auto auto 0";
          shown.innerHTML = markup;
          document.body.append(shown);
        });
      return original(file);
    };
  });
  const file = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download as a PNG" }).click();
  expect((await file).suggestedFilename()).toMatch(/\.png$/);
  const width = await page.locator("#downloaded > svg").evaluate((picture) => picture.getBoundingClientRect().width);
  return { width, boxes: await boxesOf(page.locator("#downloaded text")) };
}

test("a pie chart has its total in the ring, and every word fits on the card and in its picture", async ({
  page,
  setReply,
  signIn,
}) => {
  const title = "Walk-in cooler repair spend by location, January to June, after parts credits";
  const subtitle = "US dollars. Leaves out the two Riverside stores, which moved to a flat monthly contract in April.";
  const names = ["Northgate Food Hall, lower level prep kitchen", "Harbor Point Cafe and Bakery", "Elm Street"];
  await signIn();
  await askForChart(page, setReply, {
    type: "pie",
    title,
    subtitle,
    categories: names,
    series: ["Repair spend"],
    values: [[7320, 1850, 960]],
    format: "currency",
    currency: "USD",
    source: "From the 14 invoices you uploaded on June 30, matched to work orders by number.",
  });

  /* The ring draws itself in, so its edges take a moment to settle. */
  await expect(async () => {
    const [total] = await boxesOf(page.locator("svg.recharts-surface text", { hasText: "$10,130" }));
    const slices = await boxesOf(page.locator(".recharts-pie-sector"));
    const thick = 34;
    expect(total.left).toBeGreaterThan(Math.min(...slices.map(({ left }) => left)) + thick);
    expect(total.right).toBeLessThan(Math.max(...slices.map(({ right }) => right)) - thick);
    expect(total.top).toBeGreaterThan(Math.min(...slices.map(({ top }) => top)) + thick);
    expect(total.bottom).toBeLessThan(Math.max(...slices.map(({ bottom }) => bottom)) - thick);
  }).toPass();

  const { width, boxes } = await downloadedWords(page);
  expect(overlaps(boxes)).toEqual([]);
  expect(boxes.filter(({ left, right }) => left < 0 || right > width)).toEqual([]);
  await page.locator("#downloaded").evaluate((shown) => shown.remove());

  await page.getByRole("button", { name: "Show the numbers" }).click();
  for (const words of [title, subtitle, ...names]) {
    const room = await page.getByText(words, { exact: true }).evaluate((node) => node.clientWidth - node.scrollWidth);
    expect(room, words).toBeGreaterThanOrEqual(0);
  }
});

const BUDGET = {
  type: "bar",
  categories: ["Store 12", "Store 14", "Store 19", "Store 23"],
  series: ["Budget left"],
  values: [[1200, -850, 300, -2400]],
  format: "currency",
  currency: "USD",
};

test("numbers below zero keep their minus sign", async ({ page, setReply, signIn }) => {
  await signIn();
  await askForChart(page, setReply, { ...BUDGET, title: "Budget left by store" });

  const [plot] = await boxesOf(page.locator("svg.recharts-surface"));
  const [lowest] = await boxesOf(page.locator("svg.recharts-surface text", { hasText: "-$2,400" }));
  /* The axis is a whole number of pixels wide, so it can be half a pixel short. */
  expect(lowest.left).toBeGreaterThan(plot.left - 1);
});

test("a scatter chart writes its unit on the side it belongs to", async ({ page, setReply, signIn }) => {
  await signIn();
  await askForChart(page, setReply, {
    type: "scatter",
    title: "Repair cost by unit age",
    series: ["Walk-in coolers"],
    pointsX: [[2, 6, 9]],
    pointsY: [[500, 1400, 2600]],
    xLabel: "Age in years",
    yLabel: "Repair cost",
    format: "currency",
    currency: "USD",
  });

  const words = await page.locator("svg.recharts-surface text").allTextContents();
  expect(words).toContain("9");
  expect(words).toContain("$2,600");
  await page.getByRole("button", { name: "Show the numbers" }).click();
  await expect(page.getByRole("row").last().getByRole("cell")).toHaveText(["9", "$2,600"]);
});

test("the name of the side axis stays clear of its numbers", async ({ page, setReply, signIn }) => {
  await signIn();
  await askForChart(page, setReply, { ...BUDGET, title: "Budget by store", yLabel: "Budget left in US dollars" });

  expect(overlaps(await boxesOf(page.locator("svg.recharts-surface text")))).toEqual([]);
});

const KITCHENS = {
  type: "bar",
  categories: [
    "Northgate Food Hall",
    "Harbor Point Cafe",
    "Elm Street",
    "Lakeside Commissary",
    "Pine and Third",
    "Riverside North",
    "Riverside South",
    "Old Mill Bakery",
  ],
  series: ["Repair spend"],
  values: [[7320, 1850, 960, 4210, 2875, 6140, 5030, 1490]],
  format: "currency",
  currency: "USD",
};

for (const width of [390, 1280]) {
  test(`every bar has its name, ${width} px wide`, async ({ page, setReply, signIn }) => {
    const isName = ({ words }: Box) => !words?.startsWith("$");
    const letters = (words: string | null) => words?.replace(/\s/g, "");
    const names = KITCHENS.categories.map(letters);
    await page.setViewportSize({ width, height: 844 });
    await signIn();
    await askForChart(page, setReply, { ...KITCHENS, title: `Repair spend by kitchen at ${width}` });

    const [plot] = await boxesOf(page.locator("svg.recharts-surface"));
    const shown = (await boxesOf(page.locator("svg.recharts-surface text"))).filter(isName);
    expect(shown.map(({ words }) => letters(words))).toEqual(names);
    expect(shown.filter(({ left, bottom }) => left < plot.left || bottom > plot.bottom + 1)).toEqual([]);

    const picture = await downloadedWords(page);
    expect(picture.boxes.map(({ words }) => letters(words))).toEqual(expect.arrayContaining(names));
    expect(picture.boxes.filter(({ left, right }) => left < 0 || right > picture.width)).toEqual([]);
  });
}

test("the reply stays where it is when a chart with long names arrives", async ({ page, setReply, signIn }) => {
  /* The chart's code loads with the first chart. Holding it back shows the room
     kept for it. */
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    const response = await route.fetch();
    if ((await response.text()).includes("recharts-responsive-container")) await arrived;
    await route.fulfill({ response });
  });

  const title = "Repair spend, kitchen by kitchen";
  const depth = async () => {
    const [top] = await boxesOf(page.getByText(title, { exact: true }));
    const [below] = await boxesOf(page.getByText("Here it is."));
    return Math.round(below.top - top.top);
  };
  /* The card rises into place first. */
  const settledDepth = async () => {
    let last = await depth();
    await expect(async () => {
      const before = last;
      await page.waitForTimeout(200);
      last = await depth();
      expect(last).toBe(before);
    }).toPass();
    return last;
  };

  await signIn();
  await sendForChart(page, setReply, { ...KITCHENS, title });
  const kept = await settledDepth();
  await expect(page.locator("svg.recharts-surface")).toHaveCount(0);

  arrive();
  await expect(page.locator("svg.recharts-surface text").first()).toBeVisible();
  expect(await settledDepth()).toBe(kept);
});

test("bars that have room for a name each all get one", async ({ page, setReply, signIn }) => {
  const weeks = Array.from({ length: 20 }, (_, index) => `Wk ${index + 1}`);
  await signIn();
  await askForChart(page, setReply, {
    type: "bar",
    title: "Weekly repair spend",
    categories: weeks,
    series: ["Repairs"],
    values: [weeks.map((_, index) => 900 + ((index * 7919) % 6400))],
    format: "currency",
    currency: "USD",
  });
  const chart = page.locator("svg.recharts-surface");
  const names = chart.locator("text", { hasText: "Wk" });
  const plot = () =>
    chart.evaluate((svg) => {
      const line = svg.querySelector(".recharts-cartesian-grid-horizontal line")!;
      return Number(line.getAttribute("x2")) - Number(line.getAttribute("x1"));
    });

  /* The widths around the one where a bar is as narrow as a line of text. */
  for (const width of [356, 360, 364]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(plot).toBeLessThan(width - 90);
    expect(await plot()).toBeGreaterThanOrEqual(weeks.length * 12);
    await expect(names).toHaveCount(weeks.length);
  }
});
