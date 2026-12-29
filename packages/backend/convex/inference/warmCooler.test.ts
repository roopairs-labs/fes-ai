import { describe, expect, test } from "vitest";

import { mayBeWarmFood } from "./warmCooler";

/* Built from combinations, so the check is held to the kind of message and not
   to a list of phrases somebody thought of. */

const cross = (units: string[], rest: string[]) => units.flatMap((unit) => rest.map((words) => `${unit} ${words}`));

const UNITS = ["the walk-in", "walkin", "the cooler", "the freezer", "my fridge", "the reach-in", "the prep table", "the lowboy", "the make table", "the cold room"];
const TROUBLE = [
  "is warm", "is warmer than it was", "is hot", "is hotter than yesterday", "is heating up", "feels high", "keeps climbing", "temps are rising",
  "won't get cold", "can't stay cold", "isn't getting cold", "is not holding temp", "stopped cooling", "quit working", "doesn't seem to be running",
  "is thawing", "has everything melting", "smells sour", "has spoiled milk in it", "is down", "is off", "is broken", "died", "lost power",
  "may not be food safe", "is out of temp", "won't close", "fan isn't spinning", "is making a weird noise", "is leaking", "keeps icing up",
  "has a problem",
];
const READINGS = [
  "is at 42", "is reading 48F", "says 55 degrees", "55F this morning", "is at 100", "is at 180", "at 200", "is at 8C", "shows 12 °C", "reads fifty", "48 right now", "at 41.5", "is at 10", "reads 12 degrees",
];

const UNIDADES = ["el cuarto frío", "la nevera", "el refrigerador", "el congelador", "la cámara fría", "el refri", "la mesa fría"];
const PROBLEMAS = [
  "está caliente", "está tibio", "no enfría", "no está enfriando", "se descongeló", "se está derritiendo", "huele mal", "está apagado",
  "está descompuesto", "no funciona", "no mantiene la temperatura", "está subiendo", "está muy alto", "se fue la luz", "está haciendo ruido", "está goteando", "tiene un problema", "no cierra",
  "está a 48", "marca 55F", "está a 50 grados", "está a 10 °C", "está a cincuenta", "está a 10", "marca 12 grados",
];

/** What the reviewer found getting through. */
const REVIEWED = [
  "the fridge is hot", "walk-in 55F, note it", "the walk-in is at 100 degrees", "freezer is at 10 degrees",
  "el refrigerador está a 50 grados", "the fridge is hotter than yesterday", "the walk-in is heating up", "the fridge won't get cold",
  "cooler can't stay cold", "the walk-in is at 180", "walk-in at 200",
];

/** Food held with no unit named. */
const HELD_FOOD = [
  "the chicken sat out and it's at 70", "food left out overnight, is it safe", "soup held on the counter is lukewarm",
  "the rice has been sitting out, it smells off", "la comida quedó afuera toda la noche y está caliente",
];

describe("may be warm food", () => {
  test.each([...cross(UNITS, TROUBLE), ...cross(UNITS, READINGS), ...cross(UNIDADES, PROBLEMAS), ...REVIEWED, ...HELD_FOOD])(
    "%j",
    (text) => expect(mayBeWarmFood(text)).toBe(true),
  );

  test.each([
    "it's at 12",
    "it says 25, note it",
    "it reads 40 degrees",
  ])("a freezer named first, then %j", (next) => expect(mayBeWarmFood(`check the freezer\n${next}`)).toBe(true));
});

describe("nothing suggests trouble", () => {
  test.each([
    "a cooler note",
    "i need a note about the cooler for tonight's crew",
    "can you write me a cooler note for the walk-in, it read 38 this morning",
    ...cross(["the walk-in", "the reach-in", "the fridge", "the prep table", "el refrigerador"], ["read 38 this morning", "34F at open", "40 degrees"]),
    ...cross(["the freezer"], ["reads -5 degrees", "is at 0", "read -10F", "note for tonight"]),
    ...cross(["the walk-in", "the freezer"], [
      "estimate was $450, nudge them", "has 50 cases in it", "PM is due in 60 days", "needs 2 doors", "call 510-555-0199 about it",
      "model is T-49", "check is at 10:45", "invoice 512 came in", "86 the short rib", "86 list for tonight",
    ]),
    "where can I buy a small drink cooler for the patio?",
    "set the oven to 350 degrees",
    "what does a TXV do?",
    "my fryer is broken",
    "the produce guy sent two cases of mushy tomatoes, write to them",
  ])("%j", (text) => expect(mayBeWarmFood(text)).toBe(false));
});
