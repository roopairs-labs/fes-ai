# /mcp/fes transcripts

Real MCP JSON-RPC exchanges with the fes-app dev server (`next dev -p 5291`, branch `fes-mcp-tools`), recorded on 22 Dec 2026 by `scripts/fes/mcp-transcripts.sh`. Each file holds one request and its response: `initialize`, `tools/list`, one `tools/call` per tool (ZIP 94539, brand Hobart, company `united-service-technologies-inc`) and one error case.

The dev server read the local Postgres copy of the FES data, not production: the Supabase pooler ignores a session read-only option, so a read-only connection could not be enforced. A read-only spot check on production on the same day matched the copy: 16 published companies with a public location within 50 mi of 94539, 19 published companies linked to Hobart, 7 public locations for United Service Technologies. One difference: the local copy has 2 published service areas, production has 0 (all 39 are candidates). In production every coverage answer is `unknown`.

Rerun: start the dev server, then `scripts/fes/mcp-transcripts.sh http://localhost:5291 docs/fes/mcp-transcripts`.
