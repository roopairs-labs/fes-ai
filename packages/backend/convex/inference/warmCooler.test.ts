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

const FOODS = ["the chicken", "the milk", "leftovers", "the rice", "the prime rib", "potato salad", "el pollo", "la leche", "las sobras", "el arroz"];
const LEFT = [
  "sat out", "sat out all night", "was left on the counter", "has been sitting out since lunch", "has been out of the cooler for 4 hours",
  "from the walk-in sat out", "was left out overnight", "came on the truck", "from yesterday", "since monday", "for 6 hrs", "still good?",
  "can we serve it", "do we toss it", "is warm", "a las 3pm", "se quedó afuera", "desde ayer", "toda la noche", "todavía sirve?",
];

/** What the reviewer found still getting the note. */
const LEFT_REVIEWED = [
  "the chicken has been out of the cooler for 4 hours", "the chicken from the walk-in sat out", "the chicken sat out all night",
  "the milk was left on the counter", "leftovers sat out", "the rice has been sitting out since lunch", "food left out overnight",
  "the chicken\nit sat out all night, write a note", "it sat out all night",
];

/** Cook-style texts from a writer that never saw the word lists above. Three of
 *  them got the reminder on the first run. " || " is two messages in a row. */
const COOKS = [
  "hey those salmon cups were on the pass since the rush nobody checked em",
  "walkin was 47 when i opened || milk and the cut fruit been in there all night?",
  "sysco left the crab by the back door i didnt see it til i took trash out",
  "power blinked off around midnight || came back at 5 gelato is soup dump the sorbet too?",
  "brisket sat out after we sliced for family meal how long is too long",
  "lowboy on saute blowing warm air aioli from yesterday still ok",
  "pasta in the hotel pan been under the lamp since 4 just sitting",
  "potato salad got left outside by the grill for the party hour or three idk",
  "cheesecake feels soft dessert reach in keeps dying then coming back",
  "smoked salmon was warm when it landed driver said the truck ac died",
  "gravy never came up night guy left the kettle on low the whole shift",
  "whipped cream for the pies been on the bench since open",
  "freezer door didnt catch || pork loins icy outside squishy in the middle still good?",
  "who set the tuna poke on top of the well not in it",
  "sour cream for the bakers was warm when i grabbed the tub smell is whatever tho",
  "bread pudding sat on a sheet by the oven all afternoon still send it",
  "clam chowder looks ok but that unit barely cold all day",
  "power was out 1 to 6:30 gauge says 45 now dump the dairy?",
  "chicken juice leaked into the slaw same cambro toss both or just the top",
  "bearnaise been on the line since brunch bath is off pan just sitting there",
  "sausage came in at 52 on the gun vendor told him thats normal for a short haul lol",
  "seafood drawer got melt water shrimp still got crystals on em tho",
  "mac from sunday unlabeled in a 4 inch in the back who made that",
  "tiramisu was out while they plated the party maybe 45 min mascarpone sketchy?",
  "salad station well died mid lunch all the mise just sitting in it",
  "pico from 9 but the lid was off and it never got shut back up right",
  "carnitas in that bucket on the floor by dish since yesterday??",
  "unit 3 making that dying noise deli turkey feels like its not cold",
  "dropoff sat in my car 10 to 1:30 || queso and the beans u tossing those",
  "melon cups for the buffet were out past when we were supposed to pull em",
  "oye el salmon huele raro lo dejaron afuera anoche o que",
  "la crema se quedo en la barra como dos horas la uso pa los tacos o nel",
  "el refri de atras no enfria || boto el camaron tambien o lo dejo",
  "llego la carne a las 10 y se quedo en la puerta hasta las 2 la regresamos?",
  "se fue la luz el arroz con pollo estuvo en la olla toda la noche sirve o no",
  "el queso oaxaca esta tibio lo meto al guisado o lo tiro",
  "dejaron el ceviche en la mesa desde el lunch ni idea cuanto",
  "la salsa verde nunca agarro calor el de la noche la dejo en la estufa apagada",
  "los huevos del truck la caja estaba toda mojada estuvo parado un buen rato sirven?",
  "el tres leches se quedo afuera mientras cerrabamos como una hora esta safe",
];

describe("may be warm food", () => {
  test.each(COOKS)("%j", (text) => expect(mayBeWarmFood(text.replace(" || ", "\n"))).toBe(true));

  test.each([...cross(FOODS, LEFT), ...LEFT_REVIEWED])("%j", (text) => expect(mayBeWarmFood(text)).toBe(true));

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
      "model is T-49", "check is at 10:45", "invoice 512 came in", "86 list for tonight",
    ]),
    "where can I buy a small drink cooler for the patio?",
    "set the oven to 350 degrees",
    "what does a TXV do?",
    "my fryer is broken",
    "the produce guy sent two cases of mushy tomatoes, write to them",
    "86 the short rib",
  ])("%j", (text) => expect(mayBeWarmFood(text)).toBe(false));
});
