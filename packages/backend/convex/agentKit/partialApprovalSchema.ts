import { Validator, type Schema } from "@cfworker/json-schema";

import { asObject, MAX_APPROVAL_SCHEMA_CHARS } from "./partialApproval";

const DRAFT_07 = "http://json-schema.org/draft-07/schema";
const DRAFT_2020 = "https://json-schema.org/draft/2020-12/schema";
const types = new Set(["object", "array", "string", "boolean", "number", "integer", "null"]);
const text = (value: unknown) => typeof value === "string";
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value);
const count = (value: unknown) => number(value) && Number.isSafeInteger(value) && Number(value) >= 0;
const bool = (value: unknown) => typeof value === "boolean";
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(text) &&
  new Set(value).size === value.length;

export function partialSchemaAccepts(raw: string, input: unknown): boolean {
  if (!raw || raw.length > MAX_APPROVAL_SCHEMA_CHARS) return false;
  try {
    const schema = asObject(JSON.parse(raw));
    if (!schema || schema.type !== "object") return false;
    const dialect = schema.$schema;
    const uri = typeof dialect === "string" ? dialect.replace(/#$/, "") : undefined;
    if (dialect !== undefined && uri !== DRAFT_07 && uri !== DRAFT_2020) return false;
    const draft = uri === DRAFT_07 ? "7" : "2020-12";
    let nodes = 0;
    function supported(node: unknown, depth: number): boolean {
      if (depth > 20 || ++nodes > 256) return false;
      if (bool(node)) return true;
      const object = asObject(node);
      if (!object) return false;
      const child = (value: unknown) => supported(value, depth + 1);
      const children = (value: unknown) => Array.isArray(value) && value.length > 0 && value.every(child);
      return Object.entries(object).every(([key, value]) => {
        switch (key) {
          case "$schema": return depth === 0;
          case "title": case "description": case "$comment": return text(value);
          case "default": case "const": return true;
          case "examples": return Array.isArray(value);
          case "deprecated": case "readOnly": case "writeOnly": case "uniqueItems": return bool(value);
          case "type": return typeof value === "string" ? types.has(value) :
            strings(value) && value.length > 0 && value.every((type) => types.has(type));
          case "enum": return Array.isArray(value) && value.length > 0;
          case "required": return strings(value);
          case "minItems": case "maxItems": case "minProperties": case "maxProperties":
          case "minLength": case "maxLength": return count(value);
          case "minimum": case "maximum": case "exclusiveMinimum": case "exclusiveMaximum": return number(value);
          case "multipleOf": return number(value) && Number(value) > 0;
          case "properties": {
            const properties = asObject(value);
            return Boolean(properties && Object.values(properties).every(child));
          }
          case "allOf": case "anyOf": case "oneOf": return children(value);
          case "additionalProperties": case "propertyNames":
          case "not": case "if": case "then": case "else": case "contains": return child(value);
          case "items": return draft === "7" && Array.isArray(value) ? children(value) : child(value);
          case "additionalItems": return draft === "7" && child(value);
          case "prefixItems": return draft === "2020-12" && children(value);
          case "dependentRequired": {
            const dependencies = asObject(value);
            return draft === "2020-12" && Boolean(dependencies && Object.values(dependencies).every(strings));
          }
          case "dependencies": case "dependentSchemas": {
            const dependencies = asObject(value);
            return (key === "dependencies" ? draft === "7" : draft === "2020-12") &&
              Boolean(dependencies && Object.values(dependencies).every((item) =>
                (key === "dependencies" && strings(item)) || child(item)));
          }
          default: return false;
        }
      });
    }
    return supported(schema, 0) && new Validator(schema as Schema, draft).validate(input).valid;
  } catch {
    return false;
  }
}
