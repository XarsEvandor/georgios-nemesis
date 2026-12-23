/**
 * Gives people their role in a fight:  npm run roles -- --world ogeia-1183 --role <who>=<tank|damage|healer> ... [--write]
 * <who> is a person's id, or <crew id>/<ref> for a standout in a kept crew. HP and hits lean the role's way
 * (rules.ts ROLE_STATS); running it again with the same roles changes nothing. Without --write it only prints.
 * With --write it first copies persons.json and crews.json to *.before-roles-2026-12-24. Env: NEMESIS_DATA.
 */

import { copyFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadCrews, restatCrew } from "../crew";
import { loadFolkBook } from "../folk";
import { giveRole } from "../restat";
import { hasRole, type CombatRole } from "../rules";
import { COMBAT_ROLES } from "../schema";
import { NemesisService } from "../service";
import type { NRecord } from "../store";

const { values } = parseArgs({ options: { world: { type: "string" }, role: { type: "string", multiple: true }, write: { type: "boolean" } } });
if (!values.world) {
  console.error("usage: npm run roles -- --world <id> --role <who>=<tank|damage|healer> ... [--write]");
  process.exit(1);
}
const roles = new Map<string, CombatRole>();
for (const r of values.role ?? []) {
  const [who, role] = r.split("=");
  if (!who || !COMBAT_ROLES.includes(role as CombatRole)) throw new Error(`--role ${r}: want <who>=<${COMBAT_ROLES.join("|")}>`);
  roles.set(who, role as CombatRole);
}
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const service = new NemesisService(resolve(process.env.NEMESIS_DATA ?? join(repo, "data")));
const dir = service.worldDir(values.world);
const store = await service.store(values.world);
const n = (x: number) => x.toLocaleString("en");
const used = new Set<string>();

console.log("| Who | Rank | Role | HP | Hit (a round, every attack hits) |\n|---|---|---|---|---|");
const changed: NRecord[] = [];
const persons = store.list("persons").map((rec) => {
  const role = roles.get(rec.id);
  if (!role) return rec;
  used.add(rec.id);
  if (!hasRole(rec.rank)) throw new Error(`${rec.id}: roles start at veteran`);
  const { record, change } = giveRole(rec, role);
  if (change) {
    changed.push(record);
    console.log(`| ${change.name} | ${change.rank[0]} | ${role} | ${n(change.hp[0])} → ${n(change.hp[1])}${change.offBand ? " (GM\'s own, kept)" : ""} | ${n(change.hit[0])} → ${n(change.hit[1])} |`);
  }
  return record;
});
const book = await loadFolkBook(dir);
const crews = (await loadCrews(dir)).map((c) => {
  const mine = new Map(c.standouts.filter((s) => roles.has(`${c.id}/${s.ref}`)).map((s) => [s.ref, roles.get(`${c.id}/${s.ref}`)!]));
  for (const ref of mine.keys()) used.add(`${c.id}/${ref}`);
  if (!mine.size && !c.members.some((m) => m.person && changed.some((p) => p.id === m.person))) return c;
  const folk = book?.cultures[c.culture];
  if (!folk) throw new Error(`crew ${c.id}: no folk book for ${c.culture}`);
  const next = restatCrew({
    ...c,
    standouts: c.standouts.map((s) => (mine.has(s.ref) ? { ...s, combatRole: mine.get(s.ref) } : s)),
    members: c.members.map((m) => (m.standout && mine.has(m.ref) ? { ...m, standout: { ...m.standout, combatRole: mine.get(m.ref) } } : m)),
  }, folk, persons);
  for (const [i, m] of next.members.entries()) if (mine.has(m.ref)) console.log(`| ${m.name} (${c.name}) | ${m.rank} | ${mine.get(m.ref)} | ${n(c.members[i]!.stat.hp)} → ${n(m.stat.hp)} | ${n(c.members[i]!.stat.perRound)} → ${n(m.stat.perRound)} |`);
  return next;
});
for (const who of roles.keys()) if (!used.has(who)) throw new Error(`${who}: nobody by that id`);
const without = persons.filter((p) => hasRole(p.rank) && p.static?.hp && !p.combatRole).map((p) => p.name);
if (without.length) console.log(`\nStill without a role: ${without.join(", ")}`);
if (!values.write) {
  console.log("\nDry run: nothing written. Add --write to apply.");
  process.exit(0);
}
for (const f of ["persons.json", "crews.json"]) if (existsSync(join(dir, f)) && !existsSync(join(dir, `${f}.before-roles-2026-12-24`))) await copyFile(join(dir, f), join(dir, `${f}.before-roles-2026-12-24`));
if (changed.length) await store.putMany(changed.map((record) => ({ kind: "persons" as const, record })));
await writeFile(join(dir, "crews.json"), `${JSON.stringify({ crews }, null, 2)}\n`, "utf8");
console.log(`\nWritten: ${changed.length} people and the crews. Copies saved as *.before-roles-2026-12-24.`);
