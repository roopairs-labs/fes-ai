# 09-compare_companies

`POST http://localhost:5291/mcp/fes`

## Request
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "compare_companies",
    "arguments": {
      "slugs": [
        "united-service-technologies-inc",
        "east-bay-refrigeration"
      ],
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
        "text": "Compared United Service Technologies, Inc, East Bay Refrigeration."
      }
    ],
    "structuredContent": {
      "companies": [
        {
          "slug": "united-service-technologies-inc",
          "name": "United Service Technologies, Inc"
        },
        {
          "slug": "east-bay-refrigeration",
          "name": "East Bay Refrigeration"
        }
      ],
      "rows": [
        {
          "field": "types",
          "values": [
            "Service Companies",
            "Service Companies"
          ]
        },
        {
          "field": "distance",
          "values": [
            "3.4 mi (Fremont, CA)",
            "14.5 mi (Hayward, CA)"
          ]
        },
        {
          "field": "coverage",
          "values": [
            "unknown: Coverage not confirmed",
            "unknown: Coverage not confirmed"
          ]
        },
        {
          "field": "phone",
          "values": [
            "714-630-3569",
            "510-940-8917"
          ]
        },
        {
          "field": "hours",
          "values": [
            "M - F 7:00a - 4:00p (now closed)",
            "Hours not confirmed"
          ]
        },
        {
          "field": "brands in common",
          "values": [
            "Not on file",
            "Not on file"
          ]
        },
        {
          "field": "Listed by",
          "values": [
            "Jackson",
            "Not on file"
          ]
        },
        {
          "field": "memberships",
          "values": [
            "CFESA member",
            "CFESA member"
          ]
        },
        {
          "field": "sources",
          "values": [
            "census_geocoder, cfesa, company_site, jackson_wws",
            "census_geocoder, cfesa, company_site, company_site_service_area, princecastle"
          ]
        }
      ]
    }
  },
  "jsonrpc": "2.0",
  "id": 1
}
```
