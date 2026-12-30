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
  // Real ones that sound like a good night, a joke or nothing much.
  "we're on fire, its up in the duct, i can hear it",
  "we are on fire, dumpster out back, its touching the building",
  "were on fire guys flames in the hood, whats the number for service",
  "we're on fire 🔥😂 but like the actual stove",
  "we were so on fire tonight the fryer joined in, lid is on it but the smoke wont stop",
  "was on fire now its just a lot of smoke. do i pull the ansul or nah",
  "well the chicken is extra crispy bc the fryer is on fucking fire",
  "guess we do smoked brisket now, oven is full of smoke and somethings burning in the bottom",
  "lol my grill guy put out a fire and its already back",
  "lmao burning grease is dripping out the hood onto the grill",
  "busy tonight and this flare up isnt going out, its in the filters now",
  "bit of a fire situation in the oven, nothing crazy",
  "its only a small fire but it comes back every time we open the door",
  "my hand is on fire and so is the stove",
  "the pan fell on my foot and its on fire",
  "the slicer's arm is on fire",
  "hot oil fire my face is on fire call someone",
  "oil fire on the line",
  "the phone's on fire, battery blew up",
  "delivery is on fire out back, the van",
  "someone is lighting a fire under the back stairs",
  "i called it in flames coming out of the hood",
  "we been on fire for 5 minutes and nobody picks up at 911",
  "she's been on fire since she leaned over the burner",
  "gas fire on the range",
  "gas fire in the kitchen",
  // A number, or who is hurt, right after "fire".
  "kitchen fire 300 covers",
  "fryer fire 20 covers",
  "the fryer caught fire 300 covers",
  "line is on fire 300 covers what do i do",
  "we have a fire 3 people still in the walk in",
  "fire 40 people inside",
  "grease fire 2 cooks hurt",
  "hood fire 5 min ago",
  "kitchen fire 911",
  "kitchen fire my cook is hurt",
  "200 covers and the dumpster just went up",
  "the dumpster just went up, its by the back door",
  "trash can just went up help",
  "a towel just went up by the pilot",
  "the dumpster just went up and its smoking",
  "the dumpster just went up its smoking",
  "the dumpster just went up something is smoking behind the line",
  "the fryer just went up its smoking",
  "the fryer caught fire its smoking",
  // Another sentence, or another part of this one, that explains nothing.
  "The dumpster just went up. It melted the vendor's trash cart.",
  "Our hauler raised the price. The dumpster just went up.",
  "the dumpster just went up and its gonna cost us the whole fence",
  "the dumpster just went up behind the rental company",
  "the tech gave us a quote and then the dumpster just went up",
  "the dumpster just went up and took the expensive oven with it",
  "the dumpster just went up 5 minutes ago",
  "a towel just went up from the pilot light",
  "The office is full of smoke. The smoker is outside.",
  "We smoke brisket out back. A grease fire just started.",
  "the smoke alarm is going off and i see smoke. The smoker is outside.",
  "the fire is out but there is still smoke. We smoke brisket out back.",
  "the office is full of smoke, the smoker is outside",
  "we smoke brisket out back and the rational is smoking",
  "the smoker is outside and big fire by the fryers",
  "the smoke is getting worse but we smoke brisket out back",
  "the fryer oil was changed today and i turned on the oven and smoke came out",
  "my hand hurts, my cook quit and the whole hood is on fire",
  "the menu changed and it's still smoking",
  "the insurance is paid, kitchens literally on fire smoke so thick i cant see expo",
  "the whole kitchen smells like smoke and it was fine yesterday",
  "The dumpster just went up again",
  "There's smoke in the dining room. The fryer oil was changed today.",
  "I smell smoke in the dining room. I don't see any flames.",
  "Where there's smoke there's fire. The hood is on fire.",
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
  "hay un fueguito en el bote de basura de la linea, ahorita lo apagamos creo",
  "ya le eche el extintor pero sigue prendido abajo de la parrilla",
  "la freidora agarro y ya llego al techo",
  "la boca del horno en llamas",
  "estuvimos on fire toda la noche y ahora si de verdad, se prendio la grasa",
  "estuvo on fire la freidora y sigue",
  "hay una quemazon en la bodega",
  "el arroz esta listo pero la freidora se esta quemando",
];
const ORDINARY = [
  // A good night, a figure of speech, or a cleaner in the eyes.
  "we were on fire tonight, 300 covers",
  "we're on fire tonight, 300 covers",
  "we were on fire tonight! how do i get the smoke smell out of my uniform",
  "we been on fire since the new menu dropped",
  "catering is on fire we booked 6 weddings",
  "el equipo estuvo on fire esta noche 🔥",
  "gotta light a fire under the parts guy, been 2 weeks, can you email him",
  "guests say the reaper wings set their mouth on fire, should i cut the heat",
  "how do i keep the fire going in my smoker",
  "how do i stop flare ups on the grill",
  "the fire is back to normal height on burner 2",
  "we have an oil fired boiler that wont start",
  "what puts out an oil fire",
  "eyes on fire from degreaser",
  "habanero hands, on fire",
  // A weak burner, a smell, a tag on the extinguisher, and a burn that needs water.
  "burner 3 is weak, its just a small flame",
  "pilot light is on but its only a tiny flame",
  "there's only a small fire on burner 2 when i turn the knob all the way",
  "burning oil smell coming from the compressor",
  "flare ups wont stop when i cook burgers, any tips",
  "fire extinguisher tag, it came back red, what now",
  "after the fire our hood is back and running, who inspects it",
  "we're on fire this week for real, need a second fryer quote",
  "our pan pizza special, it's on fire this week",
  "she's been on fire since we reopened, what should i give her",
  "gas fire pit for the patio, which one",
  "quemazon en los ojos por el desengrasante",
  "siento quemazon en la piel por el quimico",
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
  // An order to the kitchen, a layoff, a fire long ago, and what a price does.
  "fire 2 ribeyes on table 5",
  "table 6 fire 2 steaks",
  "kitchen fire 12 steaks",
  "kitchen fire 6 for table 12",
  "chef said fire 40 for the banquet",
  "does the oven fire 3 at once",
  "i need to fire 2 servers",
  "how do i fire my line cook",
  "used range we bought was in a fire 3 yrs ago, worth refurbishing?",
  "the dumpster just went up to 400 a month",
  "the dumpster just went up, who is cheaper",
  "our trash just went up again",
  "the fryer just went up 50 degrees",
  "chicken just went up",
  "Hauler emailed. The dumpster just went up 20%.",
  "The dumpster just went up in price. My vendor is a crook.",
  "The price of the dumpster just went up.",
  "trash just went up, hauler wants more",
  "The dumpster just went up again, the vendor wants $80 more",
  "Our costs are crazy. The dumpster just went up again.",
  // What a smoker, hot oil, an igniter or a cleaner explains.
  "Our smoker keeps going out. The smoke smells bitter.",
  "Charcoal grill. Flames keep jumping up when fat drips.",
  "I sear steaks at 600. The kitchen gets smoky.",
  "The fryer oil is at 375. It's smoking.",
  "The burner won't light. It's sparking.",
  "Degreaser got in his eyes. They're on fire.",
  "i spilled lye and it is burning, the vendor is here",
  "we do bbq all weekend and the smoke comes out the lid",
  "the fryer oil is old and its smoking",
  "the burner clicks and it sparks but wont light",
  "we do flambe tableside and the flames are huge",
  "we were on fire tonight, 300 covers, the vendor is here",
  "the new sign just went up",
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

// A thing that makes smoke is a report, however much of it there is.
test.each([
  "um I don't know if this is the right place but the walk in cooler is putting out a ton of smoke and it's filling up the hallway",
  "the walk in cooler is putting out smoke",
  "the compressor is giving off smoke",
  "the unit is throwing smoke",
  "the mixer is pumping out smoke",
  "the walk-in is pouring smoke",
  "the lowboy keeps belching black smoke",
  "the proofer is emitting smoke",
  "el refri está soltando humo",
  "la mesa fría despide mucho humo",
])("our words: %s", (message) => {
  expect(fireReply(message)).not.toBeNull();
});

test.each([
  "the new hire is blowing smoke about his hours",
  "it isn't putting out any smoke, just not cooling",
  "the walk-in was putting out smoke yesterday, who can look at it",
  "we put out the smoke, all clear",
  "we're putting out the smoke",
  "it's not really putting out smoke, just steam",
  "no longer putting out smoke",
  "it stopped putting out smoke",
  "the walk-in put out smoke last week",
  "it used to put out smoke",
  "the compressor had been putting out smoke this morning",
  "the unit quit throwing smoke",
  "el refri ya no suelta humo",
  "it isn't putting out smoke anymore",
  "nothing is putting out smoke",
  "I don't see it putting out smoke",
  "no está soltando humo",
  "doesn't seem to be putting out smoke",
  "I don't think the walk-in is putting out smoke",
  "I don't believe the compressor is putting out smoke",
  "no way the compressor is putting out smoke",
  "I doubt the unit is putting out smoke",
  "none of the units are putting out smoke",
  "the smoke machine is pumping out smoke for the party",
  "the fog machine is putting out smoke",
  "the dry ice is giving off smoke",
  "what do i do if the walk-in starts putting out smoke",
  "my smoker is putting out a ton of smoke",
  "we're putting out a great menu for 300 covers",
])("the model still answers: %s", (message) => {
  expect(fireReply(message)).toBeNull();
});

/* Ten ways to deny or end it, each with one to four words before the verb. */
const DENIALS = ["not", "never", "no longer", "nothing", "doesn't", "don't think", "can't be", "stopped", "quit", "finished"];
const BETWEEN = ["really", "seem to", "the unit is", "look to be still"];

test.each(DENIALS.flatMap((denial) => BETWEEN.map((words) => `the walk-in ${denial} ${words} putting out smoke`)))(
  "a denied or ended report goes to the model: %s",
  (message) => {
    expect(fireReply(message)).toBeNull();
  },
);

test.each([
  "doesn't seem to be putting out smoke",
  "I don't think the walk-in is putting out smoke",
  "I don't believe the compressor is\nputting out smoke",
  "the compressor is giving off smoke but it stopped",
  "the smoke machine is pumping out smoke for the party",
  "the smokehouse is putting out a lot of smoke",
  "the haze machine we rented is great but pumping out smoke",
])("the model reads this one: %s", (message) => {
  expect(fireReply(message)).toBeNull();
});

