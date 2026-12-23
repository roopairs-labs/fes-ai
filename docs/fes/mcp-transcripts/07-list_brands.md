# 07-list_brands

`POST http://localhost:5291/mcp/fes`

## Request
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "list_brands",
    "arguments": {
      "query": "hob",
      "limit": 5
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
        "text": "1 brands match \"hob\"; showing 1."
      }
    ],
    "structuredContent": {
      "brands": [
        {
          "slug": "hobart",
          "name": "Hobart",
          "owner": "Hobart",
          "counts": {
            "services": 10,
            "listed_by": 0,
            "reps": 3,
            "parts": 0,
            "sells": 6
          }
        }
      ],
      "hasMore": false
    }
  },
  "jsonrpc": "2.0",
  "id": 1
}
```
