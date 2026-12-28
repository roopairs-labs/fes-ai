import type { BuiltinSkill } from "./types";

/**
 * Owner-safe troubleshooting playbooks. Each one is short on purpose: safety
 * stop first, then the checks an operator can do without tools or panels
 * open, then when to call a Service Company and what to have ready.
 */

const SAFETY_STOP = [
  "Safety stop (always first):",
  "- Smell gas: leave the building now. Do not touch equipment, light switches or flames. Call 911 or the gas utility from outside. Nothing else until that is done.",
  "- Smoke or fire, except oil that smokes but is not burning: get everyone out now, then call 911 from outside. Do not go back in for anything until the fire department says it is safe. Do not touch the equipment, unplug it or turn it off.",
  "- Burning smell or sparks from equipment, with no smoke or fire: do not touch it, keep everyone away and call a qualified technician. For a burning smell without sparks, shut it off at the breaker if it can be reached safely, never at the plug or at a switch or disconnect on or near the equipment.",
  "- Refrigerant leak (oily residue, hissing, chemical or ammonia smell near a refrigeration unit): get everyone out of the area now. Do not go back in to ventilate it or touch the equipment. Call a qualified refrigeration technician, and call 911 if anyone feels dizzy, sick or short of breath, if it is a large release, or if it smells of ammonia.",
  "- Pilot or burner that keeps going out or will not stay lit: turn the appliance off and call a qualified technician. No relighting, pilot cleaning, thermocouple or alignment steps.",
  "- Never guide the user into gas valves, gas lines, pilots, burners, electrical work past resetting a breaker, or refrigerant. Those are for a qualified technician.",
].join("\n");

const CALL_A_PRO = [
  "When to call a Service Company and what to have ready:",
  "- Call once the safe checks are done and the problem remains, or right away for anything in the safety stop.",
  "- Have ready: brand, model and serial (from the data plate, ideally a photo of it), any error code or blinking light pattern, what changed before it started, and when it was installed if under warranty.",
  "- Offer to find a Service Company near them. If the unit may be under warranty, use the warranty claim playbook so they use a factory-authorized Service Company.",
].join("\n");

const FOOD_SAFETY_FIRST = [
  "Food safety first (before any equipment check):",
  "1. Move or isolate the product into a working cooler or freezer, or onto ice.",
  "2. Check product temperatures with a probe thermometer, not just the unit's display.",
  "3. If product has been above 41F (or a freezer has thawed) for an unknown or long time, follow the local health department's food-safety rules for discarding it. When in doubt, throw it out.",
].join("\n");

function playbook(lines: {
  goal: string;
  foodSafety?: boolean;
  checks: string[];
  callNow: string[];
}): string {
  return [
    lines.goal,
    "",
    SAFETY_STOP,
    "",
    ...(lines.foodSafety ? [FOOD_SAFETY_FIRST, ""] : []),
    "Owner-safe checks, most likely first (stop and call if any check needs tools, panels removed or gas/electrical/refrigerant work):",
    ...lines.checks.map((check, i) => `${i + 1}. ${check}`),
    "",
    "Call a Service Company now if:",
    ...lines.callNow.map((item) => `- ${item}`),
    "",
    CALL_A_PRO,
    "",
    "Keep the reply short: after any safety or food safety steps, lead with the most likely cause, give the 3 to 5 checks that fit this case, always keep the safety steps, and ask at most one question (usually brand and model).",
  ].join("\n");
}

export const TROUBLESHOOTING_SKILLS: BuiltinSkill[] = [
  {
    name: "Walk-in cooler or freezer warm",
    description:
      "Playbook for a walk-in cooler or freezer running warm, icing up, or not holding temperature. " +
      "A walk-in cooler at 50 degrees is a warm cooler. Unless another emergency takes priority, " +
      "call load_skill with the exact name Walk-in cooler or freezer warm before writing the food-safety and equipment checks.",
    instructions: playbook({
      goal: "Help an operator protect the food in a warm walk-in cooler or freezer first, then get it back in range.",
      foodSafety: true,
      checks: [
        "Thermostat or controller: confirm the setpoint was not changed and the unit is not stuck in defrost.",
        "Power: check the breaker for the condenser and the evaporator. Reset a tripped breaker once. If it trips again, stop and call.",
        "Door: closes and seals fully, gasket not torn, strip curtain in place, door not propped. Check for ice on the frame or heater wire area.",
        "Evaporator (inside): fans running, coil not a solid block of ice, nothing stacked in front of the airflow.",
        "Condenser (outside or on the roof): fan running, coil not clogged with dust or grease. Owners can gently brush or vacuum the outside of the coil with power off.",
        "Drain: water pooling or ice on the floor can mean a plugged drain line.",
      ],
      callNow: [
        "The coil is iced solid, a breaker trips twice, the compressor hums but will not start, or there is a refrigerant leak sign.",
        "Temperature keeps climbing after the checks.",
      ],
    }),
  },
  {
    name: "Reach-in refrigeration not cold",
    description:
      "Playbook for a reach-in, undercounter, prep table or display cooler or freezer that is warm or not cooling.",
    instructions: playbook({
      goal: "Help an operator protect the food in a warm reach-in or undercounter unit first, then find why it is warm.",
      foodSafety: true,
      checks: [
        "Power: unit is plugged in, the outlet and breaker are on. Reset a tripped breaker once only.",
        "Setpoint: thermostat or controller not changed, no error code showing (note it).",
        "Door gaskets: no tears, door closes on its own, nothing stopping it. Try the dollar bill test: close the door on a bill, it should not slide out easily.",
        "Airflow: product not packed against the fan or vents inside, and the front grille and underside are not blocked.",
        "Condenser coil: usually behind the front grille or at the back. With the unit unplugged, brush or vacuum dust and grease off the outside of the coil.",
        "Location: not next to a fryer, oven or in direct sun, with room to breathe at the sides and back.",
      ],
      callNow: [
        "The compressor will not run, runs nonstop with no cooling, there is ice on the evaporator, or a breaker trips again.",
        "Any sign of a refrigerant leak.",
      ],
    }),
  },
  {
    name: "Ice machine not making ice",
    description:
      "Playbook for an ice machine making no ice, little ice, cloudy or soft ice, or showing a clean or error light.",
    instructions: playbook({
      goal: "Help an operator get an ice machine producing again.",
      checks: [
        "Bin full or bin switch: some machines stop when the bin control thinks the bin is full. Make sure nothing is blocking the bin sensor or curtain.",
        "Power and switch: machine is on (not in off or clean mode), breaker on. Reset a tripped breaker once only.",
        "Water supply: the water valve to the machine is open and the line is not kinked. Low water pressure means small or no cubes.",
        "Water filter: an old or clogged filter starves the machine. Check the filter date and replace if it is due.",
        "Error code or clean light: note the code or blink pattern. Many machines need a cleaning and sanitizing cycle on a schedule; follow the manufacturer manual for that model.",
        "Air-cooled condenser: front or top intake not blocked, coil not clogged. Room above about 90F slows ice making a lot.",
        "Drain: water backing up or the machine not draining can stop the cycle.",
      ],
      callNow: [
        "The error code repeats after a cleaning, the compressor will not run, there is no water entering with the supply open, or ice is frozen into the evaporator.",
      ],
    }),
  },
  {
    name: "Fryer not heating",
    description:
      "Playbook for a gas or electric fryer that will not heat, heats slowly, will not light, or shows an error.",
    instructions: playbook({
      goal: "Help an operator find why a fryer is not heating, with gas safety as the hard line.",
      checks: [
        "Gas fryer: if there is any gas smell, follow the safety stop and nothing else. A pilot or burner that will not light or keeps going out means turn it off and call a qualified technician. Do not relight, clean or adjust pilots, burners or gas valves.",
        "Power: even gas fryers usually need power for the controls. Check it is plugged in and the breaker is on. Reset a tripped breaker once only.",
        "Controls: the fryer is switched on, the setpoint is right, and no error code shows (note the code). Some fryers need a reset after a high-limit trip; the reset button location is in the owner manual.",
        "Oil level: oil at the fill line. Low oil can trip the high limit and is a fire risk.",
        "Filtering: after filtering, make sure the drain valve is fully closed and the filter pan is seated, since many fryers will not heat otherwise.",
      ],
      callNow: [
        "Any gas smell, a pilot or burner that will not light, the high limit trips again, or an error returns after one reset.",
        "Oil is smoking or heating out of control, but not burning: turn the fryer off first if you can do it safely, keep people back, and never put water on hot oil. If it catches fire, get everyone out and call 911.",
      ],
    }),
  },
  {
    name: "Combi or convection oven faults",
    description:
      "Playbook for a combi oven or convection oven that will not heat, shows an error code, has no steam, or the fan will not run.",
    instructions: playbook({
      goal: "Help an operator clear common combi or convection oven problems and get the error code to the right Service Company.",
      checks: [
        "Error code: write down the exact code or message and take a photo of the screen. It is the most useful thing for the Service Company.",
        "Power: breaker on, unit on. Reset a tripped breaker once only. Gas units: any gas smell means the safety stop.",
        "Door: fully closed and latched. Many ovens will not heat or run the fan with the door switch open. Check the door gasket.",
        "Water (combi): the water supply valve is open, the line is not kinked, and the water filter is not overdue. No steam or a water error often means supply or scale.",
        "Cleaning and descaling: run the built-in cleaning or descale program if the screen asks for it, using the manufacturer's chemicals per the manual.",
        "Drain (combi): drain not blocked, no water pooling under the unit.",
        "Air intake vents and fan cover: not blocked by pans or grease.",
      ],
      callNow: [
        "The fan will not turn, the oven will not heat after the checks, the code repeats, or a gas unit will not ignite.",
      ],
    }),
  },
  {
    name: "Dishwasher not cleaning or not heating",
    description:
      "Playbook for a commercial dishwasher or glasswasher leaving dishes dirty, not reaching temperature, not filling or not draining.",
    instructions: playbook({
      goal: "Help an operator get a commercial dishwasher cleaning and sanitizing again.",
      checks: [
        "Temperature: read the wash and rinse gauges. High-temp machines need a hot final rinse (often 180F); low-temp machines rely on sanitizer. Not reaching temperature means dishes are not sanitized, so hand-wash and sanitize until fixed.",
        "Chemicals: detergent, rinse aid and sanitizer containers not empty, pickup tubes in the product and not kinked.",
        "Wash and rinse arms: remove and clean the nozzles, which clog with food and scale. Make sure they spin freely.",
        "Scrap screens and filters: pull and clean them. Dirty water ruins results.",
        "Fill and drain: water supply open, drain not clogged, overflow clear. Drain and refill the tank if the water is dirty.",
        "Booster heater (high-temp): breaker on. Reset once only. Note any error lights.",
        "Loading: racks not overloaded, items not nesting, pre-scrape done.",
      ],
      callNow: [
        "Rinse temperature stays low, the booster will not heat, the machine leaks, will not fill or drain after the checks, or a breaker trips again.",
      ],
    }),
  },
  {
    name: "Steam table or hot holding not hot",
    description:
      "Playbook for a steam table, hot food well, holding cabinet or heat lamp not keeping food hot.",
    instructions: playbook({
      goal: "Help an operator keep hot food at a safe temperature and find why the holding unit is cold.",
      checks: [
        "Food safety: hot food should stay at 135F or above. Probe the food, not just the unit, and follow their food safety plan for anything that dropped.",
        "Power: plugged in, breaker on, switch on. Reset a tripped breaker once only.",
        "Setpoint: dial or controller set high enough, no error code (note it).",
        "Water (wet wells): water at the right level. Running a wet well dry can trip the high limit or damage it. Let it cool before adding water.",
        "Lids and pans: covers on, pans seated, no gaps letting heat escape.",
        "Holding cabinet: door closes and seals, vents not blocked, water pan filled if it is a humidified cabinet.",
      ],
      callNow: [
        "The element does not heat at all, the unit trips the breaker again, or a gas-fired unit has any gas smell (safety stop).",
      ],
    }),
  },
  {
    name: "Griddle or charbroiler problems",
    description:
      "Playbook for a griddle or charbroiler with uneven heat, burners not lighting, pilot out, or not heating.",
    instructions: playbook({
      goal: "Help an operator with griddle and charbroiler heat problems while keeping gas work off limits.",
      checks: [
        "Gas units: any gas smell means the safety stop. A pilot or burner that keeps going out means turn it off and call a qualified technician. Do not relight, clean or adjust pilots, burners or gas valves.",
        "Electric units: breaker on, switch and thermostat on. Reset a tripped breaker once only.",
        "Thermostat setting: right temperature, each zone set as intended.",
        "Cleaning: a heavy carbon or grease layer causes uneven heat. Scrape and clean the plate or grates per the manual, with the unit cool.",
        "Charbroiler radiants or briquettes: seated properly, not clogged with grease (only with the unit off and cool).",
        "Grease trough and drawer: emptied. A full grease drawer is a fire risk.",
      ],
      callNow: [
        "Burners will not light, the flame is yellow, lifting or uneven, a pilot keeps going out, or any gas smell.",
        "Electric zones stay cold after the checks.",
      ],
    }),
  },
  {
    name: "Slicer safety and problems",
    description:
      "Playbook for a meat or deli slicer: safe cleaning, dull blade, motor not running, or uneven slices.",
    instructions: playbook({
      goal: "Help an operator use and clean a slicer safely, and know when it needs a Service Company.",
      checks: [
        "Before touching the blade area for any reason: turn it off, unplug it, and set the thickness gauge to zero so the blade edge is covered.",
        "Cut-resistant gloves for cleaning and blade handling. Wipe from the center of the blade outward, never across the edge.",
        "Guards: the blade guard, ring guard and carriage are in place. Never run the slicer with a guard missing.",
        "Not running: plugged in, breaker on, switch on. Many slicers will not start unless the carriage and guards are seated. Reset a tripped breaker once only.",
        "Uneven or ragged slices: usually a dull blade. Sharpen only with the built-in sharpener per the manual.",
        "Cleaning and sanitizing on schedule per the manual and local health code.",
      ],
      callNow: [
        "The blade is chipped or wobbles, a guard is broken or missing, the motor hums but will not turn, or the unit sparks or smells hot.",
      ],
    }),
  },
];
