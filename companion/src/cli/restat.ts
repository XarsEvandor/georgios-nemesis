/**
 * Move a world's records onto the ladder of 2026-12-27:  npm run restat -- --world ogeia-1183 [--rank <id>=<rank> ...] [--hp <id>=<number> ...] [--write]
 * People keep their place inside their rank's HP band and take the new kit's damage; kept crews get
 * their numbers again from today's tables; seeds are moved the same way so a re-import agrees.
 * Without --write it only prints what would change (a table per kind). With --write it first copies
 * persons.json, crews.json and each changed seed to *.before-fixed-heights-2026-12-27.
 *   --rank vinnet=guard   moves a person to another rank first (repeatable).
 *   --hp arrow=48000      gives a person the GM's own HP instead (repeatable).
 * Env: NEMESIS_DATA.
 */

import { copyFile, readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { Rank } from "../balance";
import { loadCrews, restatCrew } from "../crew";
import { loadFolkBook } from "../folk";
import { LADDER, restatPerson, type PersonChange } from "../restat";
import { RANKS } from "../schema";
import { NemesisService } from "../service";
import type { NRecord } from "../store";

const { values } = parseArgs({ options: { world: { type: "string" }, rank: { type: "string", multiple: true }, hp: { type: "string", multiple: true }, write: { type: "boolean" }, again: { type: "boolean" } } });
if (!values.world) {
  console.error("usage: npm run restat -- --world <id> [--rank <id>=<rank> ...] [--write]");
  process.exit(1);
}
const moves = new Map<string, Rank>();
for (const r of values.rank ?? []) {
  const [id, rank] = r.split("=");
  if (!id || !RANKS.includes(rank as (typeof RANKS)[number]) || rank === "unranked") throw new Error(`--rank ${r}: want <id>=<rank>`);
  moves.set(id, rank as Rank);
}
const own = new Map<string, number>();
for (const h of values.hp ?? []) {
  const [id, hp] = h.split("=");
  if (!id || !(Number(hp) > 0)) throw new Error(`--hp ${h}: want <id>=<number>`);
  own.set(id, Number(hp));
}
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const service = new NemesisService(resolve(process.env.NEMESIS_DATA ?? join(repo, "data")));
const world = values.world;
const dir = service.worldDir(world);
// The tool reads HP against the old bands, so a second run would squash everyone to the bottom of theirs.
const done = (await readdir(dir)).find((f) => f === `persons.json.before-${LADDER}`);
if (done && !values.again) {
  console.error(`${world} is on the new ladder already (${done}). Running again would read the new HP as old; add --again only if you restored the old files.`);
  process.exit(1);
}
const store = await service.store(world);
const n = (x: number) => x.toLocaleString("en");

// People.
const changes: PersonChange[] = [];
const persons: NRecord[] = [];
for (const rec of store.list("persons")) {
  if (moves.has(rec.id) && !rec.static?.hp) throw new Error(`--rank ${rec.id}: they have no numbers to move`);
  const r = restatPerson(rec, moves.get(rec.id), own.get(rec.id));
  persons.push(r.record);
  if (r.change) changes.push(r.change);
}
for (const id of [...moves.keys(), ...own.keys()]) if (!store.get("persons", id)) throw new Error(`${id}: no such person`);
const order = ["villager", "guard", "soldier", "veteran", "captain", "general", "archmage", "monarch"];
changes.sort((a, b) => order.indexOf(a.rank[1]) - order.indexOf(b.rank[1]) || a.hp[1] - b.hp[1]);
console.log(`## People (${changes.filter((x) => x.hp[0]).length})\n`);
console.log("| Person | Rank | HP | Hit (a round, every attack hits) |\n|---|---|---|---|");
for (const c of changes.filter((x) => x.hp[0])) {
  const rank = c.rank[0] === c.rank[1] ? c.rank[1] : `**${c.rank[0]} → ${c.rank[1]}**`;
  console.log(`| ${c.name} | ${rank} | ${n(c.hp[0])} → ${n(c.hp[1])}${c.offBand ? " (GM's own, scaled)" : ""} | ${n(c.hit[0])} → ${n(c.hit[1])} |`);
}

const withTricks = changes.filter((c) => c.tricks?.length);
console.log(`\n## Workings given an intensity (${withTricks.reduce((k, c) => k + c.tricks!.length, 0)} on ${withTricks.length} people)\n`);
for (const c of withTricks) console.log(`- ${c.name}: ${c.tricks!.join(", ")}`);

// Crews.
const book = await loadFolkBook(dir);
const crews = await loadCrews(dir);
const newCrews = crews.map((c) => {
  const folk = book?.cultures[c.culture];
  if (!folk) throw new Error(`crew ${c.id}: no folk book for ${c.culture}`);
  return restatCrew(c, folk, persons);
});
console.log(`\n## Crews (${crews.length})\n`);
console.log("| Crew | People | Ranks now | HP together | Damage a round together |\n|---|---|---|---|---|");
for (const [i, c] of newCrews.entries()) {
  const old = crews[i]!;
  const ranks = Object.entries(c.members.reduce<Record<string, number>>((m, x) => ({ ...m, [x.rank]: (m[x.rank] ?? 0) + 1 }), {})).map(([r, k]) => `${k} ${r}`).join(", ");
  const hp = (cr: typeof c) => cr.members.reduce((s, m) => s + m.stat.hp, 0);
  console.log(`| ${c.name} | ${c.members.length} | ${ranks} | ${n(hp(old))} → ${n(hp(c))} | ${n(old.total)} → ${n(c.total)} |`);
}

// Seeds.
const seedDir = join(dir, "seeds");
const seeds: Array<{ file: string; seed: { persons?: NRecord[] }; changed: string[] }> = [];
if (existsSync(seedDir)) {
  for (const f of (await readdir(seedDir)).filter((x) => x.endsWith(".json"))) {
    const file = join(seedDir, f);
    const seed = JSON.parse(await readFile(file, "utf8"));
    const changed: string[] = [];
    seed.persons = (seed.persons ?? []).map((p: NRecord) => {
      const r = restatPerson(p, moves.get(p.id), own.get(p.id));
      if (r.change) changed.push(`${r.change.name} ${n(r.change.hp[0])} → ${n(r.change.hp[1])} HP`);
      return r.record;
    });
    if (changed.length) seeds.push({ file, seed, changed });
  }
}
console.log(`\n## Seeds\n`);
for (const s of seeds) console.log(`- ${s.file.split(/[\\/]/).pop()}: ${s.changed.join("; ")}`);
if (!seeds.length) console.log("- none change");

if (!values.write) {
  console.log("\nDry run: nothing written. Add --write to apply.");
  process.exit(0);
}
for (const f of ["persons.json", "crews.json"]) if (existsSync(join(dir, f))) await copyFile(join(dir, f), join(dir, `${f}.before-${LADDER}`));
for (const s of seeds) await copyFile(s.file, `${s.file}.before-${LADDER}`);
const touched = new Set(changes.map((c) => c.id));
await store.putMany(persons.filter((p) => touched.has(p.id)).map((record) => ({ kind: "persons" as const, record })));
await writeFile(join(dir, "crews.json"), `${JSON.stringify({ crews: newCrews }, null, 2)}\n`, "utf8");
for (const s of seeds) await writeFile(s.file, `${JSON.stringify(s.seed, null, 2)}\n`, "utf8");
console.log(`\nWritten: ${changes.length} people, ${newCrews.length} crews, ${seeds.length} seed file(s). Copies saved as *.before-${LADDER}.`);
