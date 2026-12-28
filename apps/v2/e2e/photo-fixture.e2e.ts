import { expect, test } from "./support/fixtures";

const work = `${process.env.HOME}/.capy/work/fesa95`;
const renders = `${process.env.HOME}/.capy/artifacts/captain-fes-ai-captain/renders/FESA-95`;
const before = process.env.PHOTO_BEFORE === "1";
const sizes = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};
const note = "Photo. Hidden in shared chats.";

for (const [size, device] of Object.entries(sizes)) {
  test.describe(size, () => {
    test.use(device);
    test("uploaded photo in a saved document and its shared chat", async ({ browserName, page, setReply, signIn }, info) => {
      const batch = `${browserName} ${size} ${info.repeatEachIndex} ${Date.now()}`;
      const first = `Read the test plate. ${batch}`;
      const second = `Make a document showing the test plate. ${batch}`;
      const title = "Equipment nameplate";
      const final = "The nameplate is ready.";
      const shots = `${renders}/${before ? "before" : "after"}-photo-${browserName}-${size}`;
      const composer = page.getByPlaceholder("Ask anything");
      const send = page.getByRole("button", { name: "Send message" });
      const close = page.getByRole("button", { name: "Close document" });
      const open = page.getByRole("button", { name: /Equipment nameplate/ }).first();

      await setReply({ to: first, title: "Test kitchen", steps: [{ text: "It's a Moonbeam DEMO-42." }] });
      await signIn();
      await page.goto("/");
      await composer.fill(first);
      await page.locator('input[type="file"]').first().setInputFiles(`${work}/test-plate.jpg`);
      await expect(page.getByRole("img", { name: "test-plate.jpg" }).first()).toBeVisible();
      await send.click();
      await expect(page.getByText("It's a Moonbeam DEMO-42.")).toBeVisible();
      await page.reload();
      await expect(page.getByText("It's a Moonbeam DEMO-42.")).toBeVisible();
      const photo = await page.locator('img[src*="/api/storage/"]').first().getAttribute("src");
      expect(photo).toMatch(/\/api\/storage\/[^/]+$/);
      const saved = `![Test plate photo](${photo}:)\n\n![Reference photo](${photo})`;
      await setReply({
        to: second,
        steps: [
          { tool: "createInlineHtml", input: { title: "Nameplate visual", html: `<h2>Test kitchen</h2><img src="${photo}:"><img src="${photo}">` } },
          { tool: "createDocument", input: { title, content: `# Test kitchen\n\n${saved}` } },
          { text: `${final}\n\n${saved}` },
        ],
      });
      await composer.fill(second);
      await send.click();
      await expect(page.getByText(final)).toBeAttached();
      await page.reload();
      await open.click();
      const editor = page.locator(".ProseMirror");
      const repaired = editor.getByRole("img", { name: "Test plate photo" });
      const reference = editor.getByRole("img", { name: "Reference photo" });
      await expect(repaired).toHaveAttribute("src", before ? `${photo}:` : photo!);
      await expect.poll(() => reference.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
      await reference.evaluate((img: HTMLImageElement) => img.decode());
      if (before) {
        await expect.poll(() => repaired.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth === 0)).toBe(true);
      } else {
        await expect.poll(() => repaired.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
        await repaired.evaluate((img: HTMLImageElement) => img.decode());
      }
      if (info.repeatEachIndex === 0) await page.screenshot({ path: `${shots}-document.png` });

      await close.click();
      await page.getByRole("button", { name: "Share this conversation" }).click();
      await page.getByRole("button", { name: "Create link" }).click();
      const link = (await page.getByRole("button", { name: "Open", exact: true }).getAttribute("href"))!;
      await signIn({ firstName: "Ann" });
      await page.goto(link);
      await expect(page.getByText(final)).toBeVisible();
      await expect(page.getByRole("img", { name: /Test plate photo|Reference photo/ })).toHaveCount(0);
      expect(await page.content()).not.toContain(photo!);
      if (before) {
        await expect(page.getByText("![Test plate photo](Photo. Hidden in shared chats.:)")).toBeVisible();
      } else {
        await expect(page.getByText(note, { exact: true })).toHaveCount(2);
      }
      if (info.repeatEachIndex === 0) await page.screenshot({ path: `${shots}-share.png` });
      if (before) return;

      const raw = await page.request.get(`${link}/raw.md`);
      expect(raw.status()).toBe(403);
      expect(await raw.text()).not.toContain(photo!);
      await page.goto(`${link}/raw`);
      const pre = page.locator("pre");
      await expect(pre).toContainText(note);
      const transcript = await pre.innerText();
      expect(transcript).not.toContain(photo!);
      expect(transcript.match(/Photo\. Hidden in shared chats\./g)?.length).toBeGreaterThanOrEqual(2);
      expect(transcript).not.toContain("![Test plate photo]");

      await page.goto(link);
      const visual = page.frameLocator('iframe[title="Nameplate visual"]');
      await expect(visual.getByRole("heading", { name: "Test kitchen" })).toBeVisible();
      const srcs = await visual.locator("img").evaluateAll((imgs) => imgs.map((img) => img.getAttribute("src")));
      expect(srcs).toHaveLength(2);
      for (const src of srcs) {
        expect(src).toMatch(/^data:image\/svg\+xml,/);
        expect(src).not.toMatch(/:$/);
      }
      await open.click();
      await expect(page.getByText(note, { exact: true })).toHaveCount(4);
      expect(await page.content()).not.toContain(photo!);
      await close.click();

      await page.getByRole("button", { name: /^Continue/ }).click();
      await expect(page).toHaveURL(/\/thread\//);
      await expect(page.getByText(final)).toBeVisible();
      await expect(page.getByText(note, { exact: true })).toHaveCount(2);
      expect(await page.content()).not.toContain(photo!);
      await open.click();
      await expect(page.locator(".ProseMirror").getByText(note, { exact: true })).toHaveCount(2);
      expect(await page.content()).not.toContain(photo!);
    });
  });
}
