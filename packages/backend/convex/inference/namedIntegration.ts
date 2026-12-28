import { escapeRegExp } from "./textMatch";

/** Whether someone's words name this integration: its whole name, in any case. */
export function namesIntegration(text: string, name: string) {
  const words = name.trim().split(/\s+/).map(escapeRegExp).join("\\s+");
  return words !== "" && new RegExp(`(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])`, "iu").test(text);
}
