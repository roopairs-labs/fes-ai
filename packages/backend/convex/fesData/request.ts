import { CONTRACT } from "./check";

/* The address for one call, from the route the contract gives the tool. */

export type FesDataInput = Record<string, unknown>;

export type FesDataContractTool = keyof typeof CONTRACT.tools;

export function requestUrl(baseUrl: string, tool: FesDataContractTool, input: FesDataInput): string {
  const rest = new Map(Object.entries(input));
  const path = CONTRACT.tools[tool].rest.path.replaceAll(/{(\w+)}/g, (_match, name: string) => {
    const value = String(rest.get(name));
    rest.delete(name);
    return encodeURIComponent(value);
  });
  const url = new URL(`${baseUrl}${path}`);
  for (const [name, value] of rest) {
    if (Array.isArray(value)) url.searchParams.set(name, value.join(","));
    else if (value && typeof value === "object") {
      for (const [inner, item] of Object.entries(value)) url.searchParams.set(`${name}[${inner}]`, String(item));
    } else url.searchParams.set(name, String(value));
  }
  return url.href;
}

/** "." and ".." would walk the address to another route. */
export function hasDotValue(input: FesDataInput): boolean {
  return Object.values(input).some((value) => value === "." || value === "..");
}
