import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebStream } from "node:stream/web";

import { ACME_JOBS_HOST, acmeJobState, answerAcmeJobs, askedOfAcmeJobs, holdAcmeJobReceipt } from "./acme-jobs";
import { answerClerk, sessionToken } from "./clerk";
import { answerAutumn, billingFixture, setBillingFixture } from "./autumn";
import { answerClerkApi, startSession, useTicket } from "./clerk-api";
import { clerkScript } from "./clerk-browser";
import { answerComposio, askedOfComposio, COMPOSIO_HOST } from "./composio";
import { answerDirectory } from "./directory";
import { answerFesData, FES_DATA_HOST } from "./fes-data";
import { ANTHROPIC_HOST, answerKeyProvider, OPENAI_HOST } from "./key-providers";
import { hostAppPage, linkHostUser, makePass, sendNotice } from "./host-app";
import { answerLimble } from "./limble";
import { answerModel, replyCalls, setReply } from "./model";
import { createPerson, deleteAccount } from "./people";
import { answerPlans, askedOfPlans, decidePlanSignIn, PLANS_HOST, slowPlanStart } from "./plans";
import { answerResend, emailsTo } from "./resend";
import { CLERK_HOST, OUTSIDE_URL } from "./server";
import { answerStores } from "./stores";
import { answerTracker, askedOfTracker, setTrackerAi, takeTrackerDown, TRACKER_HOST } from "./tracker";
import { answerWeather } from "./weather";

/* Everything outside this machine, as far as the app can tell. The backend
   sends each request a function makes through here. A site in this list gets
   its answer from the stand-in; any other request is refused, so no test
   reaches a real service. */

type Answer = (request: Request) => Response | Promise<Response>;

/** Everyone a test has made, by address, for the sign-in form. */
const people = new Map<string, Awaited<ReturnType<typeof createPerson>>>();

const SITES: Record<string, Answer> = {
  [ACME_JOBS_HOST]: answerAcmeJobs,
  [ANTHROPIC_HOST]: answerKeyProvider,
  [CLERK_HOST]: answerClerk,
  [COMPOSIO_HOST]: answerComposio,
  "api.useautumn.com": answerAutumn,
  "api.open-meteo.com": answerWeather,
  "api.resend.com": answerResend,
  "fes.directory": answerDirectory,
  [FES_DATA_HOST]: answerFesData,
  "geocoding-api.open-meteo.com": answerWeather,
  "mcp.limblecmms.com": answerLimble,
  [OPENAI_HOST]: answerKeyProvider,
  "openrouter.ai": answerModel,
  "mcp.zinc.com": answerStores,
  [PLANS_HOST]: answerPlans,
  [TRACKER_HOST]: answerTracker,
};

/** Starts the stand-ins. The backend has to trust `certificate`, which names
 *  the sites above and nothing else. */
export async function startOutside(folder: string): Promise<{ certificate: string }> {
  const certificate = join(folder, "outside.pem");
  const key = join(folder, "outside.key");
  execFileSync(
    "openssl",
    [
      ...["req", "-x509", "-nodes", "-days", "2", "-subj", "/CN=FES AI browser tests"],
      ...["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1"],
      /* Without this openssl marks it as an authority, and the backend refuses
         an authority's certificate from a site. */
      ...["-addext", "basicConstraints=critical,CA:FALSE"],
      ...["-addext", `subjectAltName=${Object.keys(SITES).map((host) => `DNS:${host}`).join(",")}`],
      ...["-keyout", key, "-out", certificate],
    ],
    { stdio: "pipe" },
  );

  const sites = https.createServer(
    { key: readFileSync(key), cert: readFileSync(certificate) },
    listen((request) => SITES[new URL(request.url).hostname](request)),
  );
  await new Promise<void>((ready) => sites.listen(0, "127.0.0.1", ready));
  const { port: sitesPort } = sites.address() as net.AddressInfo;

  const proxy = http.createServer(listen(answerPageOrTest));
  proxy.on("connect", ({ url }, client: net.Socket, head: Buffer) => {
    const [host] = url!.split(":");
    if (!Object.hasOwn(SITES, host)) {
      console.warn(`Refused a request to ${host}: it has no stand-in.`);
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const site = net.connect(sitesPort, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      site.write(head);
      site.pipe(client).pipe(site);
    });
    site.on("error", () => client.destroy());
    client.on("error", () => site.destroy());
  });
  const { hostname, port } = new URL(OUTSIDE_URL);
  await new Promise<void>((ready, failed) => proxy.once("error", failed).listen(Number(port), hostname, ready));
  return { certificate };
}

/** What the page in place of Clerk's script needs, what a test sets up, and
 *  what our server asks Clerk. */
async function answerPageOrTest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/v1/")) return answerClerkApi(request);
  switch (`${request.method} ${url.pathname}`) {
    case "GET /clerk.js":
      return new Response(clerkScript(), { headers: { "Content-Type": "text/javascript" } });
    case "GET /token":
      return new Response(sessionToken(url.searchParams.get("user") ?? "", url.searchParams.get("session") ?? undefined));
    case "GET /people": {
      const person = people.get(url.searchParams.get("email") ?? "");
      return person ? Response.json(person) : new Response("Nobody has this address.", { status: 404 });
    }
    case "POST /people": {
      const person = await createPerson(await request.json());
      people.set(person.email, person);
      return Response.json(person);
    }
    case "DELETE /people":
      await deleteAccount(url.searchParams.get("id") ?? "");
      return new Response(null, { status: 204 });
    case "POST /tickets": {
      const { ticket } = await request.json();
      const userId = useTicket(ticket);
      const person = [...people.values()].find(({ id }) => id === userId);
      return person ? Response.json(person) : new Response("This ticket is used up or too old.", { status: 422 });
    }
    case "POST /sessions":
      startSession(await request.json());
      return new Response(null, { status: 204 });
    case "GET /host-app":
      return await hostAppPage(url);
    case "POST /host-app/passes":
      return new Response(await makePass(await request.json()));
    case "POST /host-app/notices":
      return await sendNotice(await request.json());
    case "POST /host-app/links":
      await linkHostUser(await request.json());
      return new Response(null, { status: 204 });
    case "POST /names":
    case "POST /sign-out":
      return new Response(null, { status: 204 });
    case "GET /asked":
      return Response.json({
        acmeJobs: askedOfAcmeJobs(url.searchParams.get("secret") ?? ""),
        acmeJobState: acmeJobState(url.searchParams.get("secret") ?? ""),
        composio: askedOfComposio(url.searchParams.get("person")),
        plans: askedOfPlans(url.searchParams.get("code")),
        tracker: askedOfTracker(url.searchParams.get("secret")),
      });
    case "PUT /acme-job-receipt":
      holdAcmeJobReceipt(await request.json());
      return new Response(null, { status: 204 });
    case "GET /emails":
      return Response.json(emailsTo(url.searchParams.get("to")));
    case "DELETE /tracker":
      takeTrackerDown(url.searchParams.get("secret") ?? "");
      return new Response(null, { status: 204 });
    case "PUT /tracker/ai":
      setTrackerAi(url.searchParams.get("secret") ?? "", (await request.json()).on);
      return new Response(null, { status: 204 });
    case "PUT /plans":
      decidePlanSignIn(await request.json());
      return new Response(null, { status: 204 });
    case "PUT /plans/slow":
      slowPlanStart(await request.json());
      return new Response(null, { status: 204 });
    case "PUT /replies":
      setReply(await request.json());
      return new Response(null, { status: 204 });
    case "GET /replies":
      return Response.json({ streamed: replyCalls(url.searchParams.get("to") ?? "") });
    case "GET /billing-fixture":
      return Response.json(billingFixture(url.searchParams.get("id") ?? ""));
    case "PUT /billing-fixture":
      setBillingFixture(url.searchParams.get("id") ?? "", await request.json());
      return new Response(null, { status: 204 });
    default:
      console.warn(`Refused ${request.method} ${request.url}: it has no stand-in.`);
      return new Response("No stand-in for this.", { status: 403 });
  }
}

function listen(answer: Answer): http.RequestListener {
  return async (incoming, outgoing) => {
    const body = await buffer(incoming);
    const url = new URL(incoming.url!, `https://${incoming.headers.host}`);
    const { authorization = "", "idempotency-key": idempotencyKey } = incoming.headers;
    const response = await Promise.resolve()
      .then(() =>
        answer(
          new Request(url, {
            method: incoming.method,
            headers: { authorization, ...(typeof idempotencyKey === "string" ? { "idempotency-key": idempotencyKey } : {}) },
            ...(body.length > 0 ? { body } : {}),
          }),
        ),
      )
      .catch((error) => {
        console.error(`${incoming.method} ${url} failed in its stand-in.`, error);
        return new Response(String(error), { status: 500 });
      });
    /* Never kept open: a request sent just as an idle connection closes is
       lost, and the reply it was for fails. */
    outgoing.writeHead(response.status, {
      "Access-Control-Allow-Origin": "*",
      Connection: "close",
      ...Object.fromEntries(response.headers),
    });
    /* A reply can take its time, so each part goes out as it comes. The other
       side may leave before the end, as it does when someone presses Stop. */
    const parts = response.body ? Readable.fromWeb(response.body as WebStream) : Readable.from([]);
    await pipeline(parts, outgoing).catch(() => {});
  };
}
