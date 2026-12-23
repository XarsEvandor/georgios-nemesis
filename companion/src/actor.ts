/**
 * A person's stat block as dnd5e 6.x actor data, ready for Actor.create in Foundry. Numbers are
 * set flat (to-hit, damage, DCs), so the sheet shows exactly what the balance table says and no
 * ability score or proficiency drifts it. Shapes follow dnd5e 6.0.6's own monsters.
 */

import { kitFor, SIZE_REACH, TRICK_SHARE, type Rank } from "./balance";
import { rankBlume, successLine } from "./rules";
import type { NRecord } from "./store";

export type Ability = "str" | "dex" | "con" | "int" | "wis" | "cha";

export interface Dice {
  number: number;
  die: number;
  bonus: number;
}

export interface StatAttack {
  name: string;
  kind: "melee" | "ranged";
  damageType: string;
  toHit: number;
  dice: Dice;
  text?: string;
}

export interface StatPower {
  name: string;
  save: Ability;
  dc: number;
  effect: string;
  damageType: string;
  dice?: Dice;
  area: "one" | "line" | "cone" | "burst";
  recharge?: number;
  text?: string;
}

export interface StatBlock {
  hp: number;
  /** Their Blume; empty means the middle of their rank's band. */
  blume?: number;
  /** One round of their damage on one target, set by hand for people above the ladder; empty means their attacks or their rank's hit. */
  hit?: number;
  /** Damage to each creature caught by their area damage in a round, set by hand like `hit`. */
  area?: number;
  ac: number;
  cr: number;
  size: "tiny" | "sm" | "med" | "lg" | "huge" | "grg";
  speed: { walk: number; fly?: number; swim?: number; climb?: number };
  scores: Record<Ability, number>;
  saves: Ability[];
  attacksPerRound: number;
  attacks: StatAttack[];
  powers: StatPower[];
  resistances: string[];
  /**
   * What a boss has instead of legendary actions and resistances (the GM bans those: "cheap").
   * Every edge is something the table can see coming and answer: a lair feature to break, a trap to
   * spot, a decoy to see through, a reaction with a visible trigger, a phase with a visible cause.
   */
  edges?: StatEdge[];
  /** Old records only: ignored, and written to the sheet as zero. */
  legendary?: { actions: number; resistances: number };
  /** DC of the saves a working's hazard allows. */
  trickDc?: number;
  /** Traits with no dice of their own: always on, a reaction or a bonus action (the fight book's). */
  traits?: StatTrait[];
}

export const EDGE_KINDS = ["lair", "trap", "decoy", "reaction", "phase"] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

/** How each kind of edge runs at the table, for the sheet and the prompt. */
export const EDGE_RULES: Record<EdgeKind, string> = {
  lair: "On initiative 20 (losing ties), one lair feature acts, never the same one twice in a row. Break, silence or kill its source and it stops.",
  trap: "Laid before the fight. Spotting it (Perception or Investigation at the DC) shows it; an action at the source (or a clever move) disarms or springs it safely.",
  decoy: "A misdirection. An Insight, Perception or Investigation check at the DC, a hit or a touch shows it for what it is; once seen through it is spent until they spend an action to set it again.",
  reaction: "A reaction on a trigger the table can see. Recharges on the die below; when it is down, the opening is there.",
  phase: "A change at a moment the table can see coming (a threshold, a signal, a place). Its cause can be stopped or turned before it lands.",
};

export interface StatEdge {
  name: string;
  kind: EdgeKind;
  /** What it does in play. */
  text: string;
  /** What gives it away and how the party stops, breaks or turns it. */
  counter: string;
  /** The thing on the map that carries it (a signal drum, a rampart, a powder line): break it and the edge ends. */
  source?: { name: string; hp?: number; ac?: number };
  /** Save it calls for, at `dc`, with `dice` of `damageType` (half on a success) when it hurts. */
  save?: Ability;
  dc?: number;
  dice?: Dice;
  damageType?: string;
  /** Recharge on this or higher (d6); reactions only. */
  recharge?: number;
}

export interface StatTrait {
  name: string;
  when: "passive" | "reaction" | "bonus";
  text: string;
}

export interface Trick {
  name: string;
  sphere: string;
  size: string;
  /** Minor .. Ruinous; older workings without one count as Moderate. */
  intensity?: string;
  text: string;
  vsMages: string;
}

export { successLine };

export const average = (d: Dice) => Math.floor((d.number * (d.die + 1)) / 2) + d.bonus;
export const formula = (d: Dice) => `${d.number}d${d.die}${d.bonus ? ` + ${d.bonus}` : ""}`;

/** A stable 16-character id from a string (Foundry ids are 16 alphanumerics). */
export function fid(s: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619);
    h2 = Math.imul(h2 ^ s.charCodeAt(i), 2246822507);
  }
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  let x = (h1 >>> 0) * 4294967296 + (h2 >>> 0);
  for (let i = 0; i < 16; i++) {
    out += abc[Math.floor(x) % 62];
    x = Math.floor(x / 62) + (h1 >>> (i % 24)) + i * 7919;
  }
  return out;
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const AREA_TEMPLATE: Record<string, { type: string; size: string; width?: string } | undefined> = {
  one: undefined,
  line: { type: "line", size: "60", width: "5" },
  cone: { type: "cone", size: "30" },
  burst: { type: "radius", size: "20" },
};

function activityBase(id: string, type: string, activation: Record<string, unknown> = { type: "action", value: null, override: false, condition: "" }) {
  return {
    _id: id, type, sort: 0, name: "", img: null, flags: {},
    activation, consumption: { scaling: { allowed: false }, spellSlot: true, targets: [] as unknown[] },
    description: { chatFlavor: "" }, duration: { units: "inst", concentration: false, override: false }, effects: [],
    range: { override: false, units: "self" },
    target: { template: { contiguous: false, units: "ft", type: "" }, affects: { choice: false, type: "" }, override: false, prompt: true },
    uses: { spent: 0, recovery: [], max: "" },
    visibility: { level: {}, requireAttunement: false, requireIdentification: false, requireMagic: false },
  };
}

const part = (d: Dice, type: string) => ({ custom: { enabled: false, formula: "" }, number: d.number, denomination: d.die, bonus: d.bonus ? String(d.bonus) : "", types: [type], scaling: { number: 1 } });

function feat(key: string, name: string, html: string, activities: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    _id: fid(key), name, type: "feat", img: "icons/svg/aura.svg",
    system: { type: { value: "monster", subtype: "" }, description: { value: html, chat: "" }, uses: { spent: 0, recovery: [], max: "" }, activities, properties: [], ...extra },
    flags: {}, effects: [],
  };
}

function attackItem(personId: string, a: StatAttack) {
  const id = fid(`${personId}:attack:${a.name}`);
  const act = {
    ...activityBase(fid(`${id}:a`), "attack"),
    attack: { critical: { threshold: null }, flat: true, type: { value: a.kind, classification: "weapon" }, ability: "none", bonus: String(a.toHit) },
    damage: { critical: { bonus: "" }, includeBase: true, parts: [] },
  };
  return {
    _id: id, name: a.name, type: "weapon", img: a.kind === "ranged" ? "icons/svg/target.svg" : "icons/svg/sword.svg",
    system: {
      type: { value: "natural", baseItem: "" },
      description: { value: `<p>${esc(a.text ?? "")}</p><p>+${a.toHit} to hit, ${average(a.dice)} (${formula(a.dice)}) ${esc(a.damageType)} damage.</p>`, chat: "" },
      damage: { base: part(a.dice, a.damageType), versatile: { number: null, denomination: null, types: [], custom: { enabled: false }, scaling: { number: 1 } } },
      range: a.kind === "melee" ? { value: null, long: null, reach: 10, units: "ft" } : { value: 120, long: 240, reach: null, units: "ft" },
      equipped: true, proficient: 1, properties: [], uses: { spent: 0, recovery: [], max: "" }, quantity: 1,
      activities: { [act._id]: act },
    },
    flags: {}, effects: [],
  };
}

function powerItem(personId: string, p: StatPower) {
  const id = fid(`${personId}:power:${p.name}`);
  const tpl = AREA_TEMPLATE[p.area];
  const act = {
    ...activityBase(fid(`${id}:s`), "save"),
    range: { override: false, units: tpl ? "self" : "ft", value: tpl ? null : "60", special: "" },
    target: { template: tpl ? { contiguous: false, units: "ft", ...tpl, count: "" } : { contiguous: false, units: "ft", type: "" }, affects: { choice: false, count: tpl ? "" : "1", type: "creature", special: "" }, override: false, prompt: true },
    damage: { parts: p.dice && p.damageType !== "none" ? [part(p.dice, p.damageType)] : [], onSave: p.dice ? "half" : "none" },
    save: { ability: [p.save], dc: { calculation: "", formula: String(p.dc) } },
  };
  if (p.recharge) act.consumption.targets = [{ type: "itemUses", value: "1", target: "", scaling: {} }];
  const dmg = p.dice && p.damageType !== "none" ? ` ${average(p.dice)} (${formula(p.dice)}) ${esc(p.damageType)} damage, half on a success.` : "";
  const html = `<p>${esc(p.text ?? "")}</p><p><em>${p.save.toUpperCase()} save, DC ${p.dc}.</em>${dmg} Effect: ${esc(p.effect)}.${p.recharge ? ` Recharge ${p.recharge}-6.` : ""}</p>`;
  return feat(`${personId}:power:${p.name}`, p.name, html, { [act._id]: act }, p.recharge ? { uses: { spent: 0, recovery: [{ period: "recharge", formula: String(p.recharge), type: "recoverAll" }], max: "1" } } : {});
}

/** Rounded up to two significant figures (the GM's rule for every number a multiplier scales). */
export function roundUp2(x: number): number {
  if (x <= 0) return 0;
  const step = 10 ** Math.max(0, Math.floor(Math.log10(x)) - 1);
  return Math.ceil(x / step) * step;
}

/** The caster's hit (one round of damage on one target): from their attacks, else from their rank's kit. */
export function casterHit(s: Partial<StatBlock> | undefined, rank: string | undefined): number | undefined {
  if (s?.hit) return s.hit;
  const a = s?.attacks?.[0];
  if (a && s?.attacksPerRound) return average(a.dice) * s.attacksPerRound;
  try {
    return rank && rank !== "unranked" ? kitFor(rank as Rank).damagePerRound : undefined;
  } catch {
    return undefined;
  }
}

/** The damage guide line for a working: its size, its intensity, the caster's DC and hit (decisions.md, 2026-12-22). */
export function trickGuide(size: string, intensity: string | undefined, dc: number | undefined, hit?: number): string {
  const reach = SIZE_REACH[size as keyof typeof SIZE_REACH];
  if (!reach) return "";
  if (size === "Personal") return `Personal: ${reach}.`;
  const share = TRICK_SHARE[(intensity ?? "Moderate") as keyof typeof TRICK_SHARE] ?? TRICK_SHARE.Moderate;
  const dmg = hit ? `${roundUp2(share * hit).toLocaleString("en")} damage (${Math.round(share * 100)}% of the caster's hit)` : `${Math.round(share * 100)}% of the caster's hit`;
  return `Through the world, each creature caught takes ${dmg}${dc ? `; DC ${dc} save (Dex to dodge, Str to hold, Con to endure) for half` : ""}. Each success past the first buys a longer hold, more targets, more harm or more reach.${share >= 0.5 ? " Cast only through a build-up the table can see." : ""} Size: ${reach}.`;
}

function trickItem(personId: string, t: Trick, rating: number | undefined, dc: number | undefined, hit: number | undefined) {
  const id = fid(`${personId}:trick:${t.name}`);
  const intensity = t.intensity ?? "Moderate";
  const line = successLine(t.size, intensity);
  const act = { ...activityBase(fid(`${id}:u`), "utility"), roll: { prompt: false, visible: true, name: "Dynamic magic", formula: "1d20" } };
  const html = `<p>${esc(t.text)}</p><p><strong>${esc(t.sphere)}${rating ? ` ${rating}` : ""}, ${esc(intensity)} ${esc(t.size)}: succeeds on ${line}+.</strong> 1 to 4 fails, 5 up to the line is chaos. Each repeat in the same fight raises the line by 2.</p><p><strong>Against a mage:</strong> ${esc(t.vsMages)} Direct magic on a mage's body or mind does nothing.</p><p><em>${esc(trickGuide(t.size, intensity, dc, hit))}</em></p>`;
  return feat(`${personId}:trick:${t.name}`, `${t.name} (${t.sphere} ${intensity} ${t.size})`, html, { [act._id]: act });
}

function utility(personId: string, key: string, name: string, html: string, activation: Record<string, unknown>, consume?: { target: string; value: string }) {
  const act = activityBase(fid(`${personId}:${key}:u`), "utility", activation);
  if (consume) act.consumption.targets = [{ type: "attribute", value: consume.value, target: consume.target, scaling: {} }];
  return feat(`${personId}:${key}`, name, html, { [act._id]: act });
}

/** A trait as a feat: on the sheet's features (passive), or with a reaction or bonus action to use. */
function traitItem(personId: string, t: StatTrait) {
  const html = `<p>${esc(t.text)}</p>`;
  if (t.when === "passive") return feat(`${personId}:trait:${t.name}`, t.name, html, {});
  const type = t.when === "reaction" ? "reaction" : "bonus";
  const act = activityBase(fid(`${personId}:trait:${t.name}:u`), "utility", { type, value: null, override: false, condition: "" });
  return feat(`${personId}:trait:${t.name}`, t.name, html, { [act._id]: act });
}

const EDGE_ACTIVATION: Record<EdgeKind, string> = { lair: "lair", trap: "special", decoy: "special", reaction: "reaction", phase: "special" };
const EDGE_LABEL: Record<EdgeKind, string> = { lair: "Lair", trap: "Trap", decoy: "Decoy", reaction: "Reaction", phase: "Phase" };

/** An edge as a feat: what it does, its numbers, its source, how the party counters it. */
export function edgeItem(personId: string, e: StatEdge) {
  const key = `${personId}:edge:${e.name}`;
  const id = fid(key);
  const activation = { type: EDGE_ACTIVATION[e.kind] ?? "special", value: null, override: false, condition: "" };
  const hurts = !!(e.dice && e.damageType && e.damageType !== "none");
  const act = e.save
    ? {
        ...activityBase(fid(`${id}:s`), "save", activation),
        damage: { parts: hurts ? [part(e.dice!, e.damageType!)] : [], onSave: hurts ? "half" : "none" },
        save: { ability: [e.save], dc: { calculation: "", formula: String(e.dc ?? 10) } },
      }
    : activityBase(fid(`${id}:u`), "utility", activation);
  if (e.recharge) act.consumption.targets = [{ type: "itemUses", value: "1", target: "", scaling: {} }];
  const src = e.source ? `<p><strong>Source:</strong> ${esc(e.source.name)}${e.source.ac || e.source.hp ? ` (${[e.source.ac ? `AC ${e.source.ac}` : "", e.source.hp ? `${e.source.hp} HP` : ""].filter(Boolean).join(", ")})` : ""}. Break it and this stops.</p>` : "";
  const check = e.kind === "trap" ? "Spotting it" : e.kind === "decoy" ? "Seeing through it" : "Checks against it";
  const nums = e.save
    ? `<p><em>${e.save.toUpperCase()} save, DC ${e.dc ?? 10}.</em>${hurts ? ` ${average(e.dice!)} (${formula(e.dice!)}) ${esc(e.damageType)} damage, half on a success.` : ""}${e.recharge ? ` Recharge ${e.recharge}-6.` : ""}${e.kind === "trap" || e.kind === "decoy" ? ` ${check}: DC ${e.dc ?? 10}.` : ""}</p>`
    : e.dc || e.recharge ? `<p><em>${e.dc ? `${check}: DC ${e.dc}.` : ""}${e.recharge ? ` Recharge ${e.recharge}-6.` : ""}</em></p>` : "";
  const html = `<p>${esc(e.text)}</p>${nums}${src}<p><strong>Counter:</strong> ${esc(e.counter)}</p><p><em>${esc(EDGE_RULES[e.kind] ?? "")}</em></p>`;
  return feat(key, `${EDGE_LABEL[e.kind] ?? "Edge"}: ${e.name}`, html, { [act._id]: act }, e.recharge ? { uses: { spent: 0, recovery: [{ period: "recharge", formula: String(e.recharge), type: "recoverAll" }], max: "1" } } : {});
}

const li = (label: string, text: unknown) => (text ? `<li><strong>${esc(label)}:</strong> ${esc(text)}</li>` : "");

/** The Dynamic Magic item: the rules in brief, then the person's paradigm and what each Sphere can do. */
export function dynamicHtml(person: NRecord, spheres: Record<string, number>): string {
  const n = person.notes ?? {};
  const p = n.paradigm ?? {};
  const uses = (n.spheres ?? []) as Array<{ sphere: string; uses: string[] }>;
  return [
    `<p>${esc(person.name)} works magic without paradox: ${Object.entries(spheres).map(([k, v]) => `${esc(k)} ${v}`).join(", ")}. Worldview: ${esc(person.dynamic?.worldview ?? "")}</p>`,
    "<p>Roll a d20 per die: 1 to 4 fails, 5 up to the success line is chaos (the top of the band leans their way), the line or more succeeds. Line = 9 + intensity (Minor 1, Moderate 2, Major 3, Massive 4, Ruinous 5) + 2 x size (Personal 0, Area 1, Environment 2, Cataclysm 3). Each success past the first buys a longer hold, more targets, more harm or more reach. Each repeat of a working in the same fight raises its line by 2; it is the same working if the enemy would defend against it the same way. Spending a turn building adds a die (up to 5 in combat), and the table sees it coming; damage while building calls for a concentration save (DC 10 or half the damage) or the dice are lost. Magic aimed at a mage's body or mind does nothing: it must go through the world.</p>",
    p.summary || p.tools || p.signs || p.limits ? `<h3>Paradigm</h3><ul>${li("Belief", p.summary)}${li("Tools", p.tools)}${li("Signs", p.signs)}${li("Limits", p.limits)}</ul>` : "",
    uses.length ? `<h3>What else they can do</h3>${uses.map((u) => `<p><strong>${esc(u.sphere)} ${spheres[u.sphere] ?? ""}</strong></p><ul>${u.uses.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`).join("")}` : "",
  ].join("");
}

/** What their magic deals, for a GM who works it live: the hand-set hit and area damage, and each intensity's share of the hit. */
export function handHtml(s: Partial<StatBlock> | undefined): string {
  const hit = s?.hit;
  if (!hit) return "";
  const n = (x: number) => roundUp2(x).toLocaleString("en");
  const shares = Object.entries(TRICK_SHARE).map(([k, v]) => `${k} ${n(hit * v)}`).join(", ");
  return `<p><strong>GM, damage a round:</strong> ${n(hit)} on one target${s?.area ? `, and ${n(s.area)} to each creature in an area` : ""}. A working that catches several deals each of them, by intensity: ${shares}; save for half. Massive and Ruinous only through a build-up the table can see.</p>`;
}

/** Their Blume, for the GM (an NPC sheet is the GM's): Prime 5 yields and Silfur's window read it. */
export const blumeHtml = (blume: number | undefined) => (blume === undefined ? "" : `<p><em>GM: Blume ${blume} (every 100 doubles HP and damage).</em></p>`);

/** How they fight and talk, for the actor's biography (the GM reads it mid-fight). */
export function fightHtml(person: NRecord): string {
  const t = person.notes?.tactics;
  const r = person.notes?.roleplay;
  return [
    t ? `<h3>How they fight</h3><ul>${li("Opening", t.opening)}${li("Winning", t.pressure)}${li("Below half", t.hurt)}${li("Retreat", t.retreat)}${li("Combo", t.combo)}${li("Against mages", t.vsMages)}${li("Terrain", t.terrain)}${li("Building", t.building)}</ul>` : "",
    r ? `<h3>How they talk</h3><ul>${li("Voice", r.voice)}${li("Mannerisms", r.mannerisms)}${(r.lines ?? []).map((x: string) => `<li><em>"${esc(x)}"</em></li>`).join("")}</ul>` : "",
  ].join("");
}

/** The actor for a person. `img` and `token` are Foundry paths (portrait and token art). */
export function actorData(person: NRecord, o: { world: string; img: string; token: string }) {
  // Someone the GM keeps without numbers (Mairy, cartoon logic): a sheet with their look and notes, nothing to roll.
  if (!person.static?.attacks) {
    const bio = `${person.look ? `<p>${esc(person.look)}</p>` : ""}${person.facts?.length ? `<ul>${person.facts.map((f: string) => `<li>${esc(f)}</li>`).join("")}</ul>` : ""}${fightHtml(person)}`;
    return {
      name: person.name, type: "npc", img: o.img,
      system: { details: { type: { value: "humanoid", custom: "", subtype: person.species ?? "" }, biography: { value: bio, public: "" } }, resources: { legact: { max: 0, spent: 0 }, legres: { max: 0, spent: 0 } } },
      prototypeToken: { name: person.name, actorLink: true, disposition: 0, displayName: 20, displayBars: 20, texture: { src: o.token }, ring: { enabled: false, colors: { ring: null, background: null }, effects: 1, subject: { scale: 1, texture: null } }, sight: { enabled: false } },
      items: [],
      flags: { "georgios-nemesis": { world: o.world, person: person.id } },
      // Typed as the full sheet so callers keep its shape; only people without numbers come this way.
    } as never;
  }
  const s = person.static as StatBlock;
  const tricks = (person.dynamic?.tricks ?? []) as Trick[];
  const spheres = (person.dynamic?.spheres ?? {}) as Record<string, number>;
  const items: unknown[] = [];
  if (s.attacks.length && s.attacksPerRound > 1) {
    const names = s.attacks.map((a) => a.name).join(" or ");
    items.push(utility(person.id, "multiattack", "Multiattack", `<p>${esc(person.name)} makes ${s.attacksPerRound} attacks (${esc(names)}).${tricks.length ? " One attack can be replaced by a dynamic-magic working." : ""}</p>`, { type: "action", value: null, override: false }));
  }
  for (const a of s.attacks) items.push(attackItem(person.id, a));
  for (const p of s.powers) items.push(powerItem(person.id, p));
  for (const t of s.traits ?? []) items.push(traitItem(person.id, t));
  const hit = casterHit(s, person.rank);
  for (const t of tricks) items.push(trickItem(person.id, t, spheres[t.sphere], s.trickDc, hit));
  // A mage whose magic the GM works live has Spheres and no workings; the sheet still lists the Spheres.
  if (tricks.length || Object.keys(spheres).length) {
    items.push(utility(person.id, "dynamic", "Dynamic Magic", handHtml(s) + dynamicHtml(person, spheres), { type: "special", value: null, override: false, condition: "" }));
  }
  for (const e of s.edges ?? []) items.push(edgeItem(person.id, e));
  const ab = (k: string) => ({ value: s.scores[k as Ability], proficient: s.saves.includes(k as Ability) ? 1 : 0, max: null, bonuses: { check: "", save: "" } });
  const bio = `${person.look ? `<p>${esc(person.look)}</p>` : ""}${person.facts?.length ? `<ul>${person.facts.map((f: string) => `<li>${esc(f)}</li>`).join("")}</ul>` : ""}${fightHtml(person)}${blumeHtml(s.blume ?? rankBlume(person.rank))}`;
  return {
    name: person.name,
    type: "npc",
    img: o.img,
    system: {
      abilities: Object.fromEntries(["str", "dex", "con", "int", "wis", "cha"].map((k) => [k, ab(k)])),
      attributes: {
        ac: { flat: s.ac, calc: "flat" },
        hp: { value: s.hp, max: s.hp, temp: null, tempmax: null, formula: "" },
        movement: { walk: s.speed.walk, fly: s.speed.fly ?? null, swim: s.speed.swim ?? null, climb: s.speed.climb ?? null, units: "ft", hover: false },
      },
      details: { cr: s.cr, type: { value: "humanoid", custom: "", subtype: person.species ?? "" }, biography: { value: bio, public: "" }, alignment: "" },
      // No legendary actions or resistances in this game (the GM's rule): always zero, so a rebuilt actor loses old ones.
      resources: { legact: { max: 0, spent: 0 }, legres: { max: 0, spent: 0 } },
      traits: { size: s.size, dr: { value: s.resistances, bypasses: [], custom: "" }, di: { value: [], bypasses: [], custom: "" }, dv: { value: [], bypasses: [], custom: "" }, ci: { value: [], custom: "" }, languages: { value: ["common"], custom: "" } },
    },
    prototypeToken: {
      // Nemeses made with Generate are enemies; townsfolk and the people the table has met are neutral.
      name: person.name, actorLink: true, disposition: person.source === "generated" && !person.post ? -1 : 0, displayName: 20, displayBars: 20,
      texture: { src: o.token },
      ring: { enabled: false, colors: { ring: null, background: null }, effects: 1, subject: { scale: 1, texture: null } },
      sight: { enabled: false },
    },
    items,
    flags: { "georgios-nemesis": { world: o.world, person: person.id } },
  };
}
