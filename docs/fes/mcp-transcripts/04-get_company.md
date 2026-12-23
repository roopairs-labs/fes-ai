# 04-get_company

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
      "slug": "united-service-technologies-inc"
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
        "text": "United Service Technologies, Inc: 7 public locations, 1 brand links, 0 confirmed service areas."
      }
    ],
    "structuredContent": {
      "company": {
        "slug": "united-service-technologies-inc",
        "name": "United Service Technologies, Inc",
        "types": [
          "Service Companies"
        ],
        "url": "http://localhost:3017/united-service-technologies-inc",
        "websiteUrl": "https://www.ustservice.com",
        "description": "Services commercial cooking equipment from Lathrop, CA. Listed in the CFESA service locator.",
        "place": "Lathrop, CA",
        "listedBy": [
          "Jackson"
        ],
        "cfesa": true
      },
      "locations": [
        {
          "id": "iwbv51o6o0w7uyb8k1cngltr",
          "kind": "headquarters",
          "address": "17806 Murphy Parkway, Lathrop, CA 95330",
          "lng": -121.29243456286,
          "lat": 37.803021560456,
          "phone": "714-630-3569",
          "hours": {
            "state": "not_confirmed",
            "text": "Hours not confirmed"
          }
        },
        {
          "id": "pgmoqt2i9pff0z0trafqssfs",
          "kind": "branch",
          "address": "720 S Milliken Ave, Suite A, Ontario, CA 91761",
          "lng": -117.558248645398,
          "lat": 34.057123237136,
          "phone": "800.597.8060",
          "hours": {
            "state": "as_published",
            "text": "M - F 7:00a - 4:00p",
            "openNow": "closed",
            "evidence": {
              "label": "Hours as published by the source",
              "assertedBy": "issuer",
              "source": "jackson_wws",
              "sourceUrl": "https://www.jacksonwws.com/find-an-agent/",
              "seenAt": "2026-12-21"
            }
          }
        },
        {
          "id": "fsq1uoq2jh5pb4fixd20w73q",
          "kind": "branch",
          "address": "24119 Lenze Road Suite E, Spring, TX 77389",
          "lng": -95.53245289,
          "lat": 30.10848848,
          "phone": "800.597.8060",
          "hours": {
            "state": "as_published",
            "text": "M - F 7:00a - 4:00p",
            "openNow": "closed",
            "evidence": {
              "label": "Hours as published by the source",
              "assertedBy": "issuer",
              "source": "jackson_wws",
              "sourceUrl": "https://www.jacksonwws.com/find-an-agent/",
              "seenAt": "2026-12-21"
            }
          }
        },
        {
          "id": "hk1ezuwjceqrf5qi904xtz2z",
          "kind": "branch",
          "address": "381 W Byrd Blvd, Universal City, TX 78148",
          "lng": -98.29340458952166,
          "lat": 29.54661834683158,
          "phone": "800.597.8060",
          "hours": {
            "state": "as_published",
            "text": "M - F 7:00a - 4:00p",
            "openNow": "closed",
            "evidence": {
              "label": "Hours as published by the source",
              "assertedBy": "issuer",
              "source": "jackson_wws",
              "sourceUrl": "https://www.jacksonwws.com/find-an-agent/",
              "seenAt": "2026-12-21"
            }
          }
        },
        {
          "id": "pygz5atb9wxbyj7uzm2ibw0h",
          "kind": "branch",
          "address": "48521 Warm Springs Blvd #313, Fremont, CA 94539",
          "lng": -121.9181885,
          "lat": 37.46728097,
          "phone": "800.597.8060",
          "hours": {
            "state": "as_published",
            "text": "M - F 7:00a - 4:00p",
            "openNow": "closed",
            "evidence": {
              "label": "Hours as published by the source",
              "assertedBy": "issuer",
              "source": "jackson_wws",
              "sourceUrl": "https://www.jacksonwws.com/find-an-agent/",
              "seenAt": "2026-12-21"
            }
          }
        },
        {
          "id": "jrkxb8ia55eu7ls8kpqihnxf",
          "kind": "branch",
          "address": "665 E Jones, Lewisville, TX 75057",
          "lng": -97.00917072,
          "lat": 33.06451556,
          "phone": "800.597.8060",
          "hours": {
            "state": "as_published",
            "text": "M - F 7:00a - 4:00p",
            "openNow": "closed",
            "evidence": {
              "label": "Hours as published by the source",
              "assertedBy": "issuer",
              "source": "jackson_wws",
              "sourceUrl": "https://www.jacksonwws.com/find-an-agent/",
              "seenAt": "2026-12-21"
            }
          }
        },
        {
          "id": "anhyeh6ld2rys2uwmj5reehi",
          "kind": "branch",
          "address": "8245 Ronson Rd, STE E, San Diego, CA 92111",
          "lng": -117.1464118,
          "lat": 32.82816836,
          "phone": "800.597.8060",
          "hours": {
            "state": "as_published",
            "text": "M - F 7:00a - 4:00p",
            "openNow": "closed",
            "evidence": {
              "label": "Hours as published by the source",
              "assertedBy": "issuer",
              "source": "jackson_wws",
              "sourceUrl": "https://www.jacksonwws.com/find-an-agent/",
              "seenAt": "2026-12-21"
            }
          }
        }
      ],
      "contacts": [
        {
          "phone": "714-630-3569",
          "email": null,
          "purpose": "Main"
        },
        {
          "phone": null,
          "email": "[email on public profile]",
          "purpose": "Main"
        }
      ],
      "brands": [
        {
          "brand": "Jackson",
          "relation": "listed_by",
          "evidence": {
            "label": "Listed by Jackson",
            "assertedBy": "issuer",
            "source": "jackson_wws",
            "sourceUrl": "https://www.jacksonwws.com/find-an-agent/",
            "seenAt": "2026-12-21"
          }
        }
      ],
      "memberships": [
        {
          "label": "CFESA member",
          "assertedBy": "issuer",
          "source": "cfesa",
          "sourceUrl": "https://cfesa.com/directory/united-service-technologies-inc/",
          "seenAt": "2026-12-21"
        }
      ],
      "serviceAreas": [],
      "credentials": [],
      "sources": [
        {
          "label": "Seen on census_geocoder",
          "assertedBy": "issuer",
          "source": "census_geocoder",
          "sourceUrl": "https://geocoding.geo.census.gov/geocoder/geographies/addressbatch",
          "seenAt": "2026-12-21"
        },
        {
          "label": "Seen on census_geocoder",
          "assertedBy": "issuer",
          "source": "census_geocoder",
          "sourceUrl": "https://geocoding.geo.census.gov/geocoder/geographies/addressbatch?benchmark=Public_AR_Current&vintage=Census2020_Current",
          "seenAt": "2026-12-21"
        },
        {
          "label": "Seen on cfesa",
          "assertedBy": "issuer",
          "source": "cfesa",
          "sourceUrl": "https://cfesa.com/directory/united-service-technologies-inc/",
          "seenAt": "2026-12-21"
        },
        {
          "label": "Seen on company_site",
          "assertedBy": "company_says",
          "source": "company_site",
          "sourceUrl": "https://www.ustservice.com/contact",
          "seenAt": "2026-12-21"
        },
        {
          "label": "Seen on company_site",
          "assertedBy": "company_says",
          "source": "company_site",
          "sourceUrl": "https://www.ustservice.com",
          "seenAt": "2026-12-21"
        },
        {
          "label": "Seen on jackson_wws",
          "assertedBy": "issuer",
          "source": "jackson_wws",
          "sourceUrl": "https://www.jacksonwws.com/find-an-agent/",
          "seenAt": "2026-12-21"
        },
        {
          "label": "Seen on jackson_wws",
          "assertedBy": "issuer",
          "source": "jackson_wws",
          "sourceUrl": "https://www.jacksonwws.com/find-an-agent/",
          "seenAt": "2026-12-21"
        },
        {
          "label": "Seen on jackson_wws",
          "assertedBy": "issuer",
          "source": "jackson_wws",
          "sourceUrl": "https://www.jacksonwws.com/find-an-agent/",
          "seenAt": "2026-12-21"
        },
        {
          "label": "Seen on jackson_wws",
          "assertedBy": "issuer",
          "source": "jackson_wws",
          "sourceUrl": "https://www.jacksonwws.com/find-an-agent/",
          "seenAt": "2026-12-21"
        },
        {
          "label": "Seen on jackson_wws",
          "assertedBy": "issuer",
          "source": "jackson_wws",
          "sourceUrl": "https://www.jacksonwws.com/find-an-agent/",
          "seenAt": "2026-12-21"
        },
        {
          "label": "Seen on jackson_wws",
          "assertedBy": "issuer",
          "source": "jackson_wws",
          "sourceUrl": "https://www.jacksonwws.com/find-an-agent/",
          "seenAt": "2026-12-21"
        }
      ],
      "family": {
        "parent": null,
        "children": []
      },
      "notes": [
        "No service area on file, so coverage is unknown."
      ]
    }
  },
  "jsonrpc": "2.0",
  "id": 1
}
```
