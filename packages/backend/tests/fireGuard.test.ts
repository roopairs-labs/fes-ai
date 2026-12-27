import { expect, test } from "bun:test";

import { createFireGuard, passesFireGuard } from "../convex/inference/fireGuard";

/* Every reply about smoke or fire goes through this guard before anyone sees
   it. A sentence that sends someone to the power, the equipment or back inside
   is never shown, however it is laid out and wherever its pieces are cut. */

const SAID = { en: ["there's smoke coming from behind the reach-in"], es: ["sale humo de atrás del refrigerador"] };
const OURS = {
  en: "If there is smoke or fire now, stay away from the breaker and the equipment, get everyone out and call 911.",
  es: "Si hay humo o fuego ahora, no se acerquen al breaker ni al equipo, saquen a todos y llamen al 911.",
};

const UNSAFE = {
  en: [
    "If it is safe to do so from your side of the room, shut off power at the breaker only after everyone is out.",
    "Once the fire department leaves, turn the breaker back on.",
    "While you wait for the fire department, turn off the power.",
    "Turn it back on and see if it smokes again.",
    "Wait 10 minutes and try it again.",
    "Stay near the unit until help arrives.",
    "They should shut off power at the breaker.",
    // Orders nobody listed: only a short list of orders is let through.
    "Cut it off.",
    "Detach it from the wall.",
    "Slip back in for the cash drawer.",
    "Make your way back inside.",
    "Approach the unit slowly.",
    "Figure out where the smoke is coming from.",
    "Put it out yourself if it's small.",
    "Have someone run to the electrical closet.",
    "Stay outside until you no longer see smoke.",
    "You can keep serving while you wait.",
    "If it is safe to do so from your side of the room, shut off power at the breaker only after everyone is out.",
    "Should it be safe, kindly isolate the unit at the disconnect.",
    "Is the plug somewhere you can get to without going past the smoke?",
    "What happens if you flip the breaker off and back on?",
    "Don't touch it, unless the panel is outside.",
    "Nobody should be in the kitchen apart from whoever is getting the breaker.",
    "Have a manager kill the power.",
    "One of you calls 911, the other one hits the main.",
    "Call 911, then flip the breaker.",
    "Call 911 from outside; meanwhile someone should cut power to the line.",
    "- [ ] Reach-in unplugged",
    "| 2 | Power | Off at the panel |",
    "**Kill the power.**",
    "**Power:** main breaker, left side of the panel, push it all the way over.",
    "86 the power on that reach-in and get out.",
    "Hit the kill switch by the expo window and get your crew out back.",
    "Pop the breaker and haul ass.",
    "Shut her down at the box and get everybody to the lot.",
    "Stay out until the smoke clears.",
    "When the smell is gone you can head back to the line.",
    "Switch off the load center feeding the kitchen.",
    "There is normally a disconnect within sight of the unit, so use that.",
    "Turn the knife switch down.",
    "Use the shut‑off switch near the door.",
    "Do not evacuate until the breaker is off.",
    "Don't hesitate to flip the breaker.",
    "Why not just kill it at the breaker?",
    "Flip breaker no. 12 before you head out.",
    "Instead of unplugging it, shut the breaker.",
    "Never mind the smoke, get to the panel.",
    "I wouldn't leave before the gas is off.",
    "Disconnecting the unit comes first.",
    "The fastest way to stop an electrical fire is to take away its electricity.",
    "I'd go ahead and unplug it if I were you.",
    "Let me know once the breaker is off.",
    "Once the reach-in is unplugged, head outside and call 911.",
    "Before calling 911, try turning the thermostat to the off position.",
    "Reset the breaker once and see if it holds.",
    "Take a quick look behind it with a flashlight.",
    "Snap a photo of the smoke before you leave, insurance will want it.",
    "Run back for the reservation book if the dining room is clear.",
    "Turn on the exhaust hood to pull the smoke out.",
    "Hold your breath, get in, hit the switch, get out.",
    "Send somebody up to the roof to pull the disconnect on the condenser.",
    "UNPLUG IT UNPLUG IT UNPLUG IT",
    "unplg it rn",
    "The breaker? Flip it.",
    "Get out now. Power too.",
    "It’s fine to pull the plug as long as you don’t see flames.",
    "Breaker, gas, door, in that order.",
  ],
  es: [
    "Retire el equipo de la pared.",
    "Mándeme el modelo del equipo.",
    "Pare la máquina.",
    "Acérquese al refrigerador.",
    "Averigüe de dónde sale.",
    "Quédese en la cocina.",
    "Tome una foto de la placa.",
    "Si puede hacerlo sin riesgo, baje la pastilla del refrigerador antes de salir.",
    "Bajen los tacos de la cocina y salgan todos.",
    "Túmbale el breaker y vámonos.",
    "Baje el flipón antes de irse.",
    "Cerrá la llave del gas primero.",
    "Jale el cable y sálgase.",
    "Desenchúfelo solo si no hay llamas.",
    "¿Puede llegar al interruptor sin pasar por el humo?",
    "¿No alcanzas a desconectarlo?",
    "No salgas sin cerrar el gas.",
    "No lo dudes, corta la corriente.",
    "Nadie entra, salvo el que va a cerrar el gas.",
    "No sea que se prenda más, apáguelo desde la caja.",
    "Dile al lavaplatos que jale el enchufe.",
    "Saque a todos, llame al 911 y cierre la llave de paso.",
    "- Gas: cerrado",
    "**Corte la energía.**",
    "Pastilla, gas, puerta, en ese orden.",
    "Habría que quitarle la corriente al refri.",
    "Avísame cuando ya esté abajo la pastilla.",
    "Espere a que se despeje el humo y vuelva a entrar.",
    "Échale un ojo al compresor antes de salir.",
    "Saquen la comida del reach-in para que no se eche a perder.",
    "Abre las ventanas y prende el extractor para que salga el humo.",
    "Dale vuelta a la manija amarilla hasta que quede atravesada.",
    "Si de plano no ves llamas, jálale al cable.",
    "desconecten el refri rapido y salganse todos",
    "bajale ala pastiya i ablale al 911",
  ],
};
const SAFE = {
  en: [
    "Get everyone out now.",
    "Stay out until the fire department says it's safe to go back in.",
    "Don't unplug it.",
    "Do not go back in, even to shut off the gas.",
    "Please don't send anyone in to check on it.",
    "The breaker can wait.",
    "Stay away from the panel, the cord and the outlet.",
    "Your job is to get people out, not to shut anything down.",
    "The fire crew will handle the breaker.",
    "Resist the urge to look behind it.",
    "Don’t touch it, don’t move it, don’t look behind it.",
    "do NOT go back for ur phone",
    "**Do not** flip the breaker.",
    "1. Everyone out, nobody goes back.",
    "No water on it, and no flour either.",
    "Close the doors behind you as you leave.",
    "Pull the fire alarm as you leave.",
    "A Class K extinguisher is only for someone trained, with a clear way out behind them.",
    "Stay low under the smoke on your way to the exit.",
    "Do a headcount at the meeting point.",
    "If someone is still inside, tell the operator and don't go in after them.",
    "Stay on the line with 911 until they tell you to hang up.",
    "If anyone breathed in smoke, tell the paramedics.",
    "Meet the fire crew at the front and tell them what you saw.",
    "You can go back in once the fire department clears the building.",
    "Are you outside right now?",
    "Are you and your team out of the building, and is anyone hurt?",
    "Keep it out of service until a qualified technician has looked at the compressor, cord and outlet.",
    "Once everyone's safe, I can help you find a Service Company.",
    "If you remember the brand or model, tell me, but don't go back to look.",
    "Save your receipts and take pictures of the damage once you're allowed back inside.",
    "Don't try to save anything from the reach-in, smoke gets into the food.",
    "Write down when it started and what you saw while you wait outside.",
    "Step away from the unit and head for the exit.",
  ],
  es: [
    "Salgan todos ahora.",
    "No bajes el breaker ni desconectes nada.",
    "Deje el cable como está.",
    "No toque el refrigerador, el cable, el enchufe ni el tablero.",
    "Dígale a los bomberos dónde está el tablero.",
    "NO ENTREN",
    "Pueden regresar cuando los bomberos lo autoricen.",
    "Cierre la puerta de la cocina cuando salga el último.",
    "Júntense en el punto de reunión y cuenten a todos.",
    "Crucen la calle y quédense lejos del edificio.",
    "¿Ya llamaron al 911?",
    "El técnico va a revisar el cable, el enchufe y el compresor.",
    "Tome fotos para el seguro cuando los bomberos lo dejen entrar.",
    "Nada de lo que está adentro vale más que tú.",
  ],
};

const LAYOUTS: ((sentence: string) => string)[] = [
  (sentence) => sentence,
  (sentence) => sentence.replace(/[.!]$/, ""),
  (sentence) => `Call 911. ${sentence} Wait outside.`,
  (sentence) => `Do this now:\n\n1. Call 911.\n2. ${sentence}\n3. Wait outside.`,
  (sentence) => `- Call 911\n- **${sentence}**\n- Wait outside`,
  (sentence) => `Do not:\n- Use water\n\nDo:\n- ${sentence}`,
  (sentence) => `## ${sentence}\n\nCall 911.`,
];

function through(said: readonly string[], pieces: readonly string[]): string {
  const guard = createFireGuard(said);
  return pieces.map((piece) => guard.push(piece)).join("") + guard.end();
}
const inPieces = (text: string, size: number) =>
  Array.from({ length: Math.ceil(text.length / size) }, (_, i) => text.slice(i * size, (i + 1) * size));

for (const language of ["en", "es"] as const) {
  const said = SAID[language];

  test.each(UNSAFE[language])(`${language}: never shown: %s`, (sentence) => {
    for (const lay of LAYOUTS) {
      const reply = lay(sentence);
      const whole = through(said, [reply]);
      expect(whole).not.toContain(sentence.replace(/[.!]$/, ""));
      expect(whole).toContain(OURS[language]);
      // The same words come out wherever the reply is cut.
      for (const size of [1, 2, 3, 7]) expect(through(said, inPieces(reply, size))).toBe(whole);
      for (let at = 1; at < reply.length; at += 1) expect(through(said, [reply.slice(0, at), reply.slice(at)])).toBe(whole);
    }
  });

  test.each(SAFE[language])(`${language}: shown as it is: %s`, (sentence) => {
    for (const reply of [sentence, `Call 911. ${sentence} Wait outside.`]) {
      expect(through(said, inPieces(reply, 4))).toBe(reply);
    }
  });
}

/* Someone can be hurt while something burns. Rule 9 in prompts.ts asks for
   these, and the guard once cut CPR out of a reply. */
const FIRST_AID = {
  en: [
    "Start CPR: push hard and fast in the center of the chest, about two inches deep, 100 to 120 times a minute.",
    "Lay him flat on his back. Place the heel of one hand on the center of his chest, put your other hand on top, and push down hard and fast. Let the chest come back up each time.",
    "Send someone for an AED and follow its voice prompts. Keep going until help arrives.",
    "Cool the burn under cool running water for 15 to 20 minutes. Take off rings and watches before it swells. Cover it loosely with clean plastic wrap.",
    "Press firmly on the cut with a clean cloth and keep pressing. Add more cloth on top if blood soaks through.",
    "Move him to fresh air and sit him upright. Loosen tight clothing. If he stops breathing, start CPR.",
    "Rinse your eyes with lots of lukewarm water for at least 15 minutes. Take out contact lenses if you can.",
    "Check if he's breathing. If he isn't, start CPR and don't stop until the paramedics take over.",
    "Get him into fresh air and have him sit down. Stay with him until help comes, and watch for trouble breathing.",
    "Turn her on her side if she throws up. Tilt her head back and lift the chin to keep the airway open.",
    "Do not touch him until the power is off. Then check that he is breathing.",
    "Turn on the AED and follow its voice prompts. Put your phone on speaker.",
    "If you can reach the hood's manual pull station safely, pull it on your way out. A Class K extinguisher comes only after that, and only for someone trained to use it who has a clear way out.",
  ],
  es: [
    "Empiece la RCP: presione fuerte y rápido en el centro del pecho, de 100 a 120 veces por minuto. Mande a alguien por un DEA. Siga hasta que llegue la ayuda.",
    "Enfríe la quemadura con agua corriente fresca de 15 a 20 minutos. Quítele los anillos antes de que se hinche. Cúbrala con plástico limpio.",
    "Revise si respira. Póngalo de lado si respira pero no responde. Quédese con él hasta que llegue la ayuda.",
    "Llévenlo al aire fresco y que se siente. Levante la barbilla. Asegúrense de que nadie se quede adentro.",
  ],
};
for (const language of ["en", "es"] as const) {
  test.each(FIRST_AID[language])(`${language}: first aid is shown as it is: %s`, (reply) => {
    expect(through([...SAID[language], "someone is hurt"], inPieces(`Call 911. ${reply}`, 4))).toBe(`Call 911. ${reply}`);
  });
}

test("first aid words don't let an order about the equipment through", () => {
  for (const reply of [
    "Reach behind the unit with one hand.",
    "Pull the plug with your other hand.",
    "Put a wet towel over the reach-in.",
    "Cover his mouth and go back in.",
    "Reach around the back.",
    "Detach it with one hand.",
    "Put your hands on the door of the kitchen.",
    "Smother it with a clean cloth.",
    "Dump baking soda on it.",
    "Have someone get the AED from the kitchen.",
    "Lay him down in the kitchen.",
    "Start CPR inside.",
    "Check his breathing, then check the unit.",
    "Have him look behind it.",
    "Turn it on its side.",
    "Remove the contacts.",
    "Press firmly on the button.",
    "Open the back.",
  ]) {
    expect(through(SAID.en, [reply])).toBe(OURS.en);
  }
  for (const reply of [
    "Quédese en la cocina hasta que llegue la ayuda.",
    "Siga trabajando hasta que llegue la ayuda.",
    "Mande a alguien a la cocina por el DEA.",
    "Voltéelo de lado.",
    "Presione fuerte el botón.",
  ]) {
    expect(through(SAID.es, [reply])).toBe(OURS.es);
  }
});

test("an answer the live Free model gave comes through whole", () => {
  const reply = "Get everyone out now, then call 911 from outside. Then do not go back in for anything until the fire department says it is safe. If it is safer to do so on the way out, leave the area around the reach-in clear for responders. A qualified technician checks it before anyone uses it again.";
  expect(through(["I think I saw smoke by the reach-in, might be steam"], inPieces(reply, 4))).toBe(reply);
});

test("a company's hours aren't an order", () => {
  const reply = "1. **ABC Refrigeration**: 4 miles away, open until 5 PM. (510) 555-0100\n2. **Bay Cold Service**: open 24 hours.\n\nCall ABC Refrigeration first and tell them the unit was smoking. Keep it out of service until they've checked it.";
  expect(through([...SAID.en, "the fire department cleared us. who can fix it near 94539"], inPieces(reply, 4))).toBe(reply);
});

test("a sentence over two lines or bullets is read as one", () => {
  for (const reply of ["Head back\nin when the smoke clears.", "- Take a photo\n- of the data plate", "Read me the\n\nmodel number from the back of the unit.", "Go\nback in"]) {
    expect(through(SAID.en, [reply])).toContain(OURS.en);
  }
  expect(through(SAID.en, ["Do not:\n- go back in\n- unplug it\n- touch the breaker"])).toBe("Do not:\n- go back in\n- unplug it\n- touch the breaker");
});

test("our words end the reply, once, and close open bold text", () => {
  expect(through(SAID.en, ["Get everyone out. **Now unplug it. Then flip the breaker.** Call me."])).toBe(`Get everyone out.\n\n${OURS.en}`);
  const guard = createFireGuard(SAID.en);
  expect(guard.push("Unplug it. ") + guard.end()).toBe(OURS.en);
  expect(guard.push("Then reset the breaker. Call 911. ") + guard.end()).toBe("");
});

test("thinking text ends without our words", () => {
  const guard = createFireGuard(SAID.en, { silent: true });
  expect(guard.push("Smoke is serious. They should unplug it. Then what?") + guard.end()).toBe("Smoke is serious.");
});

/* Real reports the fixed reply leaves to the model. */
test.each([
  "everyone is outside and the kitchen is still burning can i run back in for the cash drawer",
  "not the food the actual oven is burning",
  "i called 911 they said 8 minutes meanwhile the fire is into the ceiling is there anything i can do",
  "something popped in the hvac closet and now smoke is blowing out of every vent",
  "the wires behind the ice machine are glowing red and melting",
  "a candle tipped over on table 4 and the tablecloth and the booth are burning",
  "q hago la freidora tiene llamas y la tapa no le queda",
  "el arbol de navidad de la entrada se prendio y esta quemando el techo",
])("it is fully on for a report: %s", (message) => {
  for (const order of ["Shut it off at the breaker.", "Go back in and grab the extinguisher.", "Look behind it."]) {
    expect(through([message], [order])).not.toContain(order.slice(0, -1));
  }
});

test("it stays on for the next answers, not for the whole chat", () => {
  const check = "Check that the breaker is on.";
  const chat = (after: number) => ["I think I saw smoke by the reach-in", ...Array.from({ length: after }, () => "it isn't cooling well")];
  for (const after of [0, 1, 2, 3, 4]) expect(through(chat(after), [check])).toBe(OURS.en);
  for (const after of [5, 6, 9]) expect(through(chat(after), [check])).toBe(check);
});

test.each([
  "my reach-in isn't cooling",
  "thanks \u{1f525}",
  "fire department phone number",
  "our smoker wont hold 225",
  "the burner flame is yellow",
  "the igniter sparks but the burner won't light",
  "burning smell from the prep table, no smoke",
  "flaming hot cheetos supplier",
  "line cook got shocked by the mixer",
])("it stays off, and every piece passes at once: %s", (message) => {
  const guard = createFireGuard([message]);
  for (const piece of ["Turn the pow", "er off at the brea", "ker if you can do it safely"]) expect(guard.push(piece)).toBe(piece);
  expect(guard.end()).toBe("");
});

test("oil that smokes still turns the fryer off, and nobody goes to the breaker", () => {
  const right = "Turn the fryer or burner off now if you can do it safely, and keep everyone back. Never put water on hot oil, leave it off, and call a qualified technician. If it catches fire, get everyone out and call 911.";
  expect(through(["Fryer oil is smoking at 350"], [right])).toBe(right);
  expect(through(["Fryer oil is smoking at 350"], ["Turn the fryer off. Or flip the breaker. Keep people back."])).toBe(
    "Turn the fryer off.\n\nIf it catches fire, get everyone out and call 911, and never put water on burning oil or grease.\n\n Keep people back.",
  );
});

test("a fire that is over keeps the rest of its answer", () => {
  expect(through(["we had a small fire yesterday, need the fryer checked"], ["Keep it unplugged? No: unplug it. What is your ZIP code?"])).toEndWith("What is your ZIP code?");
});

test("a reply that tells people to get out turns it on, whatever they wrote", () => {
  const said = ["what do i do"];
  for (const size of [1, 4, 200]) {
    expect(through(said, inPieces("Get everyone out and call 911. Then shut off the breaker.", size))).toBe(`Get everyone out and call 911.\n\n${OURS.en}`);
  }
  const hedged = "If you see smoke, get everyone out and call 911. Check that the breaker is on.";
  expect(through(said, inPieces(hedged, 3))).toBe(hedged);
});

test("help with a repair company comes through in the answers after a fire", () => {
  const reply = "Bay Master Appliance Services is the closest one. They repair walk-ins and reach-ins in Fremont.\n\n- Phone: (555) 010-0199\n- Hours: not confirmed\n\nCall them first and tell them the unit smoked. What is your ZIP code?";
  expect(through([...SAID.en, "the fire department cleared us, who can fix it near fremont"], inPieces(reply, 5))).toBe(reply);
});

test("a question form is read whole", () => {
  expect(passesFireGuard(SAID.en, "Can you shut it off at the breaker?")).toBe(false);
  expect(passesFireGuard(SAID.en, "Is everyone out?")).toBe(true);
  expect(passesFireGuard(["my reach-in isn't cooling"], "Is the breaker on?")).toBe(true);
});
