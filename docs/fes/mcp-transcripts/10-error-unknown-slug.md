# 10-error-unknown-slug

`POST http://localhost:5291/mcp/fes`

## Request
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "get_company",
    "arguments": {
      "slug": "no-such-company"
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
        "text": "NOT_FOUND: No published company has the slug \"no-such-company\". Find slugs with search_companies."
      }
    ],
    "isError": true
  },
  "jsonrpc": "2.0",
  "id": 1
}
```
