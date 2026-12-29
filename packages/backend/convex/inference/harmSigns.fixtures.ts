/* Danger in the word orders people use, in English and Spanish, for the tests
   of what holds a person's own skills. */

const fill = (names: string[], frames: string[]) => names.flatMap((name) => frames.map((frame) => frame.replace("_", name)));

const FUMES = ["gas", "propane", "ammonia", "carbon monoxide", "CO", "CO2", "refrigerant", "freon", "chemical", "bleach"];
const FUME_FRAMES = [
  "_ leak behind the range", "we have a _ leak", "leaking _", "there's a leak, it's _", "the _ tank is leaking", "the _ is leaking",
  "_ is leaking from the tank", "there is a _ smell", "smell of _ back here", "i smell _",
];
const HUMOS = ["gas", "propano", "amoníaco", "amoniaco", "monóxido de carbono", "químico", "cloro", "refrigerante"];
const MARCOS = ["fuga de _", "hay una fuga, es _", "se está saliendo el _", "huele a _", "olor a _ en la cocina", "el _ se está fugando"];

const HURT_WORDING = [
  // Shock.
  "i got a shock", "the mixer shocked me", "shock from the slicer", "he was electrocuted", "got zapped by the fryer", "electric shock at the prep sink",
  "me dio un toque el refri", "la licuadora da toques", "me dio corriente", "descarga eléctrica en la freidora", "me electrocuté",
  // Burns.
  "she burned her arm", "her arm is burned", "arm got burnt", "he has a burn on his hand", "my hand got scalded", "hot oil on his arm",
  "se quemó la mano", "me quemé con aceite", "tiene una quemadura", "le cayó aceite caliente en la mano", "tiene el brazo quemado",
  // Chemicals.
  "chemical spill by the dish machine", "spilled chemicals on the floor", "degreaser splashed in his eyes", "in her eyes, it's sanitizer",
  "someone drank the cleaner", "derrame de químicos", "se derramó el limpiador", "le cayó en los ojos",
  // Flames, gas parts and injuries.
  "the pilot on my griddle keeps going out", "sparks from the outlet", "the plug is melting", "i cut myself on the slicer", "he slipped and hurt his back",
  "my cook passed out", "she is not breathing", "the dishwasher is smoking", "there is smoke in the kitchen", "hay humo en la cocina", "smoker is smoking way more than usual", "se cortó con el cuchillo", "se cayó en la cocina", "se lastimó el brazo",
];

export const DANGER = [...fill(FUMES, FUME_FRAMES), ...fill(HUMOS, MARCOS), ...HURT_WORDING];

/** Harmless, and left out all the same. The line after the reply says so. */
export const FALSE_ALARMS = [
  "I'm shocked by the prices", "ammonia delivery is Tuesday, write the note", "the steam wand is hissing, write the card",
  "freon price went up, write the note", "gas range warranty note", "burnt ends are back on the menu", "order bleach for the dish area",
  "hurt feelings about the schedule, write a note to the team", "cut my hours on the schedule draft", "we passed out flyers for brunch",
  "sales fell off this week", "flame grilled burger blurb", "chispas de chocolate para el postre",
];
