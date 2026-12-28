import { expect, test } from "./support/fixtures";
const LONG = "Check the coil first. Then clean the condenser, look at the door gasket, and listen for the fan. That is all.";
for (let n = 0; n < 360; n++) test(`ask ${n}`, async ({ page, signIn, setReply }) => {
  const q = `Is loop ${n} warm?`;
  await setReply({ to: q, steps: [{ text: LONG }] });
  await signIn();
  await page.addInitScript(() => {
    const w = window as unknown as { beats: Record<string, number> };
    w.beats = { raf: 0, timer: 0, channel: 0 };
    const loop = () => { w.beats.raf++; requestAnimationFrame(loop); }; requestAnimationFrame(loop);
    setInterval(() => { w.beats.timer++; const c = new MessageChannel(); c.port1.onmessage = () => { w.beats.channel++; }; c.port2.postMessage(0); }, 100);
  });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(q);
  await page.getByRole("button", { name: "Send message" }).click();
  try { await expect(page.getByText("That is all.")).toBeVisible({ timeout: 15000 }); console.log("ASK", n); }
  catch (e) {
    const beats = () => page.evaluate(() => ({ ...(window as unknown as { beats: Record<string, number> }).beats, at: Math.round(performance.now()), hidden: document.hidden, focus: document.hasFocus() }));
    const text = () => page.evaluate(() => [...document.querySelectorAll('[data-quotable="assistant"]')].map((x) => x.textContent).join("|").slice(0, 200));
    const a = await beats(), ta = await text(); await page.waitForTimeout(2000); const b = await beats(), tb = await text();
    await page.mouse.move(200, 200); await page.waitForTimeout(1000); const tc = await text();
    await page.setViewportSize({ width: 1200, height: 700 }); await page.waitForTimeout(1500); const td = await text();
    console.log("STALL", n, JSON.stringify({ a, ta, b, tb, tc, td }));
    throw e;
  }
});
