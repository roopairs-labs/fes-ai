import { AID } from "./fireHelp";

/* The orders a reply may give while something may be burning, for fireOrders.ts.
   In the answer to a report any other order is cut, whatever its verb: there
   are too many ways to say "go and look at it" to list them. In later answers
   one is cut only when it names the equipment, "it" or a place inside. */

const PEOPLE = "(?:everyone|everybody|all|people|guests?|customers|staff|others|anyone|them|yourself|your (?:staff|team|people|crew|guests|customers|self|family|coworkers?))";
const AWAY = "(?:out|outside|away|far|clear|low|back|well|across|upwind|calmly|safe|safely|straight|directly|together|off the)";
const PLACE = "(?:the )?(?:nearest|closest|street|parking|exit|sidewalk|curb|meeting|front|hospital|er|lot|assembly|fresh|safety|safe|a safe|your (?:meeting|car))";

/** An order that is right, from its verb on. */
const RIGHT = new RegExp(
  "^(?:" +
    [
      "(?:call|dial|phone|contact|notify|alert|warn|tell|meet|evacuate|exit|gather|assemble|count|leave|remember|reply|report|follow(?! the (?:burn|smoke|smell|scorch|trail|cord|cable|wir))|listen|breathe|rinse|cool|drop|roll|skip|ignore|forget|avoid|trust|answer|file|write|note(?! (?:where|which))|say|explain|describe|mention|throw (?:out|away)|toss|discard|share|type|please|plug your zip|save your receipts|step away|do(?:n'?t| not| a head ?count| this| these)?|be|expect|know|need|want|hear|notice|lose|thank)\\b",
      "get (?:" + PEOPLE + "|" + AWAY + "|to " + PLACE + "|into fresh|medical|help|checked|some fresh)\\b",
      "(?:stay|stand|remain|keep|wait|sit) (?:" + PEOPLE + "|" + AWAY + "|calm|there|put|on the (?:line|phone|sidewalk|street|curb)|with (?:them|your|the (?:operator|group))|at (?:a safe|the (?:street|front|curb|meeting))|for (?:the )?(?:fire|firefighters|help|them|911|ems|paramedics|crew)|until|a safe|your distance|walking|going|moving|it (?:off|out of service|closed)|the (?:equipment|unit|fryer|area|doorway|driveway|entrance|kitchen|doors?) (?:off|clear|closed|shut)|in touch)\\b",
      "(?:go|walk|head|step|move|run|cross) (?:" + PEOPLE + "|" + AWAY + "|to " + PLACE + "|the street|for the (?:nearest |closest )?exit)\\b",
      "(?:close|shut|pull) (?:the |any |all |every )?(?:[\\w-]+ )?doors? (?:behind|between|shut|as you|on your way)\\b",
      "use (?:the |an? |any )?(?:(?:food |probe )?thermometer|nearest|closest|stairs|exit|cool|clean|front door|back door|another exit|different exit)\\b",
      "send (?:me |us )?(?:your |the )?(?:zip|city|address|location)\\b",
      "send (?:someone|somebody|one person|a person) (?:to (?:the (?:curb|street|front|entrance)|meet|wave|flag)|out(?:side)?)\\b",
      "(?:let|give|ask|show|help) (?:me|us|the (?:fire|firefighters|operator|crew|dispatcher|paramedics|health|911)|911|firefighters|_|" + PEOPLE + " (?:know|out|outside|stay|calm)|your (?:insurance|landlord|manager) (?:know|about|to call))\\b",
      "(?:take|bring|carry|help|move|get|drag|walk|lead) (?:him|her) (?:(?:out(?:side)?|away|clear|to " + PLACE + ")\\b|_)|sit down\\b(?! (?:in|at|by|near|next|inside)\\b)",
      "have (?:(?:a |an |your )?(?:qualified|licensed|insurance|_)|(?:him|her|them|everyone|anyone) (?:checked|seen|looked at))\\b",
      "(?:make sure|be sure|check|see|confirm|find out|look|verify) (?:that |if )?(?:" + PEOPLE + "|nobody|no one|you|with|who|to (?:stay|call|tell|keep))\\b",
      "take (?:" + PEOPLE + "|care|a (?:head ?count|deep breath|moment|breath|count)|attendance|roll)\\b",
      "(?:run|hold|put|rinse|cool) (?:the burn|cool|it under|the burned)\\b",
      "(?:offer|ask (?:if|whether|about|how|who|what|when)|hand (?:it|them|the [\\w-]+) to|keep the (?:driveway|street|entrance|hydrant|curb|way))\\b",
      "stop(?:$| (?:drop|what|cooking|and)\\b)",
      "save (?:your|the) receipts\\b",
      // Spanish.
      "(?:llam\\w*|marc\\w* (?:al )?911|sal(?:ga|gan|te|ganse|gase|ir|irse)?|evacu\\w*|alej\\w*|manten\\w*|dig\\w*|di(?:le|me|les)?|deci\\w*|avis\\w*|cuent\\w*|pregunt\\w*|reun\\w*|junt\\w*|cru[cz]\\w*|agach\\w*|recib\\w*|recuerd\\w*|anot\\w*|escrib\\w*|no|nunca|por favor|sepa\\w*|sea\\w*|este[ns]?|estar|ser|haber|tardar)\\b",
      "sa(?:ca|qu)\\w* a\\b|(?:qued|permane)\\w* (?:afuera|fuera|lejos|en (?:la )?(?:linea|banqueta|acera|calle)|juntos|ahi|con|a salvo)\\b|esper\\w* (?:afuera|fuera|lejos|ahi|a (?:los|que (?:los|lleg))|en la (?:calle|banqueta|acera))\\b",
      "(?:camin|vay|ve|vete|dirij|sig)\\w* (?:afuera|fuera|al punto|a la (?:calle|salida)|hacia (?:la|el|afuera)|agachad\\w*|caminando|en la linea|las (?:indicaciones|instrucciones))\\b|us\\w* (?:la (?:salida|puerta)|las escaleras)\\b|(?:cierr|cerr)\\w* (?:la |las |bien la )?puertas?\\b",
      "enfri\\w* (?:la|con)\\b|(?:tir|bot)\\w* (?:toda )?la comida\\b|dej\\w* (?:la|el|los|las|su|sus|tu|tus|todo)\\b|m[ae]nd\\w* (?:tu|su|el) (?:codigo|ciudad)\\b|guard\\w* (?:la calma|los recibos)\\b|asegur\\w* (?:de )?que (?:todos|nadie|no|_)(?!\\w)|(?:revis|chec|cheq)\\w* que (?:todos|nadie)\\b|(?:pid|busq|busc)\\w* (?:ayuda|atencion|aire|un numero|una copia|(?:el|un) reporte|la respuesta)\\b|hag\\w* un conteo\\b|tom\\w* (?:lista|aire)\\b|llev\\w* (?:a (?:todos|la gente|un lugar seguro)|con (?:los (?:paramedicos|bomberos)|(?:el|un) medico|la ambulancia))\\b",
    ].join("|") +
    ")",
  "u",
);

const list = (words: string) => new Set(words.split(" "));
/** Words a sentence can start with that aren't orders. */
const NOT_A_VERB = list(
  "i you he she it we they this that these those the a an my your his her its our their who what which when where why how if once until till while because since after before as with without from for to of in on at by near and or but so then now also just first next no not nobody none everyone everybody anyone someone somebody people staff guests smoke fire water food grease oil heat steam power there here is are was were been does did can could should would will may might must has had even only all any some each every both either neither most many much more less than such very too still again already always never often usually sometimes maybe probably sorry glad good great ok okay yes right sure thanks hi hello welcome safety step out outside inside back off away down up over under behind anything something nothing everything whoever whatever wherever unless though although despite during between across along around about above below against like same other another one two three four five ten last least part into refrigeration compressor equipment unit technician electrician firefighter closest nearest " +
    "una uno la el los las lo le les un esta este esto esa ese eso ella ellos cada para hasta que de donde entre sobre desde ahora afuera adentro nada nunca siempre antes durante gente grasa cocina puerta persona aunque porque aire mientras fuera cerca encima debajo gracias si cuando como con sin por en al a y o e es son han ha haya hay puede pueden debe deben tiene tienen parece suele suena falta alguien nadie todos toda todo su tu sus tus mi me se te nos ya mas muy sea era llama flama tambien luego despues primero quien quienes cual",
);
/** What usually comes right after an English order: "detach it", "slip back". */
const AFTER_ORDER = list(
  "it them him her the this that these those your my any all a an out off up down back in into inside on onto over to away from with for by near around behind under through at where what which who how whether if until only _ yourself everything anything power gas smoke equipment slowly quickly carefully closely open closed",
);
const FILLER = /^(?:(?:then|and|also|now|first|next|finally|please|just|so|instead|meanwhile|ok|okay|again|or|if possible|after that|y|e|o|luego|despues|entonces|primero|tambien|solo|por favor|[a-z]+ly|[a-z]+mente)\b[ ,]*)+/;
const SPANISH_ORDER = /^[a-z]{2,}(?:e|a|en|an|el[oa]s?|al[oa]s?|enl[oa]s?|anl[oa]s?|ase|ese|ense|anse|ate|ete|ele|ale|ame|eme|enme|anme)$/;
const AFTER_SPANISH_ORDER = list("el la los las un una al a de del su tu sus tus hacia hasta por con que donde en adentro atras ahi alli lo todo toda esto eso rapido si cuando como _ bien otra otro cerca");
/** Someone who is told to do it, or told that they may. */
const ASKED = [
  /\b(?:you|someone|somebody|anyone|one (?:person|of you)|your [\w-]+|a (?:staff|team|manager|coworker|cook|worker)[\w-]*(?: member)?|manager|chef)(?: (?:can|could|should|may|might|must|need to|needs to|have to|has to|will need to|want to|wants to|are going to|ought to)|'ll (?:need|want|have) to|'d better)(?: (?:also|then|just|still|even|now|safely|first|[a-z]+ly))* ([^.;:!?,|]+)/g,
  /\b(?:ask|need|want|try|tries|safe|fine|ok|okay|best|better|idea|important|time|someone|somebody|person|free|sure|able|wise|smart|enough|manager|cook|chef|member|staff|have)\b(?: [\w'-]+){0,3}? to ([^.;:!?,|]+)/g,
  /\bhave (?:someone|somebody|one person|your [\w-]+|the [\w-]+|a (?!qualified|licensed)[\w-]+(?: member)?) ([^.;:!?,|]+)/g,
  /\b(?:puede[ns]?|podria[ns]?|debe[ns]?|deberia[ns]?|tiene[ns]? que|hay que|necesita[ns]?|traten? de|trata de|intenten?|intenta|favor de|es (?:mejor|bueno|seguro|importante)|pidan?le a [\w-]+ que|que alguien|que [\w-]+ que) ([^.;:!?,|]+)/g,
];
const STATEMENT = /^(?:be|reach (?:it|them)|do (?:so|it|this)|breathe|see|smell|feel|take|spread|happen|come|start|mean|cause|still|not|no|have been|reignite|flare|get (?:worse|bigger|hot|hurt)|make it|seem|look like|tener|ver|oler|sentir|durar|ser|estar)\b/;

/** First aid is for outside, away from the equipment. */
const NEAR_IT =
  /\b(?:units?|machines?|equipment|appliances?|reach-?in|walk-?in|fridge|refrigerator|freezer|cooler|oven|fryer|kitchen|inside|indoors|right where|equipo|maquina|refri(?:gerador\w*)?|nevera|horno|freidora|cocina|adentro|dentro)\b/;
/** First aid or help with a company, as fireHelp.ts marked it. */
const isHelp = (words: string) => words.split(" ")[0] === AID && !NEAR_IT.test(words);

/** The equipment, "it", or a place inside. */
const NAMES_IT =
  /\b(?:units?|machines?|equipment|appliances?|reach-?in|walk-?in|fridge|refrigerator|freezer|cooler|oven|fryer|grill|griddle|stove|range|compressor|hood|filters?|ducts?|walls?|ceiling|roof|closet|office|basement|kitchen|inside|indoors|smoke|fire|flames|it|(?:that|this) (?:thing|one (?:off|out|away|down))|sinks?|dish (?:pit|room|area)|lockers?|behind the (?:bar|counter|line)|right where|the (?:back|side|top|bottom|front|cover)|(?:sa[cq]|muev|arrastr|empuj|carg|llev)\w*l[oa]s?|equipo|maquina|refri(?:gerador\w*)?|nevera|horno|freidora|estufa|campana|pared|techo|cocina|adentro|dentro|humo|fuego|llamas)\b/;

/** Whether the text gives an order that isn't on the list above. `_` stands
 *  for words that were read and set aside. When not `strict`, only an order
 *  about the equipment or a place inside counts. */
export function givesOtherOrder(text: string, strict: boolean): boolean {
  const counts = (words: string) => strict || NAMES_IT.test(words.replace(/\bfire (?:trucks?|engine|department|crew|fighters?|marshal|alarm)\b/g, ""));
  const clauses = text.replace(/ {2,}/g, " ").replace(/_(?: _)+/g, "_").split(/[.;:!?,|\u2026()]+|\b(?:and|then|y|luego|after that|but|pero)\b/);
  const isOrder = clauses.some((clause) => {
    const words = clause.trim().replace(FILLER, "");
    const [verb = "", next = ""] = words.split(" ");
    if (!verb || !counts(words) || /^\d/.test(verb) || NOT_A_VERB.has(verb) || RIGHT.test(words) || isHelp(words)) return false;
    if (verb === AID) return true;
    if (SPANISH_ORDER.test(verb) && (AFTER_SPANISH_ORDER.has(next) || /(?:l[oa]s?|le|me)$/.test(verb) && verb.length > 5)) return true;
    if (/(?:[^s]s|[^e]ed|ing)$/.test(verb) && !/^(?:bring|sling|swing|feed|speed)$/.test(verb)) return false;
    return AFTER_ORDER.has(next);
  });
  return isOrder || ASKED.some((asked) => [...text.matchAll(asked)].some(([, order = ""]) => {
    const words = order.trim().replace(FILLER, "");
    return words !== "" && counts(words) && !words.startsWith("_") && !NOT_A_VERB.has(words.split(" ")[0] ?? "") && !RIGHT.test(words) && !STATEMENT.test(words) && !isHelp(words);
  }));
}
