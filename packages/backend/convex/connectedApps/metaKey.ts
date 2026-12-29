const LABEL = /^[A-Za-z](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/;

export function isMcpAppMetaKey(key: unknown): key is string {
  if (typeof key !== "string" || key.length > 256) return false;
  const parts = key.split("/");
  if (parts.length !== 2 || !NAME.test(parts[1]!)) return false;
  const labels = parts[0]!.split(".");
  return labels.every((label, index) => LABEL.test(label) &&
    (index === labels.length - 1 || !/^(?:mcp|modelcontextprotocol)$/i.test(label)));
}
