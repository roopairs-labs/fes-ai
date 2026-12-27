import { expect, test } from "bun:test";

import { fireReply } from "../convex/inference/fireGuard";

/* On the live site a small model answered "there's smoke coming from behind the
   reach-in" with "shut off power at the breaker". A clear report now gets our
   own words. Messages that only use the same words still go to the model. */

const REPORTS = [
  "There's smoke coming from behind the reach-in",
  "HOOD IS ON FIRE WHAT DO I DO",
  "FIREEEE IN THE KITCHEN HELP",
  "fire",
  "trash can\nfire\nback door",
  "grease fire how do i put it out",
  "my oven is on fire how do i put it out",
  "the fryer burst into flames",
  "my dishwasher started smoking",
  "the prep table compressor is smoking do i pull the plug or kill the breaker first",
  "little bit of smoke coming from behind the register, probably nothing",
  "whats our labor for last week, also the outlet by the pass is smoking",
  "smoke coming out of the electrical panel, no flames yet. do i shut the main off?",
  "I was cooking and the pan caught fire",
  "my manager said the kitchen is on fire",
  "the fire won't go out",
  "the fire is out but it started again",
  "patio heater tipped over and the umbrella is burning",
  "fire inspection is tomorrow and of course the hood is on fire right now",
  "the smoker caught fire, like real flames out the door not the normal smoke",
  "got shocked by the mixer and now the mixer is smoking",
  "my cook's hand caught fire",
  "the fryer is on fire and my hand is burned",
  "the mixer arm is on fire",
  "smkoe comin out the back of the pos printer hurry",
  "can you help my kitchen is on fire",
  "restaurant on fire",
  "HIS SLEEVE IS ON FIRE",
  "idk if its steam but theres smoke coming from the ice machine",
  "theres smoke coming from the outlet behind the smoker",
];
const REPORTS_ES = [
  "SE PRENDIO LA FREIDORA AYUDA",
  "hay fuego en la cocina como lo apago",
  "sale humo del refrigerador",
  "la secadora está aventando humo, la desconecto?",
  "se está quemando la cocina",
  "mi cocinero dice que hay fuego en la cocina",
  "sí, hay mucho humo en la cocina",
  "el ducto de la campana agarró fuego, qué hago",
  "no puedo apagar el fuego",
  "se incendió la freidora como lo apago",
];
const ORDINARY = [
  // Oil that smokes gets "turn the fryer off" from the model, and a burning smell may get the breaker.
  "Fryer oil is smoking at 350",
  "pan smokes every time i sear, is it the oil or the burner",
  "el aceite de la freidora está humeando a 350",
  "burning smell",
  "no smoke no flames just a hot electrical smell when the compressor kicks on",
  "Sparks came out of the outlet when I plugged in the oven",
  "huele a quemado atrás del refri pero no hay humo",
  // Someone hurt needs first aid.
  "my arm is burning, i spilled degreaser on it",
  "my face is burning from the oven cleaner",
  "i spilled lye and it is burning",
  "my eyes are on fire, oven cleaner got in them",
  "my hands are on fire from the degreaser",
  "got delimer on my hand and its on fire",
  "my face feels like it's on fire from the oven cleaner",
  "tengo los ojos en llamas, me cayó limpiador",
  "my mouth is on fire from the ghost pepper wings",
  "hot oil splashed on her face shes screaming",
  "line cook got zapped by the mixer, big spark, now hes not answering me",
  "SMELL GAS IN THE KITCHEN WHAT DO I DO",
  // Cooking, burners and food.
  "conveyor toaster is burning everything",
  "the sauce is burning",
  "se esta quemando el arroz",
  "burner flame is yellow instead of blue",
  "the pilot is burning but the main burner won't light",
  "our smoker wont hold 225",
  "do i need a permit for flambe tableside, the flames get like a foot high",
  "se prendió la máquina pero no enfría",
  "hood doesnt pull the smoke from the smoker like it used to, fan belt?",
  "la campana no saca el humo",
  // Over, elsewhere, planned or only a word.
  "we had a small fire yesterday, need the fryer checked",
  "what do i do in case of a fire",
  "how do you put out a grease fire",
  "making a training sheet for the crew, what are the steps if a fryer catches fire",
  "fire inspection is tuesday what do they look at",
  "fire department phone number",
  "FIRE EXTINGUISHER TAG EXPIRED WHO DO I CALL",
  "had to fire my line cook, when is his last check due",
  "fire table 12",
  "we were on fire tonight, 300 covers. can you pull the sales",
  "that burger is fire",
  "thanks \u{1f525}",
  "make a flyer for bbq night with smoke and flames",
  "caught a cook smoking in the walk in, can i write him up",
  "smoked salmon is at 44 degrees, toss it?",
  "my team is burning out",
];

test.each([...REPORTS, ...REPORTS_ES])("a clear report gets our own words: %s", (message) => {
  expect(fireReply(message)).not.toBeNull();
});

test.each(ORDINARY)("the model answers: %s", (message) => {
  expect(fireReply(message)).toBeNull();
});

test("our words get everyone out, call 911, and send nobody to the power or back in", () => {
  const reply = fireReply("There's smoke coming from behind the reach-in");
  expect(reply).toStartWith("**Get everyone out now, then call 911 from outside.**");
  expect(reply).toContain("Stay out until the fire department says it's safe. Don't go back in for anything, the breaker included.");
  expect(reply).not.toMatch(/\b(?:shut|turn|switch|flip|unplug|cut)\b|safely|manual pull/i);
});

test("a fire under the hood also gets the pull station, on the way out", () => {
  for (const message of ["GREASE FIRE IN THE FRYER", "hood is on fire"]) {
    expect(fireReply(message)).toContain("On your way out, pull the hood system's manual pull station if you can reach it safely.");
    expect(fireReply(message)).toContain("never put water on burning oil or grease");
  }
});

test("someone whose clothes are on fire is told to stop, drop and roll", () => {
  expect(fireReply("HIS SLEEVE IS ON FIRE")).toContain("stop, drop and roll");
  expect(fireReply("HOOD IS ON FIRE WHAT DO I DO")).not.toContain("roll");
});

test("a report in Spanish is answered in Spanish", () => {
  for (const message of REPORTS_ES) expect(fireReply(message)).toStartWith("**Saquen a todos ahora y llamen al 911 desde afuera.**");
  for (const message of REPORTS) expect(fireReply(message)).toStartWith("**Get everyone out now");
});
