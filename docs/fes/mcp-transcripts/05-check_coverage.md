# 05-check_coverage

`POST http://localhost:5291/mcp/fes`

## Request
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "check_coverage",
    "arguments": {
      "slug": "united-service-technologies-inc",
      "zip": "94539"
    }
  }
}
```
## Response
```json
{
  "result": {
    "content": [
      {
        "type": "text",
        "text": "United Service Technologies, Inc for ZIP 94539: unknown (Coverage not confirmed)."
      }
    ],
    "structuredContent": {
      "coverage": {
        "state": "unknown",
        "reason": "Coverage not confirmed",
        "via": null,
        "evidence": null
      },
      "nearestBranch": {
        "label": "Fremont, CA",
        "miles": 3.4
      },
      "notes": [
        "No service area on file. Unknown is not a no."
      ]
    }
  },
  "jsonrpc": "2.0",
  "id": 1
}
```
