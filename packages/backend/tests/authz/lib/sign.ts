/** An HMAC of `message`, the way webhook providers sign their events. */
export async function hmac(
  hash: "SHA-1" | "SHA-256",
  secret: string,
  message: string,
  encoding: "hex" | "base64",
): Promise<string> {
  const bytes = (text: string) => Uint8Array.from(text, (character) => character.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", bytes(secret), { name: "HMAC", hash }, false, ["sign"]);
  return Buffer.from(await crypto.subtle.sign("HMAC", key, bytes(message))).toString(encoding);
}
