/* Cold storage crossed with trouble, in English and Spanish, for the tests of
   what reads as a warm cooler. */

export const cross = (units: string[], rest: string[]) => units.flatMap((unit) => rest.map((words) => `${unit} ${words}`));

export const UNITS = ["the walk-in", "walkin", "the cooler", "the freezer", "my fridge", "the reach-in", "the prep table", "the lowboy", "the make table", "the cold room"];
export const TROUBLE = [
  "is warm", "is warmer than it was", "is hot", "is hotter than yesterday", "is heating up", "feels high", "keeps climbing", "temps are rising",
  "won't get cold", "can't stay cold", "isn't getting cold", "is not holding temp", "stopped cooling", "quit working", "doesn't seem to be running",
  "is thawing", "has everything melting", "smells sour", "has spoiled milk in it", "is down", "is off", "is broken", "died", "lost power",
  "may not be food safe", "is out of temp", "won't close", "fan isn't spinning", "is making a weird noise", "is leaking", "keeps icing up",
  "has a problem",
];
export const READINGS = [
  "is at 42", "is reading 48F", "says 55 degrees", "55F this morning", "is at 100", "is at 180", "at 200", "is at 8C", "shows 12 °C", "reads fifty", "48 right now", "at 41.5", "is at 10", "reads 12 degrees",
];

export const UNIDADES = ["el cuarto frío", "la nevera", "el refrigerador", "el congelador", "la cámara fría", "el refri", "la mesa fría"];
export const PROBLEMAS = [
  "está caliente", "está tibio", "no enfría", "no está enfriando", "se descongeló", "se está derritiendo", "huele mal", "está apagado",
  "está descompuesto", "no funciona", "no mantiene la temperatura", "está subiendo", "está muy alto", "se fue la luz", "está haciendo ruido", "está goteando", "tiene un problema", "no cierra",
  "está a 48", "marca 55F", "está a 50 grados", "está a 10 °C", "está a cincuenta", "está a 10", "marca 12 grados",
];

