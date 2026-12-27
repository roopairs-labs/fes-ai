import { expect, test } from "bun:test";

import { AREAS } from "./areas";
import { publicFunctions, WORKSPACE_TABLES } from "./lib/backend";
import { argsFrom } from "./lib/cases";
import { applySettings, openWorld } from "./lib/world";

/* What the suite has to answer for: every public function in the files an area
   names, every public function anywhere that takes a workspace row's id, and
   every table whose rows belong to a workspace. Whatever a failing test lists
   here is missing from areas/. */

applySettings("invite_only");

const setup = { areas: AREAS };

test("every public function on workspace data has a case, or a reason not to", async () => {
  const files = AREAS.flatMap((area) => area.files);
  const answered = AREAS.flatMap((area) => [...area.cases.map(({ name }) => name), ...Object.keys(area.exempt)]);
  const due = (await publicFunctions())
    .filter(({ file, idTables }) => files.includes(file) || idTables.some((table) => WORKSPACE_TABLES.includes(table)))
    .map(({ name }) => name);

  expect(due.filter((name) => !answered.includes(name))).toEqual([]);
  expect(answered.filter((name) => !due.includes(name))).toEqual([]);
});

/* An argument no case sends can lead to a query nobody checked. */
test("the cases send every argument their functions take", async () => {
  const { acme } = await openWorld(setup);
  const calls = AREAS.flatMap((area) =>
    area.cases.map((entry) => ({ name: entry.name, sent: Object.keys(argsFrom(setup, area, entry, acme)) })),
  );
  const unsent = (await publicFunctions()).flatMap(({ name, args }) => {
    const own = calls.filter((call) => call.name === name);
    return own.length > 0 ? args.filter((arg) => !own.some(({ sent }) => sent.includes(arg))).map((arg) => `${name}, ${arg}`) : [];
  });
  expect(unsent).toEqual([]);
});

test("every workspace table holds rows of both companies", async () => {
  const { baseline, acmeIds } = await openWorld(setup);
  const rows = [...baseline.values()];
  const missing = WORKSPACE_TABLES.filter((table) => {
    const owners = rows.filter((row) => row.table === table).map((row) => acmeIds.has(row._id));
    return !owners.includes(true) || !owners.includes(false);
  });
  expect(missing).toEqual([]);
});
