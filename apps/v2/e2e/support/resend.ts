/* Resend, which the app sends its emails through. Nothing goes out: it keeps
   every email it takes, for a test to read. */

export type Email = { to: string; subject: string; html: string; text: string };

const taken: Email[] = [];

/** The address says how an email fares: one with "refused" in it is turned
 *  down, one with "outage" gets no real answer, and any other is taken. */
export async function answerResend(request: Request): Promise<Response> {
  if (new URL(request.url).pathname !== "/emails") return refusal(404, "No stand-in for this.");
  const { to, subject, html, text } = await request.json();
  const [address] = to as string[];
  if (address.includes("refused")) return refusal(422, "This address can't get email.");
  if (address.includes("outage")) return refusal(503, "Resend is down.");
  taken.push({ to: address, subject, html, text });
  return Response.json({ id: `email_${taken.length}` });
}

/** The emails someone got, oldest first. */
export const emailsTo = (address: string | null) => taken.filter(({ to }) => to === address);

function refusal(statusCode: number, message: string): Response {
  return Response.json({ statusCode, message }, { status: statusCode });
}
