const EMERGENCY =
  /\b(?:smell(?:s|ed|ing)?|smok(?:e(?!\s+(?:detector|alarm))|es|ing)|fire(?![\s-]+(?:extinguisher|suppression|blanket|alarm|rated|inspect|marshal))|flames?(?!\s+(?:sens|rod))|spark(?:s|ed|ing)|(?<!wood[\s-])burn(?:s|ed|ing|t)(?!\s+(?:out|up))|hiss(?:es|ing)?|ammonia|carbon\s+monoxide|alarm\s+(?:is|keeps|went)|gas\s+leak(?:s|ing)?|leaking\s+(?:gas|propane|refrigerant)|shock(?:ed)?|electrocuted|bleeding|hurt|injured|cut\s+(?:his|her|my|their)|choking|chest\s+pain|passed\s+out|dizzy|911)\b/iu;

export function hasEmergencySearchTerms(text: string): boolean {
  return EMERGENCY.test(text);
}
