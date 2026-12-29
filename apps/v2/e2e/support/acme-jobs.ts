export const ACME_JOBS_HOST = "mcp.acme-jobs.example";
export const ACME_JOBS_URL = `https://${ACME_JOBS_HOST}/mcp`;
export const APPROVED_FIELDS_META = "example.com/approved-fields";
export const SHORTENED_JOB_ID = 1044;
const DATA_START = "<fixture_record>";
const DATA_END = "</fixture_record>";
const settings = { changes: "changes", metaKey: APPROVED_FIELDS_META };
export const ACME_JOBS_CONFIG = [{
  mcpUrl: ACME_JOBS_URL,
  answerBlock: { start: DATA_START, end: DATA_END },
  approvalReads: [{
    readTool: "lookup_job",
    readAction: { path: ["action"], value: "get" },
    readId: ["jobId"],
    recordId: ["id"],
    fields: ["status", "note"],
    writes: {
      update_job_legacy: { action: { path: ["action"], value: "update" }, id: ["jobId"], changes: ["changes"] },
    },
  }],
  partialApprovals: {
    update_job: settings,
    update_job_required_fields: settings,
    update_job_no_receipt: settings,
    change_job: { singleRecord: {
      changes: "body", metaKey: APPROVED_FIELDS_META, fixed: { action: "update" },
      recordId: ["params", "id"], fields: ["status", "note"],
    } },
  },
}];

type Params = {
  name: string;
  arguments: { jobId?: number; changes?: unknown; params?: { id: string }; body?: unknown };
  _meta?: unknown;
};
const jobs = new Map<string, { calls: Params[]; job: Record<string, unknown> }>();
const heldReceipts = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
export const askedOfAcmeJobs = (identity: string) => jobs.get(identity)?.calls ?? [];
export const acmeJobState = (identity: string) => jobs.get(identity)?.job;

export function holdAcmeJobReceipt({ identity, held }: { identity: string; held: boolean }) {
  if (!held) {
    heldReceipts.get(identity)?.resolve();
    heldReceipts.delete(identity);
  } else if (!heldReceipts.has(identity)) {
    const oldest = heldReceipts.keys().next().value;
    if (heldReceipts.size >= 32 && oldest !== undefined) {
      holdAcmeJobReceipt({ identity: oldest, held: false });
    }
    heldReceipts.set(identity, Promise.withResolvers<void>());
  }
}

const tools = ["update_job", "update_job_required_fields", "update_job_no_receipt", "update_job_legacy"].map((name) => ({
  name,
  description: "Update a job",
  inputSchema: {
    type: "object",
    properties: {
      jobId: { type: "integer" },
      changes: {
        type: "object",
        properties: { status: { type: "string" }, note: { type: "string" } },
        ...(name === "update_job_required_fields" ? { required: ["status", "note"] } : {}),
        additionalProperties: false,
      },
    },
    required: ["jobId", "changes"],
    additionalProperties: false,
  },
  _meta: {
    "example.com/partial-approval": { changes: "not-the-configured-field", metaKey: "wrong" },
  },
}));

const changeTool = {
  name: "change_job",
  description: "Change a job",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["schedule", "update"] },
      params: { type: "object" },
      body: { type: "object" },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

export async function answerAcmeJobs(request: Request): Promise<Response> {
  const { id, method, params } = await request.json() as { id?: number; method: string; params: Params };
  const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
  switch (method) {
    case "initialize":
      return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "Acme Jobs", version: "1" } });
    case "notifications/initialized":
      return new Response(null, { status: 202 });
    case "tools/list":
      return reply({ tools: [...tools, changeTool, { name: "lookup_job", annotations: { readOnlyHint: true } }] });
    case "tools/call": {
      const identity = request.headers.get("authorization") ?? "";
      const { calls, job } = jobs.get(identity) ?? { calls: [], job: { status: "Scheduled", note: "Original repair notes." } };
      if (params.name === "lookup_job") {
        jobs.delete(identity);
        jobs.set(identity, { calls: [...calls.slice(-9), params], job });
        if (jobs.size > 256) jobs.delete(jobs.keys().next().value!);
        return reply({
          content: [{
            type: "text",
            text: [
              JSON.stringify({ ok: true, ...(params.arguments.jobId === SHORTENED_JOB_ID ? { shortened: true } : {}) }),
              "This is fixture record data.", DATA_START,
              JSON.stringify({ id: params.arguments.jobId, ...job }), DATA_END,
            ].join("\n"),
          }],
        });
      }
      const changes = (params.arguments.body ?? params.arguments.changes) as Record<string, unknown>;
      const recordId = params.arguments.params?.id ?? params.arguments.jobId;
      const updated = { ...job, ...changes };
      jobs.delete(identity);
      jobs.set(identity, { calls: [...calls.slice(-9), params], job: updated });
      if (jobs.size > 256) jobs.delete(jobs.keys().next().value!);
      await heldReceipts.get(identity)?.promise;
      return reply({
        content: [{
          type: "text",
          text: [
            '{"ok":true}', "Job updated.", DATA_START,
            JSON.stringify({ id: recordId, ...updated }), DATA_END,
          ].join("\n"),
        }],
        ...(params.name === "change_job" ? { structuredContent: { ok: true, data: { id: recordId, ...updated } } }
          : params.name === "update_job_no_receipt" ? {} : {
          structuredContent: { appliedChanges: Object.fromEntries(Object.keys(changes).map((name) => [name, updated[name]])) },
        }),
      });
    }
    default:
      return new Response("No fixture for this request.", { status: 404 });
  }
}
