# 02-search_companies

`POST http://localhost:5291/mcp/fes`

## Request
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "search_companies",
    "arguments": {
      "near": {
        "zip": "94539"
      },
      "openNow": true,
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
        "text": "15 companies match near ZIP 94539; showing 5."
      }
    ],
    "structuredContent": {
      "results": [
        {
          "slug": "bay-master-appliance-services",
          "name": "Bay Master Appliance Services",
          "types": [
            "Service Companies"
          ],
          "url": "http://localhost:3017/bay-master-appliance-services",
          "place": "Santa Clara, CA",
          "miles": 10.7,
          "phone": "408-362-5684",
          "listedBy": [],
          "cfesa": true,
          "brands": [
            "Alto-Shaam",
            "American Range",
            "Anets",
            "Atosa",
            "Bakers Pride",
            "Beverage-Air",
            "Blodgett",
            "Bunn",
            "CMA",
            "Cornelius",
            "Delfield",
            "Electrolux"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          }
        },
        {
          "slug": "cal-west-service-inc",
          "name": "Cal West Service Inc",
          "types": [
            "Service Companies",
            "Dealers & Distributors",
            "Parts Suppliers"
          ],
          "url": "http://localhost:3017/cal-west-service-inc",
          "place": "Dublin, CA",
          "miles": 12.8,
          "phone": "925-551-6400",
          "listedBy": [],
          "cfesa": true,
          "brands": [
            "AccuTemp",
            "American Range",
            "Atosa",
            "Bakers Pride",
            "Berkel",
            "Beverage-Air",
            "Blodgett",
            "Bunn",
            "Cambro",
            "Cleveland",
            "CMA",
            "Comstock-Castle"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          }
        },
        {
          "slug": "acme-pacific-repairs-inc",
          "name": "Acme Pacific Repairs Inc.",
          "types": [
            "Service Companies",
            "Parts Suppliers"
          ],
          "url": "http://localhost:3017/acme-pacific-repairs-inc",
          "place": "Livermore, CA",
          "miles": 13.7,
          "phone": "(510) 252-2070",
          "listedBy": [],
          "cfesa": true,
          "brands": [
            "Rotisol"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          }
        },
        {
          "slug": "east-bay-refrigeration",
          "name": "East Bay Refrigeration",
          "types": [
            "Service Companies"
          ],
          "url": "http://localhost:3017/east-bay-refrigeration",
          "place": "Hayward, CA",
          "miles": 14.5,
          "phone": "510-940-8917",
          "listedBy": [],
          "cfesa": true,
          "brands": [
            "Prince Castle"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          }
        },
        {
          "slug": "dong-vinh-inc-dvres",
          "name": "Dong Vinh, Inc. (DVRES)",
          "types": [
            "Dealers & Distributors"
          ],
          "url": "http://localhost:3017/dong-vinh-inc-dvres",
          "place": "San Jose, CA",
          "miles": 14.7,
          "phone": "408.298.4445",
          "listedBy": [],
          "cfesa": false,
          "brands": [],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          }
        }
      ],
      "notes": [
        "38 matching companies have no mapped location, so distance is unknown and they are left out.",
        "Hours on file for 1 of 16 results; 15 unknown and kept.",
        "Left out 1 closed now by their published hours.",
        "Coverage not confirmed for 15 of 15 results: no confirmed service area is on file. Unknown is not a no.",
        "4 of these companies have a service area on file that is not confirmed yet; it is not used for coverage."
      ],
      "hasMore": true
    }
  },
  "jsonrpc": "2.0",
  "id": 1
}
```
