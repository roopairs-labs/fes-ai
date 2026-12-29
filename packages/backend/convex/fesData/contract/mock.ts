/**
 * Answers calls from the made-up examples in the published contract, so a customer can test
 * without a server or a key. This file imports nothing: copy it next to the contract JSON.
 *
 *   const mock = createMock(contract)
 *   mock.call("get_equipment_parts", { equipment: "eq_...", query: "water inlet valve" })
 *   mock.callMcp(...)  // the same call as an MCP tool result
 *   mock.fetch(request)  // the same call over REST
 *
 * It knows only the inputs in `contract.examples` and says so for any other. It doesn't check
 * keys. It checks other inputs only when you pass `check`, which returns the error for a bad one.
 */
type Json = Record<string, unknown>

export interface MockContract {
  version: string
  tools: Record<string, { rest: { path: string } }>
  examples: { tool: string; name: string; input: Json; status: number; response: unknown }[]
  $defs: Record<string, unknown>
}

export interface MockAnswer {
  status: number
  body: unknown
}

interface Property {
  type?: string
  default?: unknown
  anyOf?: { properties?: Record<string, Property> }[]
  properties?: Record<string, Property>
}

/** The same text for the same value, whatever order its keys came in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

/** Text cut to a length, so what a caller sent can't make an error longer than the schema allows. */
export function clip(text: string, length: number) {
  const characters = [...text]
  return characters.length > length ? `${characters.slice(0, length - 3).join("")}...` : text
}

/** A query-string word as the type its input takes. */
function typed(text: string, property: Property | undefined): unknown {
  switch (property?.type) {
    case "integer":
    case "number":
      return text.trim() === "" || Number.isNaN(Number(text)) ? text : Number(text)
    case "boolean":
      return text === "true" || (text === "false" ? false : text)
    case "array":
      return text.split(",")
    default:
      return text
  }
}

type Check = (tool: string, input: Json) => MockAnswer | null

export function createMock(contract: MockContract, check: Check = () => null) {
  function inputProperties(tool: string) {
    return (contract.$defs[`${tool}_input`] as Property).properties ?? {}
  }

  function keyOf(tool: string, input: Json) {
    const defaults = Object.fromEntries(
      Object.entries(inputProperties(tool))
        .filter(([, property]) => property.default !== undefined)
        .map(([name, property]) => [name, property.default]),
    )
    return `${tool} ${canonical({ ...defaults, ...input })}`
  }

  const answers = new Map(
    contract.examples.map(({ tool, input, status, response }) => [
      keyOf(tool, input),
      { status, body: response },
    ]),
  )

  function failure(field: string, text: string): MockAnswer {
    const message = clip(`Mock: ${text}`, 2000)
    return {
      status: 404,
      body: { error: { code: "NOT_FOUND", message, field, requestId: "req_mock" } },
    }
  }

  function call(tool: string, input: Json = {}): MockAnswer {
    if (!Object.hasOwn(contract.tools, tool)) {
      return failure("tool", `there is no tool called ${tool}.`)
    }

    const known = contract.examples.filter(example => example.tool === tool)
    return (
      answers.get(keyOf(tool, input)) ??
      check(tool, input) ??
      failure(
        "input",
        `no example of ${tool} has this input. It knows ${known.map(({ input: args }) => JSON.stringify(args)).join(" or ")}.`,
      )
    )
  }

  function callMcp(tool: string, input: Json = {}) {
    const { status, body } = call(tool, input)
    const json = { type: "text" as const, text: JSON.stringify(body) }

    if (status !== 200) {
      const { error } = body as { error: { code: string; message: string } }
      return {
        isError: true,
        content: [{ type: "text" as const, text: `${error.code}: ${error.message}` }, json],
      }
    }
    return {
      content: [{ type: "text" as const, text: `${tool}: made-up example.` }, json],
      structuredContent: body as Json,
    }
  }

  const routes = Object.entries(contract.tools).map(([tool, { rest }]) => ({
    tool,
    names: [...rest.path.matchAll(/{(\w+)}/g)].map(match => match[1]!),
    pattern: new RegExp(`^${rest.path.replaceAll(/{\w+}/g, "([^/]+)")}$`),
  }))

  function readRequest(url: URL) {
    for (const { tool, names, pattern } of routes) {
      const match = pattern.exec(url.pathname)
      if (!match) {
        continue
      }

      const properties = inputProperties(tool)
      const input: Json = {}
      const repeated = [...url.searchParams.keys()].find(
        key => url.searchParams.getAll(key).length > 1,
      )
      if (repeated !== undefined) {
        return { tool, input, repeated }
      }
      for (const [key, text] of url.searchParams) {
        const nested = /^(\w+)\[(\w+)\]$/.exec(key)
        if (!nested) {
          input[key] = typed(text, properties[key])
          continue
        }

        const [, outer, inner] = nested as unknown as [string, string, string]
        const shapes = [properties[outer], ...(properties[outer]?.anyOf ?? [])]
        const property = shapes.find(shape => shape?.properties?.[inner])?.properties?.[inner]
        input[outer] = { ...(input[outer] as Json | undefined), [inner]: typed(text, property) }
      }
      // Last, so a query can't change which record the path names.
      for (const [index, name] of names.entries()) {
        input[name] = typed(decodeURIComponent(match[index + 1]!), properties[name])
      }
      return { tool, input, repeated: null }
    }
    return null
  }

  function answerTo(found: ReturnType<typeof readRequest>, method: string): MockAnswer {
    if (!found) {
      return failure("path", `nothing answers ${method} here.`)
    }
    if (found.repeated === null) {
      return call(found.tool, found.input)
    }

    const issue = { field: clip(found.repeated.trim() || "input", 100), message: "Sent twice" }
    const message = `${issue.field}: ${issue.message}`
    return {
      status: 400,
      body: { error: { code: "INVALID_REQUEST", message, issues: [issue], requestId: "req_mock" } },
    }
  }

  function fetch(request: Request) {
    const found = request.method === "GET" ? readRequest(new URL(request.url)) : null
    const { status, body } = answerTo(found, request.method)
    const wait = (body as { error?: { retryAfterSeconds?: number } }).error?.retryAfterSeconds

    return Response.json(body, {
      status,
      headers: {
        "FES-Contract-Version": contract.version,
        ...(wait ? { "Retry-After": String(wait) } : {}),
      },
    })
  }

  return { call, callMcp, fetch }
}
