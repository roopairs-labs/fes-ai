/* Words the assistant may add to a store search on its own: plain names for
   parts, equipment, materials, sizes and units. A brand, a number, a person,
   a place or anything else must come from the person (chatTerm.ts). Keep it
   to words that say nothing about who is asking. Singular, lower case, and
   sent the way they are written here. */

const PARTS = `
  part assembly kit set pack pair thermostat thermometer thermocouple thermopile
  gasket seal ring washer nut bolt screw stud clip clamp bracket mount plate cover
  lid panel guard grille screen door drawer handle latch hinge knob dial switch
  button relay contactor capacitor resistor transformer fuse breaker board control
  controller timer sensor probe element igniter ignitor electrode pilot burner
  orifice valve solenoid regulator manifold pump impeller motor fan blade blower
  belt pulley bearing bushing shaft gear chain sprocket coupling spring caster
  wheel leg foot shelf rack tray pan basket hook hose tube tubing pipe fitting
  elbow tee adapter connector nozzle faucet spout sprayer cartridge aerator drain
  strainer trap filter compressor condenser evaporator coil drier
  accumulator receiver cord cable wire harness plug outlet receptacle terminal
  lamp bulb ballast light fixture battery charger lock key closer curtain strip
  brush scraper liner bag blanket insulation tape sealant caulk grease oil
  lubricant cleaner descaler limit defrost heater heating cooling
`;

const EQUIPMENT = `
  fryer oven range stove griddle grill broiler charbroiler steamer kettle skillet
  rotisserie smoker toaster microwave warmer cabinet table station dishwasher
  dishmachine sink disposer refrigerator fridge freezer cooler chiller merchandiser
  walk reach undercounter countertop ice machine maker bin dispenser beverage
  coffee brewer grinder espresso blender mixer slicer processor peeler scale hood
  exhaust boiler furnace hvac air conditioner condensing rooftop unit handler
  water toilet urinal flushometer tank softener vacuum washer dryer ladder drill
  tool saw wrench glove towel paper
`;

const QUALITIES = `
  commercial industrial residential replacement universal compatible oem genuine
  original aftermarket new spare heavy duty high low medium temperature temp
  pressure speed limit safety manual automatic digital mechanical electronic
  electric electrical gas natural propane liquid lp hot cold adjustable flexible
  rigid single double triple dual multi round square rectangular flat straight
  curved left right front rear back top bottom upper lower inner outer side
  small large long short wide deep mini full half black white gray grey red blue
  green yellow stainless steel aluminum aluminium brass copper bronze iron cast
  galvanized chrome plastic nylon rubber silicone foam vinyl glass ceramic
  magnetic waterproof outdoor indoor style type size model number series pleated
  programmable wireless wifi run start direct drive
`;

const UNITS = `
  v volt voltage vac vdc a amp ampere w watt kw hz hertz ph phase hp rpm btu
  mfd uf microfarad in inch ft foot feet mm cm m meter yd yard sq cu oz ounce lb
  pound kg gram g ton gal gallon qt quart pt pint l liter ml psi gpm cfm degree f c
  fahrenheit celsius awg gauge od id x diameter length width height merv ct count
`;

const JOINING = "for with without and or of to by on per fits";

const wordsOf = (...lists: string[]): ReadonlySet<string> =>
  new Set(lists.join(" ").split(/\s+/).filter(Boolean));

export const TRADE_WORDS = wordsOf(PARTS, EQUIPMENT, QUALITIES, UNITS, JOINING);
export const THINGS = wordsOf(PARTS, EQUIPMENT);
export const DESCRIPTIONS = wordsOf(QUALITIES, UNITS);

/** A word as it is, and with its plural ending added or removed. */
export function spellings(word: string): string[] {
  return [
    word,
    ...(word.length > 2 ? [`${word}s`, `${word}es`] : []),
    ...(word.length > 3 ? [word.replace(/s$/, ""), word.replace(/es$/, ""), word.replace(/ies$/, "y")] : []),
  ];
}

/** The list's own spelling of a word, or null when it isn't on the list. */
export function tradeWord(word: string): string | null {
  return spellings(word).find((spelling) => TRADE_WORDS.has(spelling)) ?? null;
}
