# 08-get_brand

`POST http://localhost:5291/mcp/fes`

## Request
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "get_brand",
    "arguments": {
      "slug": "hobart",
      "state": "CA"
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
        "text": "Hobart: 0 listed servicers, 10 say they service it, 1 rep regions."
      }
    ],
    "structuredContent": {
      "brand": {
        "slug": "hobart",
        "name": "Hobart",
        "url": "http://localhost:3017/brands/hobart"
      },
      "owner": {
        "slug": "hobart",
        "name": "Hobart"
      },
      "aliases": [],
      "servicers": {
        "listedBy": [],
        "companySays": [
          {
            "slug": "bay-master-appliance-services",
            "name": "Bay Master Appliance Services",
            "place": "Santa Clara, CA",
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
            "slug": "cheftech-solutions",
            "name": "ChefTech Solutions",
            "place": "San Diego, CA",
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
            "slug": "commercial-appliance-repairs",
            "name": "Commercial Appliance Repairs",
            "place": "Lompoc, CA",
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
            "slug": "ech-commercial-appliance-repair",
            "name": "ECH Commercial Appliance Repair",
            "place": "San Diego, CA",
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
            "slug": "fix-time",
            "name": "Fix Time",
            "place": "Santa Clarita, CA",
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
            "slug": "golden-state-equipment-repair",
            "name": "Golden State Equipment Repair",
            "place": "Rancho Cordova, CA",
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
            "slug": "mg-service",
            "name": "MG Service",
            "place": "Anaheim Hills, CA",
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
            "slug": "premium-appliance-services-llc",
            "name": "Premium Appliance Services LLC",
            "place": "El Monte, CA",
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
            "slug": "supreme-q-service",
            "name": "Supreme Q Service",
            "place": "Glendale, CA",
            "evidence": [
              {
                "label": "Company says it services Hobart",
                "assertedBy": "company_says",
                "source": "company_site",
                "sourceUrl": "https://supremeqtech.com/",
                "seenAt": "2026-12-21"
              }
            ]
          },
          {
            "slug": "synergy-service",
            "name": "Synergy Service",
            "place": "Palm Desert, CA",
            "evidence": [
              {
                "label": "Company says it services Hobart",
                "assertedBy": "company_says",
                "source": "company_site",
                "sourceUrl": "https://synergyservice.co/commercial-appliance-repair",
                "seenAt": "2026-12-21"
              }
            ]
          }
        ]
      },
      "repsByRegion": [
        {
          "region": "MAFSI Region 22",
          "companies": [
            {
              "slug": "premier-marketing-group",
              "name": "Premier Marketing Group",
              "place": "Sacramento, CA",
              "evidence": [
                {
                  "label": "MAFSI rep list (MAFSI Region 22)",
                  "assertedBy": "issuer",
                  "source": "mafsi",
                  "sourceUrl": "https://member.mafsi.org/our-rep-firm-members/premier-region-22",
                  "seenAt": "2026-12-21"
                }
              ]
            }
          ]
        }
      ],
      "partsSources": [],
      "dealers": [
        {
          "slug": "alex-s-restaurant-equipment",
          "name": "Alex's Restaurant Equipment",
          "place": "Anaheim, CA",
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
          "slug": "cal-west-service-inc",
          "name": "Cal West Service Inc",
          "place": "Dublin, CA",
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
          "place": "Salinas, CA",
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
          "slug": "lytle-food-equipment-group",
          "name": "Lytle Food Equipment Group",
          "place": "Santa Rosa, CA",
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
          "slug": "norcal-food-equipment-hobart-chico",
          "name": "Norcal Food Equipment (Hobart Chico)",
          "place": "Chico, CA",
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
          "slug": "stiles-food-equipment",
          "name": "Stiles Food Equipment",
          "place": "Brea, CA",
          "evidence": [
            {
              "label": "Company says it sells Hobart",
              "assertedBy": "company_says",
              "source": "company_site",
              "sourceUrl": "https://stilesfoodequipment.com",
              "seenAt": "2026-12-21"
            }
          ]
        }
      ],
      "notes": [
        "No Hobart service list is on file, so no company reads \"Listed by Hobart\"."
      ]
    }
  },
  "jsonrpc": "2.0",
  "id": 1
}
```
