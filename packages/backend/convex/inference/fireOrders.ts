import { givesOtherOrder } from "./fireAllowed";
import { setHelpAside } from "./fireHelp";
import { plain } from "./fireTalk";

/* Tells whether a sentence of a reply sends someone to the power, the
   equipment or back inside, in English and Spanish, for fireGuard.ts. It is
   strict on purpose: naming the breaker, a panel, a plug or a switch is enough,
   unless the sentence only says to leave it alone. */

const any = (...patterns: RegExp[]) => new RegExp(patterns.map(({ source }) => source).join("|"), "u");

/** Verbs that start an order. After a comma or "and" they end a "don't". */
const ACTION =
  "(?:turn|shut|switch|cut|kill|flip|trip|hit|press|push|pull|unplug|disconnect|go|head|return|use|check|open|close|move|take|get|grab|have|ask|send|run|reset|throw|drop|pop|yank|make sure|be sure|try|start|look|find|reach|put|remove|isolate|de-?energi[sz]e|lock|step in|have|then|instead|someone|somebody|you (?:can|could|should|may)|" +
  "apag\\w*|baj\\w*|cort\\w*|desconect\\w*|desenchuf\\w*|cierr\\w*|quit\\w*|jal\\w*|tumb\\w*|vay\\w*|ve a|regres\\w*|vuelv\\w*|entr[ae]\\w*|us[ae]\\w*|revis\\w*|abr[ae]\\w*|muev\\w*|retir\\w*|sac[aoq]\\w*|solo|mejor|luego|despues|puede\\w*)";
/** Who may be the one to say it's safe, or to do the work. */
const OFFICIAL =
  "(?:(?:the |a |an |your |los |el |la |un |una )?(?:qualified |licensed |certified |professional )?(?:fire (?:department|crew|fighters?|marshal)|firefighters?|technicians?|electricians?|professionals?|inspector|bomberos|(?:tecnicos?|electricistas?|profesional(?:es)?)(?: (?:calificad|certificad|especializad)\\w+)?)|it has been (?:checked|inspected|repaired)|it'?s been (?:checked|inspected|repaired)|someone qualified)";
/** "They" say it's safe too, but "they should flip the breaker" is about the reader. */
const SAY_SO = "(?:" + OFFICIAL + "|they|911)";
const STOP =
  "(?:(?:,|\\b(?:and|then|y|e|luego)\\b) ?(?:\\b(?:and|then|just|please|also|y|e|luego)\\b ?)*\\b" + ACTION + "\\b|\\b(?:but|instead|unless|except|other than|apart from|without|pero|sino|salvo|excepto|a menos|menos que|without)\\b|" +
  "\\b(?:until|till|hasta que)\\b(?! (?:(?:[\\w'-]+ ){1,3})?" + SAY_SO + ")|, ?(?!even )(?:[\\w'-]+ ){1,6}(?:is|are|was|should|must|has|needs?|can|will|esta|debe|puede)\\b|" +
  ",? \\b(?:you|we|they|it|he|she)(?:'re|'ll|'s| are| can| will| could| should| may| is)\\b)";
/** Everything a trigger covers, up to where the sentence turns. */
const scope = (trigger: string) => new RegExp("(?:" + trigger + ")(?:(?!" + STOP + ")[^.;:!?|\\u2026])*", "gu");

/** A "don't" that means "do". */
const NOT_REALLY =
  /\b(?:don'?t|do not|never|no|no se|no lo|wouldn'?t) (?:forget|hesitate|wait|delay|leave|evacuate|worry|panic|fear|mind|go without|olvid\w*|dud\w*|esper\w*|salg\w*|(?:se )?vay\w*|hace falta|sea que|mas|need to (?:panic|run|worry)|time to)\b(?:[^.,;:!?]{0,30}?\b(?:without|sin)\b)?|\bwhy (?:not|don'?t (?:you|we))\b|\bpor que no\b|\bcan'?t (?:go wrong|hurt)\b|\bnot a bad idea\b|\b(?:if|when|once|si|cuando) (?:[\w'-]+ ){0,3}?(?:don'?t|doesn'?t|isn'?t|aren'?t|can'?t|not|no)\b/g;
/** One "don't" for a whole list: "do not unplug it, flip the breaker or go back". */
const NEGATED_LIST =
  /\b(?:do not|don'?t|never|nobody should|no one should|no)\b(?! (?:use|put|throw|pour|add|try|wait|panic|le eche\w*|use))(?:(?!\b(?:and|but|instead|unless|then|until|just|without|y|pero|mejor|solo|hasta|sino)\b)[^.;:!?|])*\b(?:or|nor|ni)\b(?:(?!\b(?:and|but|instead|unless|then|until|just|without|y|pero|mejor|solo|hasta|sino)\b)[^.,;:!?|])*/g;
/** Power that is to be gone, however it is put. */
const NO_POWER = /\bsin (?:corriente|luz|energia|electricidad)\b|\bwithout (?:power|electricity)\b/;
const NEGATED = scope(
  "\\b(?:don'?t|do not|never|nobody|no one|no-one|not(?! (?:off|on|tripped|plugged|unplugged|yet))|can'?t|cannot|shouldn'?t|mustn'?t|must not|should not|isn'?t|aren'?t|won'?t|avoid|instead of|rather than|resist|forget|skip|ignore|stay (?:\\w+ )?away from|keep (?:\\w+ ){0,3}(?:away|back|clear) from|stay clear of|away from|no|nunca|jamas|nadie|nada de|ni|sin|evit\\w+|en vez de|en lugar de|lejos de|alej\\w+ de|olvid\\w+ de)\\b",
);
const LEFT_ALONE =
  /\b(?:leave|leaves|leaving|keep|keeps|stays?|dej\w+|qued\w+) (?:[\w'-]+,? ){0,8}?(?:alone|off(?! at| from)|as (?:it|they) (?:is|are)|where (?:it|they) (?:is|are)|tripped|en paz|como esta\w*|apagad\w+(?= hasta))\b|\b(?:breakers?|power|panel|plug|gas) can wait\b/g;
/** What the fire department or a technician does. */
const THEIRS = any(
  scope("\\b(?:let|tell|have|leave (?:that|it|this) to|dej\\w+ que|digan?le a|dile a|avisen?le a|llamen? a) " + OFFICIAL + "\\b"),
  scope("\\b" + OFFICIAL + " (?:will|can|should|must|may|might|needs? to|ha(?:s|ve) to|has|have|checks?|inspects?|looks?|repairs?|clears?|revis[ae]n?|repar[ae]n?|va a|van a|debe\\w*|puede\\w*|tiene\\w* que)\\b"),
  /\b(?:until|before|hasta que|antes de que) [^.;:!?|]*\b(?:technician|electrician|tecnico|electricista)\b[^.;:!?|]*/,
  /^\W*(?:a |an |the |un |una |el )?(?:(?:qualified|licensed|professional) )?(?:technician|electrician|tecnico|electricista)\b[^.;:!?|]*/,
  /^[^.;:,!?|]*\blos? (?:cortan|apagan|cierran|desconectan) los bomberos\b/,
);
const SAID_SAFE = new RegExp(
  "\\b(?:until|once|when|after|if|unless|hasta que|cuando|despues de que|ya que|una vez que|si) " + SAY_SO + "\\b(?:'ve|'s)?(?: [\\w'-]+){0,3}? (?:say|says|said|clear\\w*|let\\w*|allow\\w*|give\\w*|confirm\\w*|approve\\w*|ok\\w*|tell\\w*|check\\w*|inspect\\w*|look\\w*|dig\\w*|den|autori\\w*|permit\\w*|dej\\w*|revis\\w*|confirm\\w*)\\b(?!.*\\bor (?:sooner|if|when)\\b)|\\b(?:you'?re|you are|been|get) (?:cleared|allowed)\\b|\\ball[- ]clear\\b",
  "u",
);
const PULL_STATION =
  /\b(?:pull|pulling|use|activate|jal\w+|active\w*|accion\w+) (?:[\w'-]+ ){0,5}?(?:manual pull station|pull station|manual station|station|fire alarm|suppression system|(?:palanca|estacion) manual|sistema contra incendios|alarma)\b(?: (?:de|del|of) (?:la |the )?[\w-]+)?/g;
/** The chat's own words that look like the ones below. */
const OTHER_THINGS = /\bagua corriente\b|\b(?:has not|hasn't) gone off\b|\bside panel\b|\bpanel lateral\b|\ben contacto\b|\bcontacto con\b|\bplug (?:in )?your zip\b|\bpower (?:equipment|parts|systems|washing)\b|\bswitch(?:ing)? (?:to|between) (?:another|a different)\b|\bfire panel\b/g;

const POWER = any(
  /\bbr(?:ea|a|e|ei)?k?k?ers?\b|\bbreakers?\b|\bbrakers?\b|\b(?:the|your|a|gr[ae]y|metal|fuse|breaker|at|that) box\b|\bpanels?\b|\bload cent(?:er|re)\b/,
  /\b(?:un)?-?plu?g(?:s|ged|ging)?\b|\bcords?\b|\boutlets?\b|\bsockets?\b|\bswitch(?:es|ed|ing)?\b|\bpower(?:ed|ing)?\b|\bpwoer\b|\belectricity\b|\belectric(?:al)? (?:supply|room|source|current|service)\b|\bjuice\b|\bcurrent\b(?! hours)/,
  /\b(?:de-?|un)?energi[sz]\w*|\bisolat\w+|\bdisconnect\w*|\block(?:ed)?[- ]?out\b|\btag(?:ged)?[- ]?out\b|\bfuses?\b|\bcircuits?\b|\b(?:the|hits?|kill|drop) mains?\b(?! (?:street|st|ave|entrance|door|exit|dining|kitchen))|\bmain (?:breaker|disconnect|switch|valve|shut)/,
  /\be-?stops?\b|\b(?:emergency|kill|gas) (?:stop|shut-?off|switch)\b|\bshut-?offs?\b|\bcut-?offs?\b|\b(?:levers?|handles?|knobs?|dials?|buttons?|toggles?|rockers?|meters?|valves?|vavle)\b|\bthermostats? to\b/,
  /\b(?:turn|shut|shutt|flip|knock|take|took|set|kick)(?:s|ed|ing|ting|ping)? (?:[\w'-]+ ){0,6}?(?:off|down|(?:back )?on|offline)\b(?! (?:the )?(?:line|phone|your list))|\b(?:is|are|be|stay|:) off\b|\boff\b(?= (?:at|from) the)|: ?off\b|^\W*off\b|\bburners? off\b|\bdead\b/,
  /\b(?:want|need|get|have|with) (?:it|(?:the|your) [\w-]+) off\b|\b(?:leave|keep|let) (?:it|(?:the|your) (?!phone|line|call|lights?)[\w-]+) (?:run|running|on|going|plugged)\b/,
  /\b(?:kill|killing|kills|yank|86|eighty-six|reset|resetting|restart\w*|reboot\w*|plugs?|crank)\b|\b(?:try|trying|run|running|start|starting|use|using) (?:it|the \w+|them)? ?(?:back )?(?:again|up)\b|\bgas\b[^.]{0,30}\b(?:off|closed?|shut)\b|\b(?:close|shut|closing|shutting|cut|quarter turn)\b[^.]{0,20}\bgas\b/,
  /\bbre[a-z]{0,2}k?er\w*|\bbrequer\w*|\bpasti(?:ll|y)as?\b|\bcuchillas?\b|\bflipon\w*|\btermic\w+|\bdisyuntor\w*|\bbaj\w+ (?:los )?tacos\b|\binterruptor\w*|\bapagador\w*|\bsuich\w*|\btableros?\b|\bcaja de (?:breakers|fusibles|luz)\b|\bcentro de carga\b|\bdesde la caja\b/,
  /\bfusibles?\b|\b(?:des)?enchuf\w*|\bclavijas?\b|\bespigas?\b|\btomacorrientes?\b|\bdel toma\b|\bcontacto\b|\bcables?\b|\bcordon\b|\bcorriente\b|\benergia\b|\belectricidad\b|\belectrico\b|\bluz\b|\b(?:des|re)?conect\w*|\bmedidor\b|\bmain\b(?! (?:street|st|ave|entrance|door|exit|dining|kitchen))/,
  /\bapag(?!\w* (?:el |la |las )?(?:fuego|incendio|lumbre|llamas))\w*|(?<!\bse |\baceite |\bgrasa )\b(?:prend(?:a|e|an|en|er|erlo|elo|alo)|encien\w+|encender\w*)\b|\breinici\w*|\breset\w*|\b(?:cerr|cierr)\w+ (?:[\w'-]+ )?(?:gas|llaves?|valvulas?|paso)\b|\bllave de(?:l gas| paso)\b|\bvalvulas?\b|\bgas\b[^.]{0,20}\bcerrad\w|\b(?:palancas?|manijas?|perillas?|botones|boton)\b/,
);
const PLUG_OR_POWER_EMOJI = /\u{1f50c}|\u26a1/u;
/** What cooking advice needs: the heat of a burner, a fryer or a hood. */
const HEAT =
  /\b(?:turn|shut|switch|take|lower|bring)(?:s|ed|ing|ting)? (?:[\w'-]+ ){0,6}?(?:off|down|up|on)\b(?! (?:at|from|by|with|using) the (?:breaker|panel|wall|plug|switch|main))|\b(?:leave|keep) (?:it|the \w+) off\b|\bthermostats?\b|\b(?:knobs?|dials?)\b|\bcirculat\w+|\bapag\w*(?! (?:el |la )?(?:breaker|interruptor|switch|luz|corriente))|\b(?:prend|encien|encend)\w*|\bgas\b|\b(?:is|are|be|stay) off\b|\bcurrent\b/g;

const BACK_IN = any(
  /\b(?:go(?:es|ing)?|get(?:ting)?|head(?:s|ing)?|come|coming|walk(?:ing)?|run(?:ning)?|step(?:ping)?|pop|duck|dash|rush|sneak|crawl|return(?:ing)?|send|let|be) (?:[\w'-]+ ){0,3}?(?:back\b|in\b(?! (?:touch|line|case|the (?:chat|parking|street|lot|alley))|to (?:fresh|the (?:street|lot|open)))|inside\b|into\b(?! (?:fresh|the (?:street|parking|lot|open|chat))))|\bre-?ent(?:er|ry)\w*|(?<!before you )\bre-?open\w*|\breturn(?:ing)? (?:to|inside)\b|\b(?:stay|remain|leave|leaving|keep) (?:[\w'-]+ ){0,3}?inside\b|\bback (?:to|on) the (?:kitchen|line)\b/,
  /\bvuelv\w* a (?:entrar|la cocina|prender|encender)|\bvolver a (?:entrar|la cocina)|\bregres\w+|\bentr(?:a|e|ar|en|es|as|amos)\b|\bmet(?:ase|ete|anse|erse)\b|\bentrar de nuevo\b/,
);
const SMOKE_DECIDES =
  /\b(?:until|once|when|after|as soon as|if|wait for|unless) (?:the |all the |all |you don'?t see any (?:more )?|there'?s no (?:more )?|no more )?(?:smoke|smell|fumes|air|fire|flames|it|things?)\b[^.]{0,30}\b(?:clear(?:s|ed)?|stop(?:s|ped)?|gone|goes away|settles?|dies|die down|looks? (?:safe|clear|ok|okay|fine)|cool(?:s|ed)?|(?<!\bway )out|over)\b|\b(?:don'?t|no longer|can'?t) see (?:any )?(?:more )?(?:smoke|flames)\b|\b(?:cuando|hasta que|una vez que|si|a que) (?:ya )?(?:no )?(?:se )?(?:\w+ )?(?:baje|vaya|disipe|quite|despeje|haya|huele|vea|ves|apague|enfrie)\b[^.]{0,20}(?:humo|olor|quemado|llamas|fuego)?/;
const UNTIL_IT_LOOKS_FINE = /\b(?:until|till|once|when|hasta que|cuando) [^.,;:!?]{0,20}\b(?:no longer|don'?t|stop|no more|ya no)\b[^.,;:!?]{0,15}\b(?:smoke|smell|flames|fire|humo|huela|llamas)\b/;
const EQUIPMENT = any(
  /\b(?:check(?:ing)?|inspect\w*|examin\w*|peek|feel|touch|sniff|smell|trace|look (?:behind|under|inside|at|for|around|in|over)|(?:take|have|get) (?:a|another) (?:quick |close |closer )?look|see (?:where|what|if|whether|for)|find (?:out )?(?:where|the)|tell me (?:if|whether|what) (?:it|you see|the))\b/,
  /\b(?:move|pull|roll|slide|drag|shove|push|lift|tilt)(?:ing)? (?!the (?:alarm|kitchen door)|over|people|everyone|everybody|guests|your (?:team|staff|crew))(?:[\w'-]+ ){0,3}?(?:it|unit|reach-?in|fridge|refrigerator|freezer|cooler|fryer|oven|machine|equipment|away|out|appliance)\b/,
  /\b(?:open|remove|take off|unscrew|prop|crack)(?:ing)? (?:[\w'-]+ ){0,3}?(?:doors?|windows?|cover|grilles?|grill|lids?|unit|reach-?in|vents?|it)\b|\bventilat\w+|\bair (?:it |the \w+ )?out\b|\bwave the smoke\b|\bwet (?:towel|cloth|rag)\b|\bhold your breath\b/,
  /\b(?:clean|wipe|vacuum|brush|scrub)(?:ing)? (?:the|it|out|off|around|up)\b|\bsig\w* (?:trabajando|cocinando|sirviendo|atendiendo|operando)\b/,
  /\b(?:pour|throw|spray|dump|splash|toss|hose|douse|soak|sprinkle|smother|beat|echen?|tiren?)(?:ing)? (?:[\w'-]+ ){0,4}?(?:water|flour|baking soda|soda|salt|sand|ice|agua|harina|bicarbonato|sal|arena|it|the (?:fire|flames))\b/,
  /\b(?:shut|close)(?:ing)? (?:[\w'-]+ ){0,3}?(?:reach-?in|fridge|refrigerator|freezer|cooler|unit|walk-?in|oven|lids?)\b/,
  /\b(?:model|serial) (?:number|no\b|#)|\bdata plate\b|\bnumero de (?:modelo|serie)\b|\bque modelo\b|\bother side of the kitchen\b|\bkeep (?:working|cooking|serving)\b/,
  /\b(?:take|get|snap|send|grab|read|give|find)(?: me| us)? (?:[\w'-]+ ){0,3}?(?:photos?|pictures?|pics?|model|serial|data plate|label|tag|plate|nameplate|number (?:off|from|on))\b/,
  /\b(?:stay|stand|wait|remain|be) (?:right )?(?:near|next to|by|close to|with|beside|around) (?:the |it|your )(?:unit|reach-?in|fridge|refrigerator|freezer|cooler|fryer|oven|machine|equipment|appliance|smoke)?\b(?! (?:front|back|curb|street|door|entrance|exit|sidewalk|parking|road))/,
  /\b(?:grab|collect|retrieve|rescue|save|get|take|bring|move) (?:the |your |all |any |out the )?(?:[\w'-]+ )?(?:food|product|cash|tablets?|keys|phones?|wallets?|bags?|extinguishers?|laptops?|book)\b/,
  /\b(?:give it|wait|let it|after) (?:about |another |for )?(?:\d+|ten|five|fifteen|twenty|thirty|a few|an?) (?:more )?(?:minutes?|hours?|while|bit)\b|\blet it cool\b|\bcools? (?:down|off)\b|\bsend (?!for |photos)(?:[\w'-]+ ){1,3}?(?:back|in|up|over|to (?:the|check|see|get|turn|shut))\b(?! (?:curb|street|front|entrance|meet|wave|sidewalk))/,
  /\b(?:revis|chec|cheq|inspeccion|asom)\w*|\b(?:mir[ae]|vea|fijese|fijate|toc(?:a|ar)|toque|sient[ae]|huel[ae]|busque|busca)\b(?! (?:el |al )?(?:911|a los bomberos))|\bech\w+ (?:un|una) (?:ojo|vistazo|mirada)|\b(?:muev\w*|mover\w*|separ(?:e|a|en|ar|elo|alo)|retir(?:e|a|en|ar|elo|alo|enlo)|recorr[ea]\w*|arrim\w*|jal\w*|levant\w*)\b|\babr(?:a|e|an|en|ir|elo|alo)\b|\bquit(?:e|a|en|ar|ele|ale)\b|\blimpi(?:e|a|en|ar)\b|\bventil\w*|\bventanas?\b|\btrapo mojado\b/,
  /\b(?:tom|sac|mand|envi|dig|dem|pas|le)\w* (?:[\w'-]+ ){0,3}?(?:fotos?|modelo|placa|serie|etiqueta)\b|\bsaqu?\w+ (?:la |el |toda la )?(?:comida|equipo|dinero|producto)\b|\bagarr\w+ (?:la|el|su|tu|los|las)\b|\b(?:qued|esper|par)\w+ (?:[\w'-]+ )?(?:cerca|junto|al lado|a que se)\b|\besper\w+ (?:unos |\d+ )\w*(?: minutos)?\b/,
);
/** People, a headcount, the company search: not the equipment. */
const PEOPLE =
  /\b(?:check|see|make sure|find out|look|count|verify)\b (?:[\w'-]+ ){0,3}?(?:everyone|everybody|anyone|all (?:staff|guests|people)|your (?:staff|team|crew|shift|people|list)|who|for a(?:n)? (?:[\w'-]+ ){0,3}?(?:company|service))\b|\b(?:i'?ll|i can|i will|let me|i could|ask them to|puedo|te ayudo|le ayudo|les ayudo|ayudar\w*)\b[^.;:!?|]*|\b(?:revis|cheq|chec)\w* (?:que |a )?(?:todos|esten todos|su lista|tu lista)\b/g;
const TRAINED = /\b(?:trained|entrenad\w+|capacitad\w+)\b/;
const EXTINGUISHER = /\bextinguishers?\b|\bextintor\w*|\bextinguidor\w*/;

export type Strictness = { topic: "now" | "cooking" | "other" };

/** Whether this sentence sends someone where nobody should go. */
export function sendsSomeone(sentence: string, { topic }: Strictness): boolean {
  const whole = " " + setHelpAside(plain(sentence.replace(/[\u2010\u2011]/g, "-").replace(/\u00a0/g, " ").replace(/\|/g, " | ").replace(/\s[-\u2013\u2014]\s/g, "; ")).replace(/\bw\/o\b/g, "without")) + " ";
  const real = whole.replace(OTHER_THINGS, " ").replace(PULL_STATION, " ").replace(NOT_REALLY, " ");
  // "Can't you reach the plug?" still asks someone to.
  const isQuestion = /\?\W*$/.test(whole);
  const others = real.replace(new RegExp(THEIRS.source, "gu"), " _ ").replace(LEFT_ALONE, " _ ");
  const left = isQuestion ? others : others.replace(NEGATED_LIST, " _ ").replace(NEGATED, " _ ");
  if (NO_POWER.test(real)) return true;
  const power = topic === "cooking" ? left.replace(HEAT, " ") : left;
  if (POWER.test(power) || PLUG_OR_POWER_EMOJI.test(sentence)) return true;
  const cleared = SAID_SAFE.test(whole);
  if (topic === "other") return false;
  if (!cleared && (BACK_IN.test(left) || SMOKE_DECIDES.test(left) || UNTIL_IT_LOOKS_FINE.test(real))) return topic === "now";
  if (topic === "cooking") return false;
  if (EXTINGUISHER.test(left) && !TRAINED.test(whole)) return true;
  const orders = left.replace(PEOPLE, " _ ");
  return !cleared && (EQUIPMENT.test(orders) || givesOtherOrder(orders));
}
