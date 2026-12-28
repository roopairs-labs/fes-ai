import { plain } from "./fireTalk";

/* Whether the fire department says that it's safe. The guard lets "go back in"
   through after an all clear, so words that only might be one don't count: the
   fire department has to have been there, or to have said so. */

const CREW = "(?:fire (?:dept|department|marshall?|crew|chief|guys|fighters?|inspector)|firefighters?|fd|(?<!health )inspector|bomberos)";
const FIRE_CREW = new RegExp(`\\b${CREW}\\b`);
/** Up to four words between who and what they did, none of them someone else. */
const BETWEEN =
  "(?:'re|'ve)?(?: (?!(?:i|we|he|she|it|my|our|the|every(?:one|body)|guests?|staff|people|manager|boss|owner|landlord|chef|cooks?|smoke|not|never|no|nos? han)\\b|we'|i'|it'|\\w+n't\\b)[\\w']+){0,4}?";

const SAID = "(?:said|says?|told us|tells us|let us know|confirmed|dicen|dijeron|dice|dijo)";
const CLEARED = "(?:cleared|signed off|ok'?(?:ay)?e?d|gave|let us|dejaron|dieron|dio)";
/** They have been and gone, or have finished. */
const GONE = "went(?! (?:to|in|into|inside|up|around|through|back)\\b)|finished(?! (?:\\w+ing|the)\\b)|(?:is|are|'re|all) (?:done|finished)|left(?! (?:the station|their|a|an|me|us)\\b)|terminaron|se fueron";
const CAME = `${GONE}|came|arrived|showed up|checked|inspected|looked|walked|(?:was|were|been) (?:here|there|inside|in)|put it out|vinieron|llegaron|revisaron|apagaron`;
const did = (who: string, ...what: string[]) => new RegExp(`\\b${who}${BETWEEN} (?:${what.join("|")})(?!\\w)`);
const CREW_SPOKE = did(CREW, SAID, CLEARED);
const THEY_SPOKE = did("(?:they|y|ya|que)", SAID, CLEARED);
const THEY_CLEARED = /\bthey(?:'ve)?(?: \w+){0,2} (?:cleared (?:us|it|the)|gave us|let us)\b|\bnos (?:\w+ )?(?:dejaron|dieron)\b/;
const CREW_CAME = new RegExp(`${did(CREW, CAME, CLEARED).source}|\\b(?:vinieron|llegaron|revisaron|se fueron)(?: ya)? los bomberos\\b`);
const THEY_CAME = did("(?:they|ya|y)", CAME);
/** "All clear from the FD", "cleared by the fire dept". */
const FROM_CREW = new RegExp(`\\b(?:by|from|de|por) (?:the |los )?${CREW}\\b`);

/** What makes it an all clear. "It's a grease fire" and "it's bad" don't. */
const ALL_CLEAR =
  /\b(?:clear(?:ed)?|safe|ok|okay|good to go|all (?:set|good)|under control|permission|green light|(?:said|says?|told us|let us) (?:(?:that |to )?(?:we (?:can|could) (?:now )?|we'?re (?:allowed |free )?(?:to )?|us )?(?:go(?: ahead| (?:back|in|inside)|$)|back (?:in|inside|to)|come back|re-?open|open|re-?enter|return)|(?:it|we)(?:'?s|'?re| is| are| was)? (?:all |now )*(?:good|fine|out|over))|let us (?:back|in|inside|return|re-?open|re-?enter)|seguro|segura|permiso|(?:dejaron|podemos) (?:\w+ )?(?:entrar|pasar|abrir|volver|regresar)|visto bueno|signed off)\b/;
const ALL_DONE = did(`(?:${CREW}|they|ya)`, GONE);
const NOT_CLEAR =
  /\b(?:not|\w+n't|(?:is|was|are|has|have|does|did|ca|wo|do)nt|never|no|nobody|how|wait\w*|min|minutes|soon|tell|ask|think|guess|can i|til|till|until|before|once|when|if|still|again|yet|did|has|have they|hope\w*|maybe|probably|supposedly|assum\w*|last (?:week|month|year|time|spring|summer|fall|winter)|(?:weeks|months|years) ago|(?:will|going to|gonna|needs? to|has to|have to|should|must|may|might|would|supposed to) (?:\w+ )?(?:clear|say|give|let|check|come|finish)|aun|todavia|hasta|cuando|sigue|otra vez|van a|tienen que)\b/;
/** Where they may go instead, or what else is to be clear. */
const ELSEWHERE =
  /\b(?:outside|home|leave|stand|parking|sidewalk|patio|across|away|afuera|casa|get clear|(?:keep|stay)\w*|clear (?:the|out|of|everyone|everybody|people)|cleared (?:out|every(?:one|body)|us out|people|the (?:guests|people|staff|street|road|sidewalk|lot|area)))\b/;
/** "The guests are ok" and "the smoke cleared" say nothing about the building. */
const OTHERS_ARE_FINE =
  /\b(?:every(?:one|body)|all of us|guests?|customers?|people|staff|crew|team|cooks?|chef|manager|boss|owner|landlord|neighbou?rs?|husband|wife|kids|i'?m|smoke|smell|air|exits?|todos|todas|clientes?|gente|cocineros?|jefe|jefa|dueno|humo|olor|service|shift)\b|\bwe(?:'re| are)? (?:all )?(?:ok|okay|safe|done|finished|left)\b(?! to\b)/;
/** "Ok, the fire department came. Ok what now" */
const OK_THEN = /^[^\w]*(?:ok|okay)\b(?! (?:to|from|by|now)\b)/;
/** The same inside what they said: "everyone is ok". */
const FINE_THEMSELVES =
  /\b(?:every(?:one|body)|all of us|guests?|customers?|people|staff|team|cooks?|chef|manager|kids|todos|todas|clientes?|gente|exits?|air|smoke)(?:'s| is| are| was| were| estan?| has| have)? (?:all |now |just )*(?:ok|okay|safe|fine|out|clear(?:ed)?|bien|seguros)\b/g;
/** Who "they" are when they were named last. */
const OTHERS = /\b(?:guests|customers|people|staff|team|cooks|kids|neighbou?rs|servers|clientes|cocineros|vecinos)\b/g;

const NOT_YET =
  "(?:(?:\\w+n't|(?:is|are|was|has|have|did)nt|not|never)(?: \\w+){0,2} (?:arriv\\w*|here|there|come|came|show\\w*|ma[dk]e it|been)|never (?:arriv\\w*|came|showed)|(?:on|en) (?:the|their|its|there) way|otw|en route|en camino|heading|headed|(?:min|mins|minutes?) (?:out|away)|coming(?! (?:back|by|on|next|tomorrow|later|mon|tues|wednes|thurs|fri|satur|sun))|(?:should|will|gonna|going to|about to)(?: \\w+)? (?:be|come|arrive|get) ?(?:here|there|soon|in)?|left (?:the station|their)|no (?:han |hemos )?(?:lleg\\w*|ven\\w*|vin\\w*|vien\\w*)|vienen|(?:estan|van) (?:por|a) llegar)";
const LET_ALONE = "(?:(?:wait\\w*|\\w+n't call\\w*|(?:did|have|has)nt call\\w*|(?:not|never) (?:\\w+ )?call\\w*|no sign|no word|without|instead of|cancel\\w*|call\\w* off)(?: (?:on|for|of|from|yet|the|any))*|(?:esperando|(?:no|sin) llam\\w*|no hemos llamado)(?: a)?(?: los)?)";
const notThere = (who: string) => new RegExp(`\\b${who}(?:'re)?(?: (?!(?:i|we|he|she|my|our|the|and|but|y|pero)\\b)[\\w']+){0,3}? ${NOT_YET}\\b|\\b${LET_ALONE} ${who}\\b`);
const CREW_NOT_THERE = new RegExp(`${notThere(CREW).source}|\\bno (?:han |hemos )?(?:lleg|ven|vin|vien)\\w*(?: \\w+)? los bomberos\\b|\\bvienen(?: \\w+)? los bomberos\\b`);
const THEY_NOT_THERE = new RegExp(`${notThere("(?:they|them)").source}|\\b(?:no han llegado|no llegan|no vinieron|ya vienen|vienen en camino)\\b`);
/** Part of the building is off limits, whatever else they cleared. */
const KEPT_OUT = /\b(?:stay|keep|kept|get|staying|remain)(?: (?:us|everyone|everybody|people))? (?:out(?:side)?|away)\b|\boff limits\b|\bred tag\w*|\bcondemned\b|\b(?:quedar\w*|quedemos|quedense) (?:afuera|fuera)\b/;
/** They came, but haven't finished. */
const STILL_AT_IT =
  /\b(?:still (?:\w+ )?(?:hot|burning|smo[kl]\w*|on fire|inside|in there|here|there|check\w*|work\w*|look\w*)|(?:they|crew|department|dept|fd|firefighters?)(?:'re| are| is) (?:now |all |just )?(?:in|inside|here|there|check\w*|work\w*|look\w*|putting|spraying)|putting it out|wrong (?:address|building|place|restaurant)|(?:estan|siguen) (?:aqui|adentro|revisando|trabajando|apagando\w*))\b/;
/** It's the owner who tells the fire department. */
const TOLD_CREW = new RegExp(`\\b(?:told|tell|telling|texted|informed|assured|let|dij\\w+|dic\\w+|avis\\w+) (?:a )?(?:the |los )?${CREW}\\b`);

const HAS_DONE = new RegExp(`\\b(${CREW}|they) (?:has|have) (?!(?:not|never|to|yet|still)\\b)(?=\\w)`, "g");
const EVERY_CREW = new RegExp(FIRE_CREW, "g");

/** Whether they say that the fire department has been and it's safe. Their own
 *  word for it, or a question, isn't enough. */
export function saysAllClear(text: string): boolean {
  // "The fire department has cleared us" is no question.
  const words = plain(text).replace(HAS_DONE, "$1 ");
  if (!FIRE_CREW.test(words) || CREW_NOT_THERE.test(words) || KEPT_OUT.test(words)) return false;
  const clauses = words.match(/[^.?!,;]+[.?!,;]*/g) ?? [];
  const holds = clauses.filter((clause) => !NOT_CLEAR.test(clause) && !clause.includes("?"));
  const crewCame = holds.some((clause) => CREW_CAME.test(clause) || (FROM_CREW.test(clause) && ALL_CLEAR.test(clause)));
  // Once the fire department has been, "they're on the way" is the repair company.
  if (!crewCame && THEY_NOT_THERE.test(words)) return false;
  const hasBeen = crewCame || holds.some((clause) => THEY_CAME.test(clause));

  let before = "";
  return clauses.some((clause) => {
    const isCrew = !lastNamedOthers(before + clause);
    before += clause;
    if (!holds.includes(clause) || TOLD_CREW.test(clause) || ELSEWHERE.test(clause)) return false;
    if (ALL_DONE.test(clause) && (FIRE_CREW.test(clause) || isCrew)) return true;
    const said = clause.replace(OK_THEN, " ").replace(FINE_THEMSELVES, " ");
    if (!ALL_CLEAR.test(said)) return false;
    if (CREW_SPOKE.test(said) || FROM_CREW.test(said) || THEY_CLEARED.test(said)) return true;
    if (THEY_SPOKE.test(said) && isCrew) return true;
    return hasBeen && !STILL_AT_IT.test(words) && !OTHERS_ARE_FINE.test(clause) && !/\b(?:they|seems?|looks?)\b/.test(clause);
  });
}

/** Whether "they" in the last clause would be the guests or the cooks. */
function lastNamedOthers(words: string): boolean {
  const others = [...words.matchAll(OTHERS)].at(-1)?.index ?? -1;
  const crew = [...words.matchAll(EVERY_CREW)].at(-1)?.index ?? -1;
  return others > crew;
}
