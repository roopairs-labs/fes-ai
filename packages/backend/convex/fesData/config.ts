/* Where FES Data is, and the switch in front of it. The switch is off unless
   FES_DATA_ENABLED is exactly "on". The key stays on the server: nothing here
   or past here puts it in a message, a card or a log. */

export type FesDataConfig = { baseUrl: string; key: string };

export function fesDataSwitchOn(): boolean {
  return process.env.FES_DATA_ENABLED === "on";
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** A base address a key may be sent to: https, or http on this same machine. */
function safeBase(value: string): string | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  const secure = url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  if (!secure || url.username || url.password || url.search || url.hash) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** Null when the switch is off, or the address or key is missing or unusable. */
export function fesDataConfig(): FesDataConfig | null {
  if (!fesDataSwitchOn()) return null;
  const baseUrl = safeBase(process.env.FES_DATA_URL?.trim() ?? "");
  const key = process.env.FES_DATA_KEY?.trim();
  if (!baseUrl || !key) {
    console.warn("[fes-data] switched on, but FES_DATA_URL or FES_DATA_KEY is missing or unusable");
    return null;
  }
  return { baseUrl, key };
}
