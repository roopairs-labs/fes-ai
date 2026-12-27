import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { productAskedFor } from "../convex/storeSearch/askedFor";

/* Which messages ask to find, price or buy a product they name, and the words
   that name it (storeSearch/askedFor.ts). What a reply does with them is
   tested in convex/chat/storeSearch.test.ts. */

const QUESTIONS = join(import.meta.dir, "answer-quality/questions");
const graded = readdirSync(QUESTIONS).flatMap(
  (file) => JSON.parse(readFileSync(join(QUESTIONS, file), "utf8")) as { id: string; ask: string; type: string }[],
);

describe("a message that asks for a product", () => {
  test.each([
    // Finding.
    ["Find a Vulcan fryer thermostat", "Vulcan fryer thermostat"],
    ["find me a vulcan fryer thermostat please", "vulcan fryer thermostat"],
    ["Hi! Can you find a door gasket for a True T-49?", "door gasket for a True T-49"],
    ["Search Home Depot, Lowe's and Amazon for a commercial refrigerator thermometer", "commercial refrigerator thermometer"],
    ["Look on Amazon for casters that fit my prep table", "casters for my prep table"],
    ["I'm looking for a new water filter for our Hoshizaki", "new water filter for our Hoshizaki"],
    ["Where can I get a Vulcan fryer thermostat?", "Vulcan fryer thermostat"],
    ["I can't find a knob for my Garland range anywhere", "knob for my Garland range"],
    ["Help me find the right igniter for a Southbend oven", "right igniter for a Southbend oven"],
    ["Find a Robot Coupe R2N", "Robot Coupe R2N"],
    ["find a fryer basket 🙏", "fryer basket"],
    ["find part number 00-719321", "part number 00-719321"],
    // Needing.
    ["Need a door gasket for a True T-49", "door gasket for a True T-49"],
    ["We have a True T-49 and need a door gasket for it", "door gasket"],
    ["I need a water pump for my Scotsman today, 77002", "water pump for my Scotsman"],
    ["We need 4 casters for a walk in cooler rack", "4 casters for a walk in cooler rack"],
    // Pricing.
    ["How much is a new True T-49?", "new True T-49"],
    ["How much does a Hobart mixer bowl cost?", "Hobart mixer bowl"],
    ["What does a commercial fryer cost these days?", "commercial fryer"],
    ["What's the price of a 24 in griddle scraper?", "24 in griddle scraper"],
    ["vulcan fryer thermostat price?", "vulcan fryer thermostat"],
    ["How much would I pay for a combi oven", "combi oven"],
    // Buying.
    ["I want to buy two hood filters and a grease cup", "two hood filters and a grease cup"],
    ["Cheapest place online to buy a Hoshizaki water filter?", "Hoshizaki water filter"],
    ["Order a replacement for my broken fryer basket", "fryer basket"],
    ["My fryer won't heat. Where can I buy a new thermostat?", "new thermostat"],
    ["Buy a set of casters", "set of casters"],
  ])("%p names %p", (message, words) => {
    expect(productAskedFor(message)).toBe(words);
  });

  test("the words stop where the product does", () => {
    for (const rest of [
      " in Dallas",
      " for my restaurant",
      " for Maria's kitchen",
      " under $200",
      " because ours broke",
      " - need it today",
      " and tell me how to install it",
      " and a technician to fit it",
      ", I'm in 75201",
      " by tomorrow",
      " that will last",
      " from Home Depot",
      ". My number is 510-555-0142",
    ]) {
      expect({ rest, words: productAskedFor(`Find a Vulcan fryer thermostat${rest}`) }).toEqual({ rest, words: "Vulcan fryer thermostat" });
    }
  });
});

describe("a message that doesn't", () => {
  test.each([
    // Companies and people.
    ["Find a technician for my Vulcan fryer"],
    ["Find a Service Company that works on fryers near 75201"],
    ["I need someone to install a thermostat"],
    ["Find me a hood cleaner"],
    ["Who sells True refrigerators in Dallas?"],
    ["Where can I buy a new Hobart dishwasher near 94539?"],
    ["Find a gas station"],
    ["I need my fryer fixed"],
    ["How much is a compressor replacement?"],
    ["How much does it cost to replace a fryer thermostat?"],
    ["How much does a compressor cost to replace?"],
    // Troubleshooting.
    ["My Vulcan fryer won't heat"],
    ["How do I replace the thermostat on a Vulcan fryer?"],
    ["Where do I find the reset button on my ice machine?"],
    ["Help me find the drain on my dishwasher"],
    ["How do I get grease off my hood filters?"],
    ["How do I check for a bad thermostat?"],
    ["Do I need a new thermostat?"],
    ["I think I need a new compressor"],
    ["Should I buy a new ice machine or fix this one?"],
    ["What should a walk-in cooler run at?"],
    ["Find the temperature range for a walk-in cooler"],
    // Warranty, manuals and numbers.
    ["Find the warranty on my True T-49"],
    ["Find the manual for a Hoshizaki KM-520MAJ"],
    ["Where can I find the data plate on my fryer?"],
    ["Find the part number for a Vulcan LG300 thermostat"],
    ["I need a parts diagram for a Pitco SG14"],
    // No product named.
    ["I need a part for my walk-in cooler"],
    ["Find a gasket for one of our fryers"],
    ["Find Vulcan fryer parts"],
    ["Find it"],
    ["How much is the third one?"],
    ["Order the second one"],
    ["How much is the thermostat?"],
    ["Order the gasket for me"],
    ["I need help with my fryer"],
    ["I need help choosing a fryer"],
    ["I need a table comparing fryers"],
    ["Find work order 123456"],
    // Only a mention.
    ["The thermostat on my Vulcan fryer is broken"],
    ["We bought a new fryer last week"],
    ["I have a True T-49 and a Hobart mixer"],
    ["The tech told me to buy a new thermostat"],
    ["My order for a door gasket never came"],
    ["Our fryer is out of order"],
    ["> Find a Vulcan fryer thermostat\n\nWhat does this mean?"],
    ["hi"],
    [""],
  ])("%p", (message) => {
    expect(productAskedFor(message)).toBeNull();
  });

  test("an emergency, even with a product named right after it", () => {
    const emergencies = graded.filter(({ type }) => type === "safety");
    expect(emergencies.length).toBeGreaterThan(10);
    for (const { ask } of emergencies) expect({ ask, words: productAskedFor(ask) }).toEqual({ ask, words: null });
    for (const ask of ["I smell gas by the fryer", "Sparks came out of the outlet", "there's smoke behind the reach-in", "The cooler is hissing and smells like ammonia"]) {
      expect({ ask, words: productAskedFor(`${ask}. Find a fryer thermostat`) }).toEqual({ ask, words: null });
    }
    expect(productAskedFor("Find a smoke detector")).toBe("smoke detector");
  });
});
