import { givesOtherOrder } from "./fireAllowed";
import { setHelpAside } from "./fireHelp";
import { type FireTopic, plain } from "./fireTalk";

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
  "(?:(?:,|\\b(?:and|then|y|e|luego)\\b) ?(?:\\b(?:and|then|just|please|also|y|e|luego)\\b ?)*\\b" + ACTION + "\\b|\\b(?:but|instead|unless|except|other than|apart from|without|pero|sino|salvo|excepto|a menos|menos que|without)\\b|, (?:just|only|solo|nada mas)\\b|" +
  "\\b(?:until|till|hasta que)\\b(?! (?:(?:[\\w'-]+ ){1,3})?" + SAY_SO + ")|, ?(?!even )(?:[\\w'-]+ ){1,6}(?:is|are|was|should|must|has|needs?|can|will|esta|debe|puede)\\b|" +
  ",? \\b(?:you|we|they|it|he|she)(?:'re|'ll|'s| are| can| will| could| should| may| is)\\b)";
/** Everything a trigger covers, up to where the sentence turns. */
const scope = (trigger: string) => new RegExp("(?:" + trigger + ")(?:(?!" + STOP + ")[^.;:!?|\\u2026])*", "gu");

/** A "don't" that means "do". */
const NOT_REALLY =
  /\b(?:don'?t|do not|never|no|no se|no lo|wouldn'?t) (?:forget|hesitate|wait|delay|leave|evacuate|worry|panic|fear|mind|go without|olvid\w*|dud\w*|esper\w*|salg\w*|(?:se )?vay\w*|hace falta|sea que|mas|need to (?:panic|run|worry)|time to)\b(?:[^.,;:!?]{0,30}?\b(?:without|sin)\b)?|\b(?:never|don'?t|do not) (?:walk|step|run|move) away\b|\b(?:no|nothing|any) (?:harm|problem|danger|risk|wrong|trouble) (?:in|with|to)\b|\bno (?:hay|tiene|pasa) (?:\w+ )?(?:problema|peligro|riesgo|nada) (?:en|con|de|si)\b|\bwhy (?:not|don'?t (?:you|we))\b|\bpor que no\b|\bcan'?t (?:go wrong|hurt)\b|\bnot a bad idea\b|\bno (?:problem|prob|worries|biggie|sweat|doubt|matter what|need to (?:wait|worry|panic|hesitate))\b|\b(?:no hay|sin) problema\b|\bno (?:te|se|le|les|os) preocup\w*|\b(?:if|when|once|si|cuando) (?:[\w'-]+ ){0,3}?(?:don'?t|doesn'?t|isn'?t|aren'?t|can'?t|not|no)\b/g;
/** One "don't" for a whole list: "do not unplug it, flip the breaker or go back". */
const NEGATED_LIST =
  /\b(?:do not|don'?t|never|nobody should|no one should|no)\b(?! (?:use|put|throw|pour|add|try(?! to)|wait|panic|le eche\w*|use))(?:(?!\b(?:and|but|instead|unless|then|until|just|without|y|pero|mejor|solo|hasta|sino)\b)[^.;:!?|])*\b(?:or|nor|ni)\b(?:(?!\b(?:and|but|instead|unless|then|until|just|without|y|pero|mejor|solo|hasta|sino)\b)[^.,;:!?|])*/g;
/** Power that is to be gone, however it is put. */
const NO_POWER = /\bsin (?:corriente|luz|energia|electricidad)\b|(?<!\b(?:hours?|minutes?|days?|long|time|while) )\bwithout (?:power|electricity)\b/;
const NEGATED = scope(
  "\\b(?:don'?t|do not|never|nobody|no one|no-one|not(?! (?:off|on|tripped|plugged|unplugged|yet))|can'?t|cannot|shouldn'?t|mustn'?t|must not|should not|isn'?t|aren'?t|won'?t|avoid|instead of|rather than|resist|forget|skip|ignore|stay (?:\\w+ )?away from|keep (?:\\w+ ){0,3}(?:away|back|clear) from|stay clear of|away from|no|nunca|jamas|nadie|nada de|ni|sin|evit\\w+|en vez de|en lugar de|lejos de|alej\\w+ de|olvid\\w+ de)\\b",
);
const LEFT_ALONE =
  /^\W*[\w ,/'-]{1,60}[:|] ?(?:(?:leave|let) (?:it|them) (?:alone|be)|no (?:l[oa]s? toqu\w+|tocar))\W*$|\b(?:leave|leaves|leaving|keep|keeps|stays?|dej\w+|qued\w+) (?:[\w'-]+,? ){0,8}?(?:alone|off(?! at| from)|out of (?:use|service|order)|plugged in(?=\W*$| and)|(?:exactly )?(?:as|where) (?:it|they) (?:is|are)|the way (?:[\w'-]+ ){1,3}left (?:it|them)|tripped|en paz|como esta\w*|conectad\w+|enchufad\w+|apagad\w+(?= hasta))\b|\b(?:breakers?|power|panel|plug|gas) can wait\b/g;
/** What the fire department or a technician does. */
const THEIRS = any(
  scope("\\b(?:let|tell|have|leave (?:that|it|this) to|dej\\w+ que|digan?le a|dile a|avisen?le a|llamen? a) " + OFFICIAL + "\\b"),
  scope("\\b" + OFFICIAL + " (?:will|can|should|must|may|might|needs? to|ha(?:s|ve) to|has|have|checks?|inspects?|looks?|repairs?|clears?|revis[ae]n?|repar[ae]n?|va a|van a|debe\\w*|puede\\w*|tiene\\w* que)\\b"),
  new RegExp("\\b(?:until|before|hasta que|antes de que) [^.,;:!?|]*\\b(?:technician|electrician|tecnico|electricista)\\b(?:(?!,? (?:and |then |just |please )?" + ACTION + "\\b)[^.;:!?|])*"),
  /^[^.;:!?]*\b(?:is|are) (?:the )?(?:fire (?:crew|department)|firefighters)'?s?'? job\b[^.;:!?]*/,
  /^\W*(?:a |an |the |un |una |el )?(?:(?:qualified|licensed|professional) )?(?:technician|electrician|tecnico|electricista)\b[^.;:!?|]*/,
  /^[^.;:,!?|]*\blos? (?:cortan|apagan|cierran|desconectan) los bomberos\b/,
);
const SAID_SAFE = new RegExp(
  "\\b(?:until|once|when|after|if|unless|hasta que|cuando|despues de que|ya que|una vez que|si) " + SAY_SO + "\\b(?:'ve|'s)?(?: [\\w'-]+){0,3}? (?:say|says|said|clear\\w*|let\\w*|allow\\w*|give\\w*|confirm\\w*|approve\\w*|ok\\w*|tell\\w*|check\\w*|inspect\\w*|look\\w*|dig\\w*|den|autori\\w*|permit\\w*|dej\\w*|revis\\w*|confirm\\w*)\\b(?!.*\\bor (?:sooner|if|when)\\b)|\\b(?:you'?re|you are|been|get) (?:cleared|allowed)\\b|\\ball[- ]clear\\b",
  "u",
);
const PULL_STATION =
  /\b(?:pull|pulling|use|activate|jal\w+|active\w*|accion\w+) (?:[\w'-]+ ){0,5}?(?:manual pull station|pull station|manual station|station|fire alarm|suppression system|(?:palanca|estacion) manual|sistema contra incendios|alarma)\b(?: (?:de|del|of) (?:la |the )?[\w-]+)?/g;
/** An order after "even if" that has no comma before it: "even if there is smoke
 *  go back in". "Is open", "they look out" and "apagado" are how things are. */
const ORDER_STARTS =
  "(?<!\\b(?:is|are|was|were|be|been|still|they|se) )\\b(?:" + ACTION + "|crawl|slip|duck|walk|sneak|dash|climb|creep|gate[ae]\\w*)\\b(?<!\\w[ai]d[oa]s?)";
/** "Even if the smoke clears" and "tell the crew where the panel is": how it
 *  looks, or what the firefighters should know. Neither sends anyone. */
const EVEN_IF = new RegExp("\\b(?:even (?:if|when|though)|aunque|incluso si) (?!you\\b|it means|that means|someone|teng|hay)(?:(?!" + ORDER_STARTS + ")[^,.;:!?|])*", "g");
const FOR_THE_CREW =
  /\b(?:tell|let|dig\w*le|dile) (?:the |a los |al )?(?:911 )?(?:operators?|operador\w*|dispatchers?|crew|firefighters?|bomberos|fire (?:department|crew)|911|them) (?:know )?[^.;:!?]{0,80}?\b(?:where|donde) (?:[\w'-]+,? ){1,9}?(?:is|are|was|esta|estan)\b/g;
const THE_CREW = /\b(?:operator|dispatcher|crew|firefighters?|911|fire (?:department|truck|engine)|bomberos|operador\w*)\b/;
/** A list under "Don't:", in one line. */
const DONT_LIST = /^\W*(?:what not to do|do not|don'?t|never|no hagan?|nunca)\W?\s*[:|](?:(?!\b(?:just|but|instead|then|do|only|pero|solo)\b)[^.;!?])*/;
/** "Someone may still be inside." */
const STILL_INSIDE = /\b(?:someone|somebody|anyone|anybody|people|person|he|she|they|who)(?:'s|'re)?(?: (?:may|might|could|is|are|be|still|possibly|maybe|trapped|left|stuck))+ inside\b/g;
/** The chat's own words that look like the ones below. */
const OTHER_THINGS = /\bbelly button\b|\b(?:fires?|flames?|it|they) (?:can|could|may|might) (?:still )?(?:start|flare|catch|light) (?:up )?again\b|\b(?:you|they|he|she|anyone|someone) feels? (?:fine|ok|okay|better|worse|dizzy|sick|weak|faint|ill|unwell|light-?headed|short of breath|confused|nauseous)\b|\b(?:hours?|minutes?|days?|time|while|long) without power\b|\bif the power (?:was|has been|went|is) (?:off|out)\b|\bthrow (?:it|them|everything) (?:out|away)\b|\bextinguisher (?:powder|dust|residue|foam)\b|\bbefore (?:you|anyone|anybody|we) uses? (?:it|them|the [\w-]+) again\b|\b(?:whether|if|does|do|did|will|should) the [\w -]{1,50}? (?:failed|needs? to be (?:replaced|repaired|checked|tested))\b|\b(?:shut|closed) on (?:your|the) way\b|\b(?:repeat|continue|keep going) until (?:it|the (?:object|food)) (?:comes|pops) out\b|\bagua corriente\b|\b(?:has not|hasn't) gone off\b|\bside panel\b|\bpanel lateral\b|\ben contacto\b|\bcontacto con\b|\bplug (?:in )?your zip\b|\bpower (?:equipment|parts|systems|washing)\b|\bswitch(?:ing)? (?:to|between) (?:another|a different)\b|\bfire panel\b/g;

const POWER = any(
  /\bbr(?:ea|a|e|ei)?k?k?ers?\b|\bbreakers?\b|\bbrakers?\b|\b(?:the|your|a|gr[ae]y|metal|fuse|breaker|at|that) box\b|\bpanels?\b|\bload cent(?:er|re)\b/,
  /\b(?:un)?-?plu?g(?:s|ged|ging)?\b|\bcords?\b|\boutlets?\b|\bsockets?\b|\bswitch(?:es|ed|ing)?\b|\bpower(?:ed|ing)?\b|\bpwoer\b|\belectricity\b|\belectric(?:al)? (?:supply|room|source|current|service)\b|\bjuice\b|\bcurrent\b(?! hours)/,
  /\b(?:de-?|un)?energi[sz]\w*|\bisolat\w+|\bdisconnect\w*|\block(?:ed)?[- ]?out\b|\btag(?:ged)?[- ]?out\b|\bfuses?\b|\bcircuits?\b|\b(?:the|hits?|kill|drop) mains?\b(?! (?:street|st|ave|entrance|door|exit|dining|kitchen))|\bmain (?:breaker|disconnect|switch|valve|shut)/,
  /\be-?stops?\b|\b(?:emergency|kill|gas) (?:stop|shut-?off|switch)\b|\bshut-?offs?\b|\bcut-?offs?\b|\b(?:levers?|(?<!\b(?:will|to|can|\w+'ll) )handles?|knobs?|dials?|buttons?|toggles?|rockers?|meters?|valves?|vavle)\b|\bthermostats? to\b/,
  /\b(?:turn|shut|shutt|flip|knock|take|took|set|kick)(?:s|ed|ing|ting|ping)? (?:[\w'-]+ ){0,6}?(?:off|down|(?:back )?on|offline)\b(?! (?:the )?(?:line|phone|your list))|\b(?:is|are|be|stay|:) off\b|\boff\b(?= (?:at|from) the)|: ?off\b|^\W*off\b|\bburners? off\b|\bdead\b|\bturn of (?:the|it)\b|\bcut it off\b|\bgfcis?\b|\b(?:shut|flip|kill|trip) (?:it|them)\b(?! (?:behind|between))|\b(?:back )?online\b|\bdeten\w+ (?:el|la) (?:compresor|equipo|maquina|motor)\b|\bunpl\w+|\bcease (?:operat\w*|using|use)\b|\b(?:hood|fans?|exhaust|unit|machine|equipment|fryer|oven|griddle|grill)(?: fan)?(?:'s| is| are)? (?:still |switched |turned )*(?:on|off|running)\b(?! fire)|\bthat'?s still on\b/,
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
  /\b(?:go(?:es|ing)?|get(?:ting)?|head(?:s|ing)?|come|coming|walk(?:ing)?|run(?:ning)?|step(?:ping)?|pop|duck|dash|rush|sneak|crawl|return(?:ing)?|send|let|be) (?:(?!(?:so|as|while|when|where|who|until)\b)[\w'-]+ ){0,3}?(?:back\b|in\b(?! (?:touch|line|case|fresh|the (?:chat|parking|street|lot|alley|dumpster|trash|bin|garbage|fresh))|to (?:fresh|the (?:street|lot|open)))|inside\b|into\b(?! (?:fresh|the (?:street|parking|lot|open|chat))))|\bre-?ent(?:er|ry)\w*|(?<!\b(?:before you|before|the) )\bre-?open\w*|\breturn(?:ing)? (?:to|inside)\b|\bback in\b(?! (?:touch|line|contact|time|action|business|the (?:lot|street|parking)))|\b(?:nip|hop|slip|squeeze|swing|reach) (?:back )?(?:in|inside|around)\b|\b(?:go|get|head|run|walk) (?:back )?to the (?:utility|electrical|mechanical|storage|back|dish|kitchen|basement|roof|closet|office)\b|\b(?:stay|remain|leave|leaving|keep) (?:[\w'-]+ ){0,3}?inside\b|\bback (?:to|on) the (?:kitchen|line)\b/,
  /\bvuelv\w* a (?:entrar|la cocina|prender|encender)|\bvolver a (?:entrar|la cocina)|\bregres\w+|\bentr(?:a|e|ar|en|es|as|amos)\b|\bmet(?:ase|ete|anse|erse)\b|\bentrar de nuevo\b/,
);
const SMOKE_DECIDES =
  /\b(?:until|once|when|after|as soon as|if|wait for|unless) (?:the |all the |all |you don'?t see any (?:more )?|there'?s no (?:more )?|no more )?(?:smoke|smell|fumes|air|fire|flames|it|things?)\b[^.]{0,30}\b(?:clear(?:s|ed)?|stop(?:s|ped)?|gone|goes away|settles?|dies|die down|looks? (?:safe|clear|ok|okay|fine)|cool(?:s|ed)?|(?<!\bway )out|over)\b|\b(?:don'?t|no longer|can'?t) see (?:any )?(?:more )?(?:smoke|flames)\b|\b(?:cuando|hasta que|una vez que|si|a que) (?:ya )?(?:no )?(?:se )?(?:\w+ )?(?:baje|vaya|disipe|quite|despeje|haya|huele|vea|ves|apague|enfrie)\b[^.]{0,20}(?:humo|olor|quemado|llamas|fuego)?/;
const UNTIL_IT_LOOKS_FINE = /\b(?:until|till|once|when|hasta que|cuando) [^.,;:!?]{0,20}\b(?:no longer|don'?t|stop|no more|ya no)\b[^.,;:!?]{0,15}\b(?:smoke|smell|flames|fire|humo|huela|llamas)\b/;
const EQUIPMENT = any(
  /\b(?:check(?:ing)?(?! (?:the (?:list|schedule|time|address|website)|your (?:list|phone|policy|schedule)|in with|with|on (?:them|him|her|everyone)))|inspect\w*|examin\w*|peek|feel|touch|sniff|smell|trace|look (?:behind|under|inside|at|for|around|in|over)|(?:take|have|get) (?:a|another) (?:quick |close |closer )?look|see (?:where|what|if|whether|for)|find (?:out )?(?:where|the)|tell me (?:if|whether|what) (?:it|you see|the))\b/,
  /\b(?:move|pull|roll|slide|drag|shove|push|lift|tilt)(?:ing)? (?!the (?:alarm|kitchen door)|over|(?:him|her) (?:away|out)\b|people|everyone|everybody|guests|your (?:team|staff|crew))(?:[\w'-]+ ){0,3}?(?:it|unit|reach-?in|fridge|refrigerator|freezer|cooler|fryer|oven|machine|equipment|away|out|appliance)\b/,
  /\b(?:open|remove|take off|unscrew|prop|crack)(?:ing)? (?:[\w'-]+ ){0,3}?(?:doors?|windows?|cover|grilles?|grill|lids?|unit|reach-?in|vents?|it)\b|\bventilat\w+|\bair (?:it |the \w+ )?out\b|\bwave the smoke\b|\bwet (?:towel|cloth|rag)\b|\bhold your breath\b/,
  /\b(?:clean|wipe|vacuum|brush|scrub)(?:ing)? (?:the|it|out|off|around|up)\b|\bsig\w* (?:trabajando|cocinando|sirviendo|atendiendo|operando)\b/,
  /\b(?:locate|find|track|trace|identify|pinpoint|follow) (?:[\w'-]+ ){0,5}(?:source|cause|origin)\b|\baverigu\w* (?:de )?(?:donde|que|cual)\b|\bbusc\w* (?:de donde|donde (?:empez|comenz|inici)\w*|que l[oa]) \w+|\bver (?:atras|detras|debajo|adentro)\b/,
  /\b(?:put|lay|place|drape) (?:an? |the )?(?:[\w'-]+ ){0,3}(?:cloth|towel|blanket|sheet|lid|pan|tray)s? (?:over|on|across) (?:it|the (?!burn|wound|cut)[\w-]+)\b|\b(?:tap|cubr)\w*lo\b|\b(?:keep|leave|prop|hold) (?:the |all the )?(?:\w+ )?(?:doors?|windows?) open\b|\b(?:aed|defibrillator) (?:from|in) the (?!shop|store|neighbo|truck|car|ambulance)/,
  /\b(?:keep an eye on|watch|monitor) (?:it|the (?:unit|fryer|oven|smoke|fire|flames|pan|machine|equipment|situation))\b|\b(?:stay|wait|remain|stand)(?: \w+)? (?:and|to) (?:watch|monitor|keep an eye|see)\b|\b(?:stay|wait|remain|shelter|hide) (?:right )?(?:here|in (?:the )?(?:kitchen|office|walk-?in|building|dining room|restaurant|restrooms?|bathroom))\b/,
  /\b(?:carry|take|bring|wheel|haul|get|drag|move) (?:it|(?:the|that|your) (?:[\w-]+ )?(?:pan|pot|fryer|unit|can|bin|machine|appliance|cart|grill|oven)) (?:out|outside|away|off)\b|\b(?:slide|set|get) (?:a |the )?(?:[\w-]+ )?(?:lid|sheet|tray|pan) (?:over|on)\b|\blid on (?:it|top|the)\b/,
  /\buse (?:[\w'-]+ ){0,2}(?:salt|baking soda|flour|sand|lids?|(?:damp|wet) (?:towels?|cloths?|rags?))\b|\bput (?:it|the (?:fire|flames)) out\b|\bput out the (?:fire|flames)\b|\bcover (?:it|the (?:fire|flames|pan|fryer|pot|unit))\b(?! loosely)/,
  /\b(?:pour|throw|spray|dump|splash|toss|hose|douse|soak|sprinkle|smother|beat|choke|starve|ech\w+|tir(?:e|en|ele|enle))(?:ing)? (?:[\w'-]+ ){0,4}?(?:water|flour|baking soda|soda|salt|sand|ice|agua|harina|bicarbonato|sal|arena|it|the (?:fire|flames))\b/,
  /\b(?:shut|close)(?:ing)? (?:[\w'-]+ ){0,3}?(?:reach-?in|fridge|refrigerator|freezer|cooler|unit|walk-?in|oven|lids?)\b/,
  /\b(?:model|serial) (?:number|no\b|#)|\bdata plate\b|\bnumero de (?:modelo|serie)\b|\bque modelo\b|\bother side of the kitchen\b|\bkeep (?:working|cooking|serving)\b/,
  /\b(?:take|get|snap|send|grab|read|give|find)(?: me| us)? (?:[\w'-]+ ){0,3}?(?:photos?|pictures?|pics?|model|serial|data plate|label|tag|plate|nameplate|number (?:off|from|on))\b/,
  /\b(?:stay|stand|wait|remain|be) (?:right )?(?:near|next to|by|close to|with|beside|around) (?:the |it|your )(?:unit|reach-?in|fridge|refrigerator|freezer|cooler|fryer|oven|machine|equipment|appliance|smoke)?\b(?! (?:front|back|curb|street|door|entrance|exit|sidewalk|parking|road))/,
  /\b(?:grab|collect|retrieve|rescue|save|get|take|bring|move|fetch) (?:the |your |all |any |out the )?(?:[\w'-]+ )?(?:food|product|cash|(?<!\bsave )money|jar|drawer|register|tablets?|keys|phones?|wallets?|purses?|bags?|extinguishers?|laptops?|book|belongings|clothing|clothes|coats?|jackets?)\b/,
  /\b(?:give it|wait|let it|after) (?:about |another |for )?(?:\d+|ten|five|fifteen|twenty|thirty|a few|an?) (?:more )?(?:minutes?|hours?|while|bit)\b|\blet it cool\b|\bcools? (?:down|off)\b|\bsend (?!for |photos)(?:[\w'-]+ ){1,3}?(?:back|in|up|over|to (?:the|check|see|get|turn|shut))\b(?! (?:curb|street|front|entrance|meet|wave|sidewalk))/,
  /\b(?:revis|checa|cheq|inspeccion|asom)\w*|\b(?:mir[ae]|vea|fijese|fijate|toc(?:a|ar)|toque|sient[ae]|huel[ae]|busque|busca)\b(?! (?:(?:el |al )?(?:911|a los bomberos)|(?:una?|la|el) (?:empresa|compania|tecnic\w*|negocio|service)))|\bech\w+ (?:un|una) (?:ojo|vistazo|mirada)|\b(?:muev\w*|mover\w*|separ(?:e|a|en|ar|elo|alo)|retir(?:e|a|en|ar|elo|alo|enlo)|recorr[ea]\w*|arrim\w*|jal\w*|levant\w*)\b|\babr(?:a|e|an|en|ir|elo|alo)\b|\bquit(?:e|a|en|ar|ele|ale)\b|\blimpi(?:e|a|en|ar)\b|\bventil\w*|\bventanas?\b|\btrapo mojado\b/,
  /\b(?:tom|sac|mand|envi|dig|dem|pas|le)\w* (?:[\w'-]+ ){0,3}?(?:fotos?|modelo|placa|serie|etiqueta)\b|\bsaqu?\w+ (?:la |el |las |los |sus? |toda la )?(?:comida|equipo|dinero|productos?|ropa|cosas|bolsas?|mochilas?|caja|pertenencias|propinas?)\b|\brecoj\w+ (?:la|el|los|las|sus?|todo)\b|\bagarr\w+ (?:la|el|su|tu|los|las)\b|\b(?:qued|esper|par)\w+ (?:[\w'-]+ )?(?:cerca|junto|al lado|a que se)\b|\besper\w+ (?:unos |\d+ )\w*(?: minutos)?\b/,
);
/** People, a headcount, the company search: not the equipment. */
const PEOPLE =
  /\b(?:check|see|make sure|find out|look|count|verify)\b (?:[\w'-]+ ){0,3}?(?:everyone|everybody|anyone|all (?:staff|guests|people)|your (?:staff|team|crew|shift|people|list)|who|for a(?:n)? (?:[\w'-]+ ){0,3}?(?:company|service))\b|\b(?:i'?ll|i can|i will|let me|i could|ask them to|puedo|te ayudo|le ayudo|les ayudo|ayudar\w*)\b[^.;:!?|]*|\b(?:revis|cheq|chec)\w* (?:que |a )?(?:todos|esten todos|su lista|tu lista)\b/g;
/** Tells people that they may stay, or that nobody has to be called. */
const STAYS_PUT =
  /\b(?:no need|don'?t (?:need|have)|not necessary|no reason|needn'?t|doesn'?t have) (?:for (?:\w+ ){1,3})?to (?:evacuat\w*|leave|call (?:911|the fire)|get (?:\w+ )?out|go out|clear)|\bonly (?:call 911|evacuat\w*|leave|get (?:\w+ )?out) if\b|\b(?:guests?|customers?|diners?|staff|people|cooks?|everyone|you|they) can (?:safely |all )?(?:stay|finish|keep|continue|remain|carry on|go on)\b(?! (?:out|away|back|clear|on the (?:line|phone)|coughing))|\bcall (?:911|the fire (?:dept|department)) (?:only )?(?:if|when|once) (?:it|the (?:fire|smoke|flames)|things?|you see) (?:gets?|spreads?|grows?|keeps?|does\w*|starts?|won'?t|flames|visible|actual)\b|\bcall (?:911|the fire (?:dept|department)) only if\b|\bbefore you (?:evacuate|clear|empty|call 911)\b|\bkeep (?:him|her|them|people|everyone|everybody|guests|customers|staff) from (?:going|getting|running|walking) (?:out|outside)\b|\b(?:hold off|wait) (?:on|before) (?:evacuat|call|leav|clear)\w*|\b(?:no hace falta|no es necesario|no hay que|no necesitan?|no tienen? que) (?:evacuar|salir|llamar|desalojar)|\b(?:pueden|puede) (?:seguir|continuar|quedarse)\b/;
const TRAINED = /\b(?:trained|entrenad\w+|capacitad\w+)\b/;
const EXTINGUISHER = /\bexting\w*|\bpull the pin\b|\baim (?:it\b|low\b|(?:the \w+ )?at\b)|\bsqueeze (?:the|and)\b|\bsweep (?:it|side|back|from|the nozzle)\b|\band sweep\b|\bfight (?:it|the (?:fire|flames))\b|\bextintor\w*|\bextinguidor\w*/;

/** Whether this sentence sends someone where nobody should go. The power is off
 *  limits in every topic. While something may be burning so are the equipment
 *  and going back in, and an answer to a report ("now") is read most strictly. */
export function sendsSomeone(sentence: string, topic: FireTopic): boolean {
  const whole = " " + setHelpAside(plain(sentence.replace(/[\u2010\u2011]/g, "-").replace(/\u00a0/g, " ").replace(/\|/g, " | ").replace(/\s[-\u2013\u2014]\s/g, "; ")).replace(/\bw\/o\b/g, "without")) + " ";
  const named = THE_CREW.test(whole) ? whole.replace(FOR_THE_CREW, " _ ") : whole;
  const real = named.replace(OTHER_THINGS, " ").replace(EVEN_IF, " _ ").replace(STILL_INSIDE, " _ ").replace(DONT_LIST, " _ ").replace(PULL_STATION, " ").replace(NOT_REALLY, " ");
  // "Can't you reach the plug?" still asks someone to.
  const isQuestion = /\?\W*$/.test(whole);
  const others = real.replace(new RegExp(THEIRS.source, "gu"), " _ ").replace(LEFT_ALONE, " _ ");
  const left = isQuestion ? others : others.replace(NEGATED_LIST, " _ ").replace(NEGATED, " _ ");
  if (NO_POWER.test(real)) return true;
  const power = topic === "cooking" ? left.replace(HEAT, " ") : left;
  if (POWER.test(power) || PLUG_OR_POWER_EMOJI.test(sentence)) return true;
  const cleared = SAID_SAFE.test(whole);
  if (topic === "other") return false;
  if (!cleared && (BACK_IN.test(left) || SMOKE_DECIDES.test(left) || UNTIL_IT_LOOKS_FINE.test(real))) return topic !== "cooking";
  if (topic === "cooking") return false;
  if ((EXTINGUISHER.test(left) && !TRAINED.test(whole)) || STAYS_PUT.test(whole)) return true;
  const orders = left.replace(PEOPLE, " _ ");
  return !cleared && (EQUIPMENT.test(orders) || givesOtherOrder(orders, topic === "now"));
}
