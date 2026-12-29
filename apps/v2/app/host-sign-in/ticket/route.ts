import { dropTicket, keepTicket, readTicket } from "@/lib/host-app/ticket-cookie";

/* The sign-in ticket that a host app's pass was traded for (../route.ts). GET
   says whose it is, so the page can ask before it switches accounts. POST hands
   it over, once. What's left says which sign-in the new session belongs to, until
   DELETE. The cookie is SameSite=Strict: only our own pages send it along. */

const NO_STORE = { "Cache-Control": "no-store" };

export function GET(request: Request) {
  const waiting = readTicket(request);
  if (!waiting) return Response.json(null, { headers: NO_STORE });
  const { ticket, ...offer } = waiting;
  return Response.json({ ...offer, taken: ticket === undefined }, { headers: NO_STORE });
}

export function POST(request: Request) {
  const waiting = readTicket(request);
  if (!waiting?.ticket) return Response.json(null, { headers: NO_STORE });
  const { ticket, ...offer } = waiting;
  return Response.json({ ticket }, { headers: { ...NO_STORE, "Set-Cookie": keepTicket(request, offer) } });
}

export function DELETE(request: Request) {
  return new Response(null, { status: 204, headers: { ...NO_STORE, "Set-Cookie": dropTicket(request) } });
}
