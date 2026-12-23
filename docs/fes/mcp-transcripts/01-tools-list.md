# 01-tools-list

`POST http://localhost:5291/mcp/fes`

## Request
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/list",
  "params": {}
}
```
## Response
```json
{
  "result": {
    "tools": [
      {
        "name": "search_companies",
        "title": "Search companies",
        "description": "Find published companies by words, type, brand and place. A filter the data can't answer (hours, coverage) never drops a result; it adds a note instead.",
        "inputSchema": {
          "type": "object",
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "properties": {
            "query": {
              "description": "Words in the company's name or description",
              "type": "string",
              "maxLength": 200
            },
            "type": {
              "type": "string",
              "enum": [
                "service-companies",
                "manufacturers",
                "manufacturer-reps",
                "dealers-and-distributors",
                "parts-suppliers",
                "consultants",
                "associations"
              ]
            },
            "brand": {
              "description": "Brand slug, name or alias",
              "type": "string",
              "maxLength": 100
            },
            "near": {
              "anyOf": [
                {
                  "type": "object",
                  "properties": {
                    "zip": {
                      "type": "string",
                      "pattern": "^\\d{5}$"
                    }
                  },
                  "required": [
                    "zip"
                  ]
                },
                {
                  "type": "object",
                  "properties": {
                    "lat": {
                      "type": "number",
                      "minimum": -90,
                      "maximum": 90
                    },
                    "lng": {
                      "type": "number",
                      "minimum": -180,
                      "maximum": 180
                    }
                  },
                  "required": [
                    "lat",
                    "lng"
                  ]
                },
                {
                  "type": "object",
                  "properties": {
                    "place": {
                      "type": "string",
                      "minLength": 2,
                      "maxLength": 200,
                      "description": "\"Fresno, CA\" or a street address"
                    }
                  },
                  "required": [
                    "place"
                  ]
                }
              ]
            },
            "radiusMiles": {
              "default": 50,
              "type": "integer",
              "minimum": 5,
              "maximum": 250
            },
            "openNow": {
              "type": "boolean"
            },
            "limit": {
              "default": 10,
              "type": "integer",
              "minimum": 1,
              "maximum": 25
            }
          }
        },
        "annotations": {
          "title": "Search companies",
          "readOnlyHint": true,
          "destructiveHint": false,
          "idempotentHint": true,
          "openWorldHint": false
        },
        "outputSchema": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "type": "object",
          "properties": {
            "results": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "slug": {
                    "type": "string"
                  },
                  "name": {
                    "type": "string"
                  },
                  "types": {
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "url": {
                    "type": "string"
                  },
                  "place": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "miles": {
                    "type": [
                      "number",
                      "null"
                    ]
                  },
                  "phone": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "listedBy": {
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "cfesa": {
                    "type": "boolean"
                  },
                  "brands": {
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "coverage": {
                    "type": "object",
                    "properties": {
                      "state": {
                        "type": "string",
                        "enum": [
                          "covered",
                          "edge",
                          "not_listed",
                          "unknown"
                        ]
                      },
                      "reason": {
                        "type": "string"
                      },
                      "via": {
                        "anyOf": [
                          {
                            "type": "string",
                            "enum": [
                              "zip",
                              "county",
                              "radius",
                              "state"
                            ]
                          },
                          {
                            "type": "null"
                          }
                        ]
                      },
                      "evidence": {
                        "anyOf": [
                          {
                            "type": "object",
                            "properties": {
                              "label": {
                                "type": "string"
                              },
                              "assertedBy": {
                                "type": "string",
                                "enum": [
                                  "issuer",
                                  "company_says",
                                  "owner_submitted",
                                  "admin",
                                  "third_party"
                                ]
                              },
                              "source": {
                                "type": [
                                  "string",
                                  "null"
                                ]
                              },
                              "sourceUrl": {
                                "type": [
                                  "string",
                                  "null"
                                ]
                              },
                              "seenAt": {
                                "type": [
                                  "string",
                                  "null"
                                ]
                              }
                            },
                            "required": [
                              "label",
                              "assertedBy",
                              "source",
                              "sourceUrl",
                              "seenAt"
                            ],
                            "additionalProperties": false
                          },
                          {
                            "type": "null"
                          }
                        ]
                      }
                    },
                    "required": [
                      "state",
                      "reason",
                      "via",
                      "evidence"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "slug",
                  "name",
                  "types",
                  "url",
                  "place",
                  "miles",
                  "phone",
                  "listedBy",
                  "cfesa",
                  "brands"
                ],
                "additionalProperties": false
              }
            },
            "notes": {
              "type": "array",
              "items": {
                "type": "string"
              },
              "description": "What the data could not answer, in plain words"
            },
            "hasMore": {
              "type": "boolean"
            }
          },
          "required": [
            "results",
            "notes",
            "hasMore"
          ],
          "additionalProperties": false
        }
      },
      {
        "name": "nearby",
        "title": "Companies near a ZIP",
        "description": "Companies with a public location near a ZIP code, confirmed coverage first, then by distance. Defaults to service companies within 50 miles.",
        "inputSchema": {
          "type": "object",
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "properties": {
            "zip": {
              "type": "string",
              "pattern": "^\\d{5}$"
            },
            "type": {
              "default": "service-companies",
              "type": "string",
              "enum": [
                "service-companies",
                "manufacturers",
                "manufacturer-reps",
                "dealers-and-distributors",
                "parts-suppliers",
                "consultants",
                "associations"
              ]
            },
            "radiusMiles": {
              "default": 50,
              "type": "integer",
              "minimum": 5,
              "maximum": 250
            },
            "limit": {
              "default": 20,
              "type": "integer",
              "minimum": 1,
              "maximum": 25
            }
          },
          "required": [
            "zip"
          ]
        },
        "annotations": {
          "title": "Companies near a ZIP",
          "readOnlyHint": true,
          "destructiveHint": false,
          "idempotentHint": true,
          "openWorldHint": false
        },
        "outputSchema": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "type": "object",
          "properties": {
            "origin": {
              "type": "object",
              "properties": {
                "label": {
                  "type": "string"
                },
                "lng": {
                  "type": "number"
                },
                "lat": {
                  "type": "number"
                }
              },
              "required": [
                "label",
                "lng",
                "lat"
              ],
              "additionalProperties": false
            },
            "results": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "slug": {
                    "type": "string"
                  },
                  "name": {
                    "type": "string"
                  },
                  "types": {
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "url": {
                    "type": "string"
                  },
                  "place": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "miles": {
                    "type": [
                      "number",
                      "null"
                    ]
                  },
                  "phone": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "listedBy": {
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "cfesa": {
                    "type": "boolean"
                  },
                  "brands": {
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "coverage": {
                    "type": "object",
                    "properties": {
                      "state": {
                        "type": "string",
                        "enum": [
                          "covered",
                          "edge",
                          "not_listed",
                          "unknown"
                        ]
                      },
                      "reason": {
                        "type": "string"
                      },
                      "via": {
                        "anyOf": [
                          {
                            "type": "string",
                            "enum": [
                              "zip",
                              "county",
                              "radius",
                              "state"
                            ]
                          },
                          {
                            "type": "null"
                          }
                        ]
                      },
                      "evidence": {
                        "anyOf": [
                          {
                            "type": "object",
                            "properties": {
                              "label": {
                                "type": "string"
                              },
                              "assertedBy": {
                                "type": "string",
                                "enum": [
                                  "issuer",
                                  "company_says",
                                  "owner_submitted",
                                  "admin",
                                  "third_party"
                                ]
                              },
                              "source": {
                                "type": [
                                  "string",
                                  "null"
                                ]
                              },
                              "sourceUrl": {
                                "type": [
                                  "string",
                                  "null"
                                ]
                              },
                              "seenAt": {
                                "type": [
                                  "string",
                                  "null"
                                ]
                              }
                            },
                            "required": [
                              "label",
                              "assertedBy",
                              "source",
                              "sourceUrl",
                              "seenAt"
                            ],
                            "additionalProperties": false
                          },
                          {
                            "type": "null"
                          }
                        ]
                      }
                    },
                    "required": [
                      "state",
                      "reason",
                      "via",
                      "evidence"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "slug",
                  "name",
                  "types",
                  "url",
                  "place",
                  "miles",
                  "phone",
                  "listedBy",
                  "cfesa",
                  "brands"
                ],
                "additionalProperties": false
              }
            },
            "notes": {
              "type": "array",
              "items": {
                "type": "string"
              },
              "description": "What the data could not answer, in plain words"
            }
          },
          "required": [
            "origin",
            "results",
            "notes"
          ],
          "additionalProperties": false
        }
      },
      {
        "name": "get_company",
        "title": "Get a company",
        "description": "One company's full public record: locations with hours, contacts, brands with evidence, memberships, service areas, sources and parent or child companies.",
        "inputSchema": {
          "type": "object",
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "properties": {
            "slug": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            }
          },
          "required": [
            "slug"
          ]
        },
        "annotations": {
          "title": "Get a company",
          "readOnlyHint": true,
          "destructiveHint": false,
          "idempotentHint": true,
          "openWorldHint": false
        },
        "outputSchema": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "type": "object",
          "properties": {
            "company": {
              "type": "object",
              "properties": {
                "slug": {
                  "type": "string"
                },
                "name": {
                  "type": "string"
                },
                "types": {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                },
                "url": {
                  "type": "string"
                },
                "websiteUrl": {
                  "type": [
                    "string",
                    "null"
                  ]
                },
                "description": {
                  "type": [
                    "string",
                    "null"
                  ]
                },
                "place": {
                  "type": [
                    "string",
                    "null"
                  ]
                },
                "listedBy": {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                },
                "cfesa": {
                  "type": "boolean"
                }
              },
              "required": [
                "slug",
                "name",
                "types",
                "url",
                "websiteUrl",
                "description",
                "place",
                "listedBy",
                "cfesa"
              ],
              "additionalProperties": false
            },
            "locations": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string"
                  },
                  "kind": {
                    "type": "string"
                  },
                  "address": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "lng": {
                    "type": [
                      "number",
                      "null"
                    ]
                  },
                  "lat": {
                    "type": [
                      "number",
                      "null"
                    ]
                  },
                  "phone": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "hours": {
                    "oneOf": [
                      {
                        "type": "object",
                        "properties": {
                          "state": {
                            "type": "string",
                            "const": "as_published"
                          },
                          "text": {
                            "type": "string"
                          },
                          "openNow": {
                            "type": "string",
                            "enum": [
                              "open",
                              "closed",
                              "unknown"
                            ]
                          },
                          "evidence": {
                            "type": "object",
                            "properties": {
                              "label": {
                                "type": "string"
                              },
                              "assertedBy": {
                                "type": "string",
                                "enum": [
                                  "issuer",
                                  "company_says",
                                  "owner_submitted",
                                  "admin",
                                  "third_party"
                                ]
                              },
                              "source": {
                                "type": [
                                  "string",
                                  "null"
                                ]
                              },
                              "sourceUrl": {
                                "type": [
                                  "string",
                                  "null"
                                ]
                              },
                              "seenAt": {
                                "type": [
                                  "string",
                                  "null"
                                ]
                              }
                            },
                            "required": [
                              "label",
                              "assertedBy",
                              "source",
                              "sourceUrl",
                              "seenAt"
                            ],
                            "additionalProperties": false
                          }
                        },
                        "required": [
                          "state",
                          "text",
                          "openNow",
                          "evidence"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "object",
                        "properties": {
                          "state": {
                            "type": "string",
                            "const": "not_confirmed"
                          },
                          "text": {
                            "type": "string",
                            "const": "Hours not confirmed"
                          }
                        },
                        "required": [
                          "state",
                          "text"
                        ],
                        "additionalProperties": false
                      }
                    ]
                  }
                },
                "required": [
                  "id",
                  "kind",
                  "address",
                  "lng",
                  "lat",
                  "phone",
                  "hours"
                ],
                "additionalProperties": false
              }
            },
            "contacts": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "phone": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "email": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "purpose": {
                    "type": "string"
                  }
                },
                "required": [
                  "phone",
                  "email",
                  "purpose"
                ],
                "additionalProperties": false
              }
            },
            "brands": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "brand": {
                    "type": "string"
                  },
                  "relation": {
                    "type": "string",
                    "enum": [
                      "services",
                      "listed_by",
                      "reps",
                      "parts",
                      "sells"
                    ]
                  },
                  "evidence": {
                    "type": "object",
                    "properties": {
                      "label": {
                        "type": "string"
                      },
                      "assertedBy": {
                        "type": "string",
                        "enum": [
                          "issuer",
                          "company_says",
                          "owner_submitted",
                          "admin",
                          "third_party"
                        ]
                      },
                      "source": {
                        "type": [
                          "string",
                          "null"
                        ]
                      },
                      "sourceUrl": {
                        "type": [
                          "string",
                          "null"
                        ]
                      },
                      "seenAt": {
                        "type": [
                          "string",
                          "null"
                        ]
                      }
                    },
                    "required": [
                      "label",
                      "assertedBy",
                      "source",
                      "sourceUrl",
                      "seenAt"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "brand",
                  "relation",
                  "evidence"
                ],
                "additionalProperties": false
              }
            },
            "memberships": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "label": {
                    "type": "string"
                  },
                  "assertedBy": {
                    "type": "string",
                    "enum": [
                      "issuer",
                      "company_says",
                      "owner_submitted",
                      "admin",
                      "third_party"
                    ]
                  },
                  "source": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "sourceUrl": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "seenAt": {
                    "type": [
                      "string",
                      "null"
                    ]
                  }
                },
                "required": [
                  "label",
                  "assertedBy",
                  "source",
                  "sourceUrl",
                  "seenAt"
                ],
                "additionalProperties": false
              }
            },
            "serviceAreas": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "kind": {
                    "type": "string",
                    "enum": [
                      "zip",
                      "county",
                      "radius",
                      "state"
                    ]
                  },
                  "summary": {
                    "type": "string"
                  },
                  "evidence": {
                    "type": "object",
                    "properties": {
                      "label": {
                        "type": "string"
                      },
                      "assertedBy": {
                        "type": "string",
                        "enum": [
                          "issuer",
                          "company_says",
                          "owner_submitted",
                          "admin",
                          "third_party"
                        ]
                      },
                      "source": {
                        "type": [
                          "string",
                          "null"
                        ]
                      },
                      "sourceUrl": {
                        "type": [
                          "string",
                          "null"
                        ]
                      },
                      "seenAt": {
                        "type": [
                          "string",
                          "null"
                        ]
                      }
                    },
                    "required": [
                      "label",
                      "assertedBy",
                      "source",
                      "sourceUrl",
                      "seenAt"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "kind",
                  "summary",
                  "evidence"
                ],
                "additionalProperties": false
              }
            },
            "credentials": {
              "type": "array",
              "items": {
                "not": {}
              }
            },
            "sources": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "label": {
                    "type": "string"
                  },
                  "assertedBy": {
                    "type": "string",
                    "enum": [
                      "issuer",
                      "company_says",
                      "owner_submitted",
                      "admin",
                      "third_party"
                    ]
                  },
                  "source": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "sourceUrl": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "seenAt": {
                    "type": [
                      "string",
                      "null"
                    ]
                  }
                },
                "required": [
                  "label",
                  "assertedBy",
                  "source",
                  "sourceUrl",
                  "seenAt"
                ],
                "additionalProperties": false
              }
            },
            "family": {
              "type": "object",
              "properties": {
                "parent": {
                  "anyOf": [
                    {
                      "type": "object",
                      "properties": {
                        "slug": {
                          "type": "string"
                        },
                        "name": {
                          "type": "string"
                        }
                      },
                      "required": [
                        "slug",
                        "name"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "null"
                    }
                  ]
                },
                "children": {
                  "type": "array",
                  "items": {
                    "type": "object",
                    "properties": {
                      "slug": {
                        "type": "string"
                      },
                      "name": {
                        "type": "string"
                      }
                    },
                    "required": [
                      "slug",
                      "name"
                    ],
                    "additionalProperties": false
                  }
                }
              },
              "required": [
                "parent",
                "children"
              ],
              "additionalProperties": false
            },
            "notes": {
              "type": "array",
              "items": {
                "type": "string"
              },
              "description": "What the data could not answer, in plain words"
            }
          },
          "required": [
            "company",
            "locations",
            "contacts",
            "brands",
            "memberships",
            "serviceAreas",
            "credentials",
            "sources",
            "family",
            "notes"
          ],
          "additionalProperties": false
        }
      },
      {
        "name": "check_coverage",
        "title": "Check coverage",
        "description": "Whether a company's confirmed service area includes a ZIP or place: covered, edge, not_listed or unknown. Unknown means no confirmed area is on file, not a no.",
        "inputSchema": {
          "type": "object",
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "properties": {
            "slug": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            },
            "zip": {
              "type": "string",
              "pattern": "^\\d{5}$"
            },
            "place": {
              "type": "string",
              "minLength": 2,
              "maxLength": 200
            }
          },
          "required": [
            "slug"
          ]
        },
        "annotations": {
          "title": "Check coverage",
          "readOnlyHint": true,
          "destructiveHint": false,
          "idempotentHint": true,
          "openWorldHint": false
        },
        "outputSchema": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "type": "object",
          "properties": {
            "coverage": {
              "type": "object",
              "properties": {
                "state": {
                  "type": "string",
                  "enum": [
                    "covered",
                    "edge",
                    "not_listed",
                    "unknown"
                  ]
                },
                "reason": {
                  "type": "string"
                },
                "via": {
                  "anyOf": [
                    {
                      "type": "string",
                      "enum": [
                        "zip",
                        "county",
                        "radius",
                        "state"
                      ]
                    },
                    {
                      "type": "null"
                    }
                  ]
                },
                "evidence": {
                  "anyOf": [
                    {
                      "type": "object",
                      "properties": {
                        "label": {
                          "type": "string"
                        },
                        "assertedBy": {
                          "type": "string",
                          "enum": [
                            "issuer",
                            "company_says",
                            "owner_submitted",
                            "admin",
                            "third_party"
                          ]
                        },
                        "source": {
                          "type": [
                            "string",
                            "null"
                          ]
                        },
                        "sourceUrl": {
                          "type": [
                            "string",
                            "null"
                          ]
                        },
                        "seenAt": {
                          "type": [
                            "string",
                            "null"
                          ]
                        }
                      },
                      "required": [
                        "label",
                        "assertedBy",
                        "source",
                        "sourceUrl",
                        "seenAt"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "null"
                    }
                  ]
                }
              },
              "required": [
                "state",
                "reason",
                "via",
                "evidence"
              ],
              "additionalProperties": false
            },
            "nearestBranch": {
              "anyOf": [
                {
                  "type": "object",
                  "properties": {
                    "label": {
                      "type": "string"
                    },
                    "miles": {
                      "type": "number"
                    }
                  },
                  "required": [
                    "label",
                    "miles"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "null"
                }
              ]
            },
            "notes": {
              "type": "array",
              "items": {
                "type": "string"
              },
              "description": "What the data could not answer, in plain words"
            }
          },
          "required": [
            "coverage",
            "nearestBranch",
            "notes"
          ],
          "additionalProperties": false
        }
      },
      {
        "name": "find_by_brand",
        "title": "Find companies by brand",
        "description": "Companies linked to a brand, with the evidence for each link, issuer lists (OEM service lists, MAFSI rep lists) first. Filter by relation, state or ZIP.",
        "inputSchema": {
          "type": "object",
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "properties": {
            "brand": {
              "type": "string",
              "minLength": 1,
              "maxLength": 100,
              "description": "Brand slug, name or alias"
            },
            "relation": {
              "type": "string",
              "enum": [
                "services",
                "listed_by",
                "reps",
                "parts",
                "sells"
              ]
            },
            "state": {
              "type": "string",
              "pattern": "^[A-Za-z]{2}$"
            },
            "near": {
              "type": "object",
              "properties": {
                "zip": {
                  "type": "string",
                  "pattern": "^\\d{5}$"
                }
              },
              "required": [
                "zip"
              ]
            },
            "limit": {
              "default": 25,
              "type": "integer",
              "minimum": 1,
              "maximum": 25
            }
          },
          "required": [
            "brand"
          ]
        },
        "annotations": {
          "title": "Find companies by brand",
          "readOnlyHint": true,
          "destructiveHint": false,
          "idempotentHint": true,
          "openWorldHint": false
        },
        "outputSchema": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "type": "object",
          "properties": {
            "brand": {
              "type": "object",
              "properties": {
                "slug": {
                  "type": "string"
                },
                "name": {
                  "type": "string"
                }
              },
              "required": [
                "slug",
                "name"
              ],
              "additionalProperties": false
            },
            "results": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "slug": {
                    "type": "string"
                  },
                  "name": {
                    "type": "string"
                  },
                  "types": {
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "url": {
                    "type": "string"
                  },
                  "place": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "miles": {
                    "type": [
                      "number",
                      "null"
                    ]
                  },
                  "phone": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "listedBy": {
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "cfesa": {
                    "type": "boolean"
                  },
                  "brands": {
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  },
                  "coverage": {
                    "type": "object",
                    "properties": {
                      "state": {
                        "type": "string",
                        "enum": [
                          "covered",
                          "edge",
                          "not_listed",
                          "unknown"
                        ]
                      },
                      "reason": {
                        "type": "string"
                      },
                      "via": {
                        "anyOf": [
                          {
                            "type": "string",
                            "enum": [
                              "zip",
                              "county",
                              "radius",
                              "state"
                            ]
                          },
                          {
                            "type": "null"
                          }
                        ]
                      },
                      "evidence": {
                        "anyOf": [
                          {
                            "type": "object",
                            "properties": {
                              "label": {
                                "type": "string"
                              },
                              "assertedBy": {
                                "type": "string",
                                "enum": [
                                  "issuer",
                                  "company_says",
                                  "owner_submitted",
                                  "admin",
                                  "third_party"
                                ]
                              },
                              "source": {
                                "type": [
                                  "string",
                                  "null"
                                ]
                              },
                              "sourceUrl": {
                                "type": [
                                  "string",
                                  "null"
                                ]
                              },
                              "seenAt": {
                                "type": [
                                  "string",
                                  "null"
                                ]
                              }
                            },
                            "required": [
                              "label",
                              "assertedBy",
                              "source",
                              "sourceUrl",
                              "seenAt"
                            ],
                            "additionalProperties": false
                          },
                          {
                            "type": "null"
                          }
                        ]
                      }
                    },
                    "required": [
                      "state",
                      "reason",
                      "via",
                      "evidence"
                    ],
                    "additionalProperties": false
                  },
                  "evidence": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "label": {
                          "type": "string"
                        },
                        "assertedBy": {
                          "type": "string",
                          "enum": [
                            "issuer",
                            "company_says",
                            "owner_submitted",
                            "admin",
                            "third_party"
                          ]
                        },
                        "source": {
                          "type": [
                            "string",
                            "null"
                          ]
                        },
                        "sourceUrl": {
                          "type": [
                            "string",
                            "null"
                          ]
                        },
                        "seenAt": {
                          "type": [
                            "string",
                            "null"
                          ]
                        }
                      },
                      "required": [
                        "label",
                        "assertedBy",
                        "source",
                        "sourceUrl",
                        "seenAt"
                      ],
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "slug",
                  "name",
                  "types",
                  "url",
                  "place",
                  "miles",
                  "phone",
                  "listedBy",
                  "cfesa",
                  "brands",
                  "evidence"
                ],
                "additionalProperties": false
              }
            },
            "notes": {
              "type": "array",
              "items": {
                "type": "string"
              },
              "description": "What the data could not answer, in plain words"
            },
            "hasMore": {
              "type": "boolean"
            }
          },
          "required": [
            "brand",
            "results",
            "notes",
            "hasMore"
          ],
          "additionalProperties": false
        }
      },
      {
        "name": "list_brands",
        "title": "List brands",
        "description": "Brands on file, matched by name, slug or alias, with how many published companies link to each by relation.",
        "inputSchema": {
          "type": "object",
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "properties": {
            "query": {
              "type": "string",
              "maxLength": 100
            },
            "limit": {
              "default": 50,
              "type": "integer",
              "minimum": 1,
              "maximum": 100
            }
          }
        },
        "annotations": {
          "title": "List brands",
          "readOnlyHint": true,
          "destructiveHint": false,
          "idempotentHint": true,
          "openWorldHint": false
        },
        "outputSchema": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "type": "object",
          "properties": {
            "brands": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "slug": {
                    "type": "string"
                  },
                  "name": {
                    "type": "string"
                  },
                  "owner": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "counts": {
                    "type": "object",
                    "properties": {
                      "services": {
                        "type": "integer",
                        "minimum": -9007199254740991,
                        "maximum": 9007199254740991
                      },
                      "listed_by": {
                        "type": "integer",
                        "minimum": -9007199254740991,
                        "maximum": 9007199254740991
                      },
                      "reps": {
                        "type": "integer",
                        "minimum": -9007199254740991,
                        "maximum": 9007199254740991
                      },
                      "parts": {
                        "type": "integer",
                        "minimum": -9007199254740991,
                        "maximum": 9007199254740991
                      },
                      "sells": {
                        "type": "integer",
                        "minimum": -9007199254740991,
                        "maximum": 9007199254740991
                      }
                    },
                    "required": [
                      "services",
                      "listed_by",
                      "reps",
                      "parts",
                      "sells"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "slug",
                  "name",
                  "owner",
                  "counts"
                ],
                "additionalProperties": false
              }
            },
            "hasMore": {
              "type": "boolean"
            }
          },
          "required": [
            "brands",
            "hasMore"
          ],
          "additionalProperties": false
        }
      },
      {
        "name": "get_brand",
        "title": "Get a brand",
        "description": "One brand: its owner, aliases, who services it (OEM-listed vs company says), reps by region, parts sources and dealers. Optional state filter.",
        "inputSchema": {
          "type": "object",
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "properties": {
            "slug": {
              "type": "string",
              "minLength": 1,
              "maxLength": 200
            },
            "state": {
              "type": "string",
              "pattern": "^[A-Za-z]{2}$"
            }
          },
          "required": [
            "slug"
          ]
        },
        "annotations": {
          "title": "Get a brand",
          "readOnlyHint": true,
          "destructiveHint": false,
          "idempotentHint": true,
          "openWorldHint": false
        },
        "outputSchema": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "type": "object",
          "properties": {
            "brand": {
              "type": "object",
              "properties": {
                "slug": {
                  "type": "string"
                },
                "name": {
                  "type": "string"
                },
                "url": {
                  "type": "string"
                }
              },
              "required": [
                "slug",
                "name",
                "url"
              ],
              "additionalProperties": false
            },
            "owner": {
              "anyOf": [
                {
                  "type": "object",
                  "properties": {
                    "slug": {
                      "type": "string"
                    },
                    "name": {
                      "type": "string"
                    }
                  },
                  "required": [
                    "slug",
                    "name"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "null"
                }
              ]
            },
            "aliases": {
              "type": "array",
              "items": {
                "type": "string"
              }
            },
            "servicers": {
              "type": "object",
              "properties": {
                "listedBy": {
                  "type": "array",
                  "items": {
                    "type": "object",
                    "properties": {
                      "slug": {
                        "type": "string"
                      },
                      "name": {
                        "type": "string"
                      },
                      "place": {
                        "type": [
                          "string",
                          "null"
                        ]
                      },
                      "evidence": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "properties": {
                            "label": {
                              "type": "string"
                            },
                            "assertedBy": {
                              "type": "string",
                              "enum": [
                                "issuer",
                                "company_says",
                                "owner_submitted",
                                "admin",
                                "third_party"
                              ]
                            },
                            "source": {
                              "type": [
                                "string",
                                "null"
                              ]
                            },
                            "sourceUrl": {
                              "type": [
                                "string",
                                "null"
                              ]
                            },
                            "seenAt": {
                              "type": [
                                "string",
                                "null"
                              ]
                            }
                          },
                          "required": [
                            "label",
                            "assertedBy",
                            "source",
                            "sourceUrl",
                            "seenAt"
                          ],
                          "additionalProperties": false
                        }
                      }
                    },
                    "required": [
                      "slug",
                      "name",
                      "place",
                      "evidence"
                    ],
                    "additionalProperties": false
                  }
                },
                "companySays": {
                  "type": "array",
                  "items": {
                    "type": "object",
                    "properties": {
                      "slug": {
                        "type": "string"
                      },
                      "name": {
                        "type": "string"
                      },
                      "place": {
                        "type": [
                          "string",
                          "null"
                        ]
                      },
                      "evidence": {
                        "type": "array",
                        "items": {
                          "type": "object",
                          "properties": {
                            "label": {
                              "type": "string"
                            },
                            "assertedBy": {
                              "type": "string",
                              "enum": [
                                "issuer",
                                "company_says",
                                "owner_submitted",
                                "admin",
                                "third_party"
                              ]
                            },
                            "source": {
                              "type": [
                                "string",
                                "null"
                              ]
                            },
                            "sourceUrl": {
                              "type": [
                                "string",
                                "null"
                              ]
                            },
                            "seenAt": {
                              "type": [
                                "string",
                                "null"
                              ]
                            }
                          },
                          "required": [
                            "label",
                            "assertedBy",
                            "source",
                            "sourceUrl",
                            "seenAt"
                          ],
                          "additionalProperties": false
                        }
                      }
                    },
                    "required": [
                      "slug",
                      "name",
                      "place",
                      "evidence"
                    ],
                    "additionalProperties": false
                  }
                }
              },
              "required": [
                "listedBy",
                "companySays"
              ],
              "additionalProperties": false
            },
            "repsByRegion": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "region": {
                    "type": "string"
                  },
                  "companies": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "slug": {
                          "type": "string"
                        },
                        "name": {
                          "type": "string"
                        },
                        "place": {
                          "type": [
                            "string",
                            "null"
                          ]
                        },
                        "evidence": {
                          "type": "array",
                          "items": {
                            "type": "object",
                            "properties": {
                              "label": {
                                "type": "string"
                              },
                              "assertedBy": {
                                "type": "string",
                                "enum": [
                                  "issuer",
                                  "company_says",
                                  "owner_submitted",
                                  "admin",
                                  "third_party"
                                ]
                              },
                              "source": {
                                "type": [
                                  "string",
                                  "null"
                                ]
                              },
                              "sourceUrl": {
                                "type": [
                                  "string",
                                  "null"
                                ]
                              },
                              "seenAt": {
                                "type": [
                                  "string",
                                  "null"
                                ]
                              }
                            },
                            "required": [
                              "label",
                              "assertedBy",
                              "source",
                              "sourceUrl",
                              "seenAt"
                            ],
                            "additionalProperties": false
                          }
                        }
                      },
                      "required": [
                        "slug",
                        "name",
                        "place",
                        "evidence"
                      ],
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "region",
                  "companies"
                ],
                "additionalProperties": false
              }
            },
            "partsSources": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "slug": {
                    "type": "string"
                  },
                  "name": {
                    "type": "string"
                  },
                  "place": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "evidence": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "label": {
                          "type": "string"
                        },
                        "assertedBy": {
                          "type": "string",
                          "enum": [
                            "issuer",
                            "company_says",
                            "owner_submitted",
                            "admin",
                            "third_party"
                          ]
                        },
                        "source": {
                          "type": [
                            "string",
                            "null"
                          ]
                        },
                        "sourceUrl": {
                          "type": [
                            "string",
                            "null"
                          ]
                        },
                        "seenAt": {
                          "type": [
                            "string",
                            "null"
                          ]
                        }
                      },
                      "required": [
                        "label",
                        "assertedBy",
                        "source",
                        "sourceUrl",
                        "seenAt"
                      ],
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "slug",
                  "name",
                  "place",
                  "evidence"
                ],
                "additionalProperties": false
              }
            },
            "dealers": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "slug": {
                    "type": "string"
                  },
                  "name": {
                    "type": "string"
                  },
                  "place": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "evidence": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "label": {
                          "type": "string"
                        },
                        "assertedBy": {
                          "type": "string",
                          "enum": [
                            "issuer",
                            "company_says",
                            "owner_submitted",
                            "admin",
                            "third_party"
                          ]
                        },
                        "source": {
                          "type": [
                            "string",
                            "null"
                          ]
                        },
                        "sourceUrl": {
                          "type": [
                            "string",
                            "null"
                          ]
                        },
                        "seenAt": {
                          "type": [
                            "string",
                            "null"
                          ]
                        }
                      },
                      "required": [
                        "label",
                        "assertedBy",
                        "source",
                        "sourceUrl",
                        "seenAt"
                      ],
                      "additionalProperties": false
                    }
                  }
                },
                "required": [
                  "slug",
                  "name",
                  "place",
                  "evidence"
                ],
                "additionalProperties": false
              }
            },
            "notes": {
              "type": "array",
              "items": {
                "type": "string"
              },
              "description": "What the data could not answer, in plain words"
            }
          },
          "required": [
            "brand",
            "owner",
            "aliases",
            "servicers",
            "repsByRegion",
            "partsSources",
            "dealers",
            "notes"
          ],
          "additionalProperties": false
        }
      },
      {
        "name": "compare_companies",
        "title": "Compare companies",
        "description": "Compare 2 to 4 companies side by side: types, distance, coverage, phone, hours, brands in common, Listed by, memberships and sources. Missing facts read Not on file.",
        "inputSchema": {
          "type": "object",
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "properties": {
            "slugs": {
              "minItems": 2,
              "maxItems": 4,
              "type": "array",
              "items": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200
              }
            },
            "zip": {
              "type": "string",
              "pattern": "^\\d{5}$"
            }
          },
          "required": [
            "slugs"
          ]
        },
        "annotations": {
          "title": "Compare companies",
          "readOnlyHint": true,
          "destructiveHint": false,
          "idempotentHint": true,
          "openWorldHint": false
        },
        "outputSchema": {
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "type": "object",
          "properties": {
            "companies": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "slug": {
                    "type": "string"
                  },
                  "name": {
                    "type": "string"
                  }
                },
                "required": [
                  "slug",
                  "name"
                ],
                "additionalProperties": false
              }
            },
            "rows": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "field": {
                    "type": "string",
                    "enum": [
                      "types",
                      "distance",
                      "coverage",
                      "phone",
                      "hours",
                      "brands in common",
                      "Listed by",
                      "memberships",
                      "sources"
                    ]
                  },
                  "values": {
                    "type": "array",
                    "items": {
                      "type": "string"
                    }
                  }
                },
                "required": [
                  "field",
                  "values"
                ],
                "additionalProperties": false
              }
            }
          },
          "required": [
            "companies",
            "rows"
          ],
          "additionalProperties": false
        }
      }
    ]
  },
  "jsonrpc": "2.0",
  "id": 1
}
```
