# 03-nearby

`POST http://localhost:5291/mcp/fes`

## Request
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "nearby",
    "arguments": {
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
        "text": "11 service-companies within 50 mi of ZIP 94539."
      }
    ],
    "structuredContent": {
      "origin": {
        "label": "ZIP 94539",
        "lng": -121.911891,
        "lat": 37.516292
      },
      "results": [
        {
          "slug": "united-service-technologies-inc",
          "name": "United Service Technologies, Inc",
          "types": [
            "Service Companies"
          ],
          "url": "http://localhost:3017/united-service-technologies-inc",
          "place": "Fremont, CA",
          "miles": 3.4,
          "phone": "714-630-3569",
          "listedBy": [
            "Jackson"
          ],
          "cfesa": true,
          "brands": [
            "Jackson"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          }
        },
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
          "slug": "c-and-s-food-equipment-services",
          "name": "C & S Food Equipment Services",
          "types": [
            "Service Companies"
          ],
          "url": "http://localhost:3017/c-and-s-food-equipment-services",
          "place": "San Leandro, CA",
          "miles": 20.3,
          "phone": "510-816-2865",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "Cleveland",
            "Convotherm",
            "CREM",
            "Frymaster",
            "Garland",
            "Henny Penny",
            "Keating",
            "Lincoln",
            "Montague",
            "Multiplex",
            "Nieco",
            "Pitco"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          }
        },
        {
          "slug": "p-and-d-appliance",
          "name": "P&D Appliance",
          "types": [
            "Service Companies",
            "Parts Suppliers"
          ],
          "url": "http://localhost:3017/p-and-d-appliance",
          "place": "South San Francisco, CA",
          "miles": 28,
          "phone": "650-635-1900",
          "listedBy": [
            "Jackson"
          ],
          "cfesa": false,
          "brands": [
            "APW Wyott",
            "Jackson",
            "Nieco",
            "Prince Castle",
            "Rotisol",
            "Royal Range"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          }
        },
        {
          "slug": "j-a-z-restaurant-equipment",
          "name": "J.A.Z. Restaurant Equipment",
          "types": [
            "Service Companies",
            "Dealers & Distributors"
          ],
          "url": "http://localhost:3017/j-a-z-restaurant-equipment",
          "place": "San Francisco, CA",
          "miles": 30.5,
          "phone": "(415) 285-7995",
          "listedBy": [],
          "cfesa": false,
          "brands": [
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
          "slug": "mas-service",
          "name": "MAS Service",
          "types": [
            "Service Companies"
          ],
          "url": "http://localhost:3017/mas-service",
          "place": "Antioch, CA",
          "miles": 31.9,
          "phone": "(888) 314-0451",
          "listedBy": [],
          "cfesa": false,
          "brands": [],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          }
        },
        {
          "slug": "k-doving-company",
          "name": "K. Doving Company",
          "types": [
            "Service Companies"
          ],
          "url": "http://localhost:3017/k-doving-company",
          "place": "San Francisco, CA",
          "miles": 32.6,
          "phone": "415-861-6694",
          "listedBy": [],
          "cfesa": false,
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
          "slug": "pacific-standard-service",
          "name": "Pacific Standard Service",
          "types": [
            "Service Companies",
            "Parts Suppliers"
          ],
          "url": "http://localhost:3017/pacific-standard-service",
          "place": "Albany, CA",
          "miles": 33.4,
          "phone": "866-531-9580",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "Alto-Shaam",
            "American Range",
            "Antunes",
            "APW Wyott",
            "Blodgett",
            "Frymaster",
            "Garland",
            "Hatco",
            "Jade",
            "Marsal",
            "Merrychef",
            "Moffat"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          }
        }
      ],
      "notes": [
        "Coverage not confirmed for 11 of 11 results: no confirmed service area is on file. Unknown is not a no.",
        "3 of these companies have a service area on file that is not confirmed yet; it is not used for coverage."
      ]
    }
  },
  "jsonrpc": "2.0",
  "id": 1
}
```
