import { expect, test } from "./support/fixtures";
const LONG = "Check the coil first. Then clean the condenser, look at the door gasket, and listen for the fan. That is all.";
type Probe = { sock: { url: string; made: number; state: number; inN: number; inAt: number; outN: number; outAt: number; done: number; last: string[]; events: string[] }[]; errors: string[] };
for (let n = 0; n < 360; n++) test(`ask ${n}`, async ({ page, context, signIn, setReply }) => {
  const q = `Is loop ${n} warm?`;
  await setReply({ to: q, steps: [{ text: LONG }] });
  await signIn();
  const t0 = Date.now();
  const wire: { inN: number; inAt: number; outN: number; outAt: number; done: number; closed: number }[] = [];
  page.on("websocket", (ws) => {
    const w = { inN: 0, inAt: 0, outN: 0, outAt: 0, done: 0, closed: 0 }; wire.push(w);
    ws.on("framereceived", ({ payload }) => { w.inN++; w.inAt = Date.now() - t0; if (String(payload).includes("That is all.")) w.done ||= w.inAt; });
    ws.on("framesent", () => { w.outN++; w.outAt = Date.now() - t0; });
    ws.on("close", () => { w.closed = Date.now() - t0; });
  });
  await page.addInitScript((zero) => {
    const p: Probe = { sock: [], errors: [] };
    (window as unknown as { probe: Probe }).probe = p;
    const now = () => Date.now() - zero;
    addEventListener("error", (e) => p.errors.push(`${now()} ${e.message}`));
    addEventListener("unhandledrejection", (e) => p.errors.push(`${now()} ${e.reason}`));
    const Real = WebSocket;
    window.WebSocket = class extends Real {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        const s: Probe["sock"][number] = { url: String(url).slice(0, 60), made: now(), state: 0, inN: 0, inAt: 0, outN: 0, outAt: 0, done: 0, last: [], events: [] };
        p.sock.push(s);
        this.addEventListener("open", () => s.events.push(`open ${now()}`));
        this.addEventListener("close", (e) => s.events.push(`close ${now()} ${e.code} ${e.reason}`));
        this.addEventListener("message", (e) => {
          s.inN++; s.inAt = now(); s.state = this.readyState;
          const d = String(e.data); if (d.includes("That is all.")) s.done ||= now();
          s.last.push(`${now()} in ${d.length} ${d.slice(0, 60)}`); if (s.last.length > 8) s.last.shift();
        });
        const send = this.send.bind(this);
        this.send = (d) => { s.outN++; s.outAt = now(); s.last.push(`${now()} out ${String(d).replace(/"value":"[^"]*"/, "").slice(0, 60)}`); if (s.last.length > 8) s.last.shift(); send(d); };
      }
    };
  }, t0);
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(q);
  await page.getByRole("button", { name: "Send message" }).click();
  const sent = Date.now() - t0;
  try { await expect(page.getByText("That is all.")).toBeVisible({ timeout: process.env.FORCE ? 1 : 15000 }); console.log("ASK", n, "sent", sent, "shown", Date.now() - t0); }
  catch (e) {
    const stuck = Date.now() - t0;
    const probe = await page.evaluate(() => (window as unknown as { probe: Probe }).probe);
    const url = page.url();
    const other = await context.newPage();
    await other.goto(url);
    const elsewhere = await other.getByText("That is all.").waitFor({ timeout: 10000 }).then(() => Date.now() - t0, () => 0);
    const here = await page.getByText("That is all.").isVisible();
    await page.reload();
    const reloaded = await page.getByText("That is all.").waitFor({ timeout: 10000 }).then(() => Date.now() - t0, () => 0);
    console.log("STALL", n, JSON.stringify({ sent, stuck, url: new URL(url).pathname, elsewhere, here, reloaded, wire, probe }));
    throw e;
  }
});
