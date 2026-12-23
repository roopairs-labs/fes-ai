# 06-find_by_brand

`POST http://localhost:5291/mcp/fes`

## Request
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "find_by_brand",
    "arguments": {
      "brand": "Hobart",
      "near": {
        "zip": "94539"
      }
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
        "text": "19 companies link to Hobart; 2 on an issuer's list."
      }
    ],
    "structuredContent": {
      "brand": {
        "slug": "hobart",
        "name": "Hobart"
      },
      "results": [
        {
          "slug": "premier-marketing-group",
          "name": "Premier Marketing Group",
          "types": [
            "Manufacturer Reps"
          ],
          "url": "http://localhost:3017/premier-marketing-group",
          "place": "Sacramento, CA",
          "miles": 80.2,
          "phone": "916-361-9500",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "Aerowerks",
            "Baxter",
            "Berkel",
            "Centerline",
            "Eagle",
            "Gaylord",
            "Hatco",
            "Hobart",
            "IBEX",
            "ITV Ice Machines",
            "Lakeside",
            "Master-Bilt"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "MAFSI rep list (MAFSI Region 22)",
              "assertedBy": "issuer",
              "source": "mafsi",
              "sourceUrl": "https://member.mafsi.org/our-rep-firm-members/premier-region-22",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "ignite-foodservice-solutions",
          "name": "Ignite Foodservice Solutions",
          "types": [
            "Manufacturer Reps"
          ],
          "url": "http://localhost:3017/ignite-foodservice-solutions",
          "place": "Kent, WA",
          "miles": 683.5,
          "phone": "877-835-0122",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "Aerowerks",
            "Alto-Shaam",
            "Arcobaleno",
            "Baxter",
            "Berkel",
            "Centerline",
            "Chill-Rite 32",
            "ColdZone",
            "Cooler Concepts",
            "CounterCraft",
            "Gaylord",
            "Hobart"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "MAFSI rep list (MAFSI Region 25)",
              "assertedBy": "issuer",
              "source": "mafsi",
              "sourceUrl": "https://member.mafsi.org/our-rep-firm-members/ignite-foodservice-solutions-region-25",
              "seenAt": "2026-12-21"
            }
          ]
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
          },
          "evidence": [
            {
              "label": "Company says it services Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "https://bmapplianceservice.com",
              "seenAt": "2026-12-21"
            }
          ]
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
          },
          "evidence": [
            {
              "label": "Company says it sells Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "https://www.calwestservice.com",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "hobart-sales-and-service-traboh-inc",
          "name": "Hobart Sales & Service (Traboh, Inc.)",
          "types": [
            "Service Companies",
            "Dealers & Distributors"
          ],
          "url": "http://localhost:3017/hobart-sales-and-service-traboh-inc",
          "place": "Salinas, CA",
          "miles": 61.3,
          "phone": "831-758-6646",
          "listedBy": [],
          "cfesa": true,
          "brands": [
            "Hobart",
            "Rotisol"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "Company says it sells Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "http://hobart.sc",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "golden-state-equipment-repair",
          "name": "Golden State Equipment Repair",
          "types": [
            "Service Companies"
          ],
          "url": "http://localhost:3017/golden-state-equipment-repair",
          "place": "Rancho Cordova, CA",
          "miles": 84.1,
          "phone": "(916) 971-8678",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "AccuTemp",
            "Alto-Shaam",
            "Berkel",
            "Beverage-Air",
            "Bunn",
            "Cleveland",
            "Cornelius",
            "Delfield",
            "Everpure",
            "Frymaster",
            "Garland",
            "Groen"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "Company says it services Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "https://www.goldenstaterepair.com",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "norcal-food-equipment-hobart-chico",
          "name": "Norcal Food Equipment (Hobart Chico)",
          "types": [
            "Service Companies",
            "Dealers & Distributors"
          ],
          "url": "http://localhost:3017/norcal-food-equipment-hobart-chico",
          "place": "Chico, CA",
          "miles": 155.6,
          "phone": "(530) 342-9092",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "Hobart"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "Company says it sells Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "http://www.hobartchico.com/",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "commercial-appliance-repairs",
          "name": "Commercial Appliance Repairs",
          "types": [
            "Service Companies"
          ],
          "url": "http://localhost:3017/commercial-appliance-repairs",
          "place": "Lompoc, CA",
          "miles": 216,
          "phone": "(805) 896-1725",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "Hobart",
            "Rotisol"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "Company says it services Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "https://foodequipmentcpr.com/",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "premium-appliance-services-llc",
          "name": "Premium Appliance Services LLC",
          "types": [
            "Service Companies"
          ],
          "url": "http://localhost:3017/premium-appliance-services-llc",
          "place": "El Monte, CA",
          "miles": 322.4,
          "phone": "626-275-6311",
          "listedBy": [],
          "cfesa": true,
          "brands": [
            "Accurex",
            "AccuTemp",
            "Alto-Shaam",
            "American Range",
            "Anets",
            "Antunes",
            "APW Wyott",
            "Atlas Metal",
            "Bakers Pride",
            "Beverage-Air",
            "BevLes",
            "BKI"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "Company says it services Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "https://premiumapplianceservices.com",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "stiles-food-equipment",
          "name": "Stiles Food Equipment",
          "types": [
            "Service Companies",
            "Dealers & Distributors",
            "Parts Suppliers"
          ],
          "url": "http://localhost:3017/stiles-food-equipment",
          "place": "Brea, CA",
          "miles": 335.5,
          "phone": "(714) 990-8052",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "American Range",
            "Bakers Pride",
            "Berkel",
            "Blodgett",
            "Cleveland",
            "Doyon",
            "Frymaster",
            "Garland",
            "Groen",
            "Hatco",
            "Henny Penny",
            "Hobart"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "Company says it sells Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "https://stilesfoodequipment.com",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "alex-s-restaurant-equipment",
          "name": "Alex's Restaurant Equipment",
          "types": [
            "Service Companies",
            "Dealers & Distributors"
          ],
          "url": "http://localhost:3017/alex-s-restaurant-equipment",
          "place": "Anaheim, CA",
          "miles": 339.8,
          "phone": "562-424-4032",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "Bakers Pride",
            "Berkel",
            "Hobart",
            "Middleby",
            "Taylor"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "Company says it sells Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "https://alexsre.com/",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "synergy-service",
          "name": "Synergy Service",
          "types": [
            "Service Companies"
          ],
          "url": "http://localhost:3017/synergy-service",
          "place": "Palm Desert, CA",
          "miles": 406.7,
          "phone": "(760) 993-3223",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "Garland",
            "Hobart",
            "Hoshizaki",
            "Manitowoc",
            "Scotsman",
            "Turbo Air",
            "Vulcan"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "Company says it services Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "https://synergyservice.co/commercial-appliance-repair",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "ech-commercial-appliance-repair",
          "name": "ECH Commercial Appliance Repair",
          "types": [
            "Service Companies"
          ],
          "url": "http://localhost:3017/ech-commercial-appliance-repair",
          "place": "San Diego, CA",
          "miles": 426.6,
          "phone": "(619) 642-2444",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "American Range",
            "Beverage-Air",
            "Blodgett",
            "Delfield",
            "Garland",
            "Hobart",
            "Hoshizaki",
            "Manitowoc",
            "Turbo Air",
            "Vulcan"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "Company says it services Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "https://commercial.echappliancerepair.com/",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "total-source-equipment-and-supply",
          "name": "Total Source Equipment & Supply",
          "types": [
            "Manufacturer Reps"
          ],
          "url": "http://localhost:3017/total-source-equipment-and-supply",
          "place": "Phoenix, AZ",
          "miles": 623.7,
          "phone": "602-231-8638",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "American Panel",
            "Baxter",
            "Berkel",
            "Cadco",
            "Citrocasa",
            "Eagle",
            "Fisher",
            "Gaylord",
            "Hobart",
            "IBEX",
            "MadeToDrain",
            "Multiteria"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "Company says it represents Hobart",
              "assertedBy": "company_says",
              "source": "mafsi",
              "sourceUrl": "https://member.mafsi.org/our-rep-firm-members/total-source-equipment--supply",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "cheftech-solutions",
          "name": "ChefTech Solutions",
          "types": [
            "Service Companies"
          ],
          "url": "http://localhost:3017/cheftech-solutions",
          "place": "San Diego, CA",
          "miles": null,
          "phone": "(619) 277-5374",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "Blodgett",
            "Hatco",
            "Hobart",
            "Vulcan"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "Company says it services Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "https://cheftechsolutions.com",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "fix-time",
          "name": "Fix Time",
          "types": [
            "Service Companies"
          ],
          "url": "http://localhost:3017/fix-time",
          "place": "Santa Clarita, CA",
          "miles": null,
          "phone": "(909) 698-8788",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "Beverage-Air",
            "Blodgett",
            "Delfield",
            "Frymaster",
            "Garland",
            "Hobart",
            "Hoshizaki",
            "Ice-O-Matic",
            "Kolpak",
            "Manitowoc",
            "Pitco",
            "Scotsman"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "Company says it services Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "https://www.fixtime.pro/commercial",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "lytle-food-equipment-group",
          "name": "Lytle Food Equipment Group",
          "types": [
            "Service Companies",
            "Dealers & Distributors"
          ],
          "url": "http://localhost:3017/lytle-food-equipment-group",
          "place": "Santa Rosa, CA",
          "miles": null,
          "phone": "707-545-1822",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "Hobart"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "Company says it sells Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "https://www.lytlefeg.com",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "mg-service",
          "name": "MG Service",
          "types": [
            "Service Companies"
          ],
          "url": "http://localhost:3017/mg-service",
          "place": "Anaheim Hills, CA",
          "miles": null,
          "phone": "657-363-7308",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "Alto-Shaam",
            "Bakers Pride",
            "Berkel",
            "Beverage-Air",
            "Blodgett",
            "Cleveland",
            "Cornelius",
            "Electrolux",
            "Frymaster",
            "Garland",
            "Hatco",
            "Heatcraft"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "Company says it services Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "https://mgserviceappliance.com/",
              "seenAt": "2026-12-21"
            }
          ]
        },
        {
          "slug": "supreme-q-service",
          "name": "Supreme Q Service",
          "types": [
            "Service Companies"
          ],
          "url": "http://localhost:3017/supreme-q-service",
          "place": "Glendale, CA",
          "miles": null,
          "phone": "(310) 867-4429",
          "listedBy": [],
          "cfesa": false,
          "brands": [
            "Alto-Shaam",
            "Bakers Pride",
            "Beverage-Air",
            "Garland",
            "Hobart",
            "Hoshizaki",
            "Manitowoc",
            "Pitco",
            "Rational",
            "Southbend",
            "Traulsen",
            "True"
          ],
          "coverage": {
            "state": "unknown",
            "reason": "Coverage not confirmed",
            "via": null,
            "evidence": null
          },
          "evidence": [
            {
              "label": "Company says it services Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "https://supremeqtech.com/",
              "seenAt": "2026-12-21"
            }
          ]
        }
      ],
      "notes": [
        "Coverage not confirmed for 19 of 19 results: no confirmed service area is on file. Unknown is not a no.",
        "8 of these companies have a service area on file that is not confirmed yet; it is not used for coverage."
      ],
      "hasMore": false
    }
  },
  "jsonrpc": "2.0",
  "id": 1
}
```
