import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { kitFor } from "../src/balance";
import { buildBoard } from "../src/board";
import { cardProblems, type Card } from "../src/card";
import { castScene, knownNames, mainIndexes, placeName, protectedNames, rankOfKind, roleAt, roleKey } from "../src/cast";
import type { ClaudeRunner, StructuredRequest } from "../src/claude";
import { CREW_SYSTEM, crewProblems, hereId, loadCrews, standoutActor, writeCrew } from "../src/crew";
import { FIGHT_KINDS, FIGHT_SYSTEM, fightActorData, fightProblems, fightStatBlock, KIND_RANK, kindHasPower, withDc, writeFightBook } from "../src/fight";
import { biologyProblems, bodyLine, bodyOf, folkActorData, folkHp, folkProblems, loadFolkBook, mythSex, pickFolk, pickFolkOf, writeBiology, writeCulture, type FolkCulture } from "../src/folk";
import { bodyProblems, folkBodies, generatePerson } from "../src/generate";
import { bodyTexts, reshapePerson } from "../src/reshape";
import { sketchPrompt } from "../src/sketch";
import type { ArtRunner } from "../src/art";
import { KEEPER_ART_SYSTEM } from "../src/keeper-art";
import { PortraitQueue } from "../src/portraits";
import { NemesisService } from "../src/service";
import { SKETCH_SYSTEM, writeSketch } from "../src/sketch";
import { NemesisStore } from "../src/store";
import { FOLK_TOKENS } from "../src/tokens";

const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`);

function species(name: string, weight: number, token: string) {
  return { name, weight, token, anatomy: `${name} anatomy`, given: names(name.slice(0, 3), 24), family: names("Hol", 8), looks: ["a", "b", "c", "d", "e", "f"].map((x) => `${name} look ${x}`) };
}

const YOTUNN: FolkCulture = {
  species: [species("minotaur", 40, "monstrosity/Minotaur"), species("lizardfolk", 30, "humanoid/Lizardfolk"), species("troll", 25, "giant/Troll"), species("human", 5, "humanoid/Commoner")],
  manners: Array.from({ length: 12 }, (_, i) => `manner ${i}`),
};

function villagerCard(over: Partial<Card> = {}): Card {
  return {
    name: "Claude Picked This", species: "lizardfolk", look: "A grey-scaled lizardfolk with ink-stained claws.", role: "alchemist", personality: "Careful.",
    wants: ["a quiet shop"], fears: ["the watch"], beliefs: ["Salt keeps"], worldview: "Everything dissolves in the right water.", toughness: "average", abilities: ["int", "dex", "wis", "con", "cha", "str"],
    spheres: [{ sphere: "Matter", rating: 2 }],
    tricks: [{ name: "Sudden Brine", sphere: "Matter", size: "Personal", intensity: "Moderate", text: "Her scales sweat brine.", vsMages: "Personal: it changes her, not them." }],
    attacks: [{ name: "Pestle", kind: "melee", damageType: "bludgeoning", text: "A heavy stone pestle." }],
    powers: [], resistances: [], combatStyle: "Throws flasks.", strength: "Knows every poison.", weakness: "Slow on land.",
    art: "A grey-scaled lizardfolk alchemist behind a cluttered counter, glass vials, green light.",
    notes: {
      paradigm: { summary: "Salt and water", tools: "Flasks", signs: "A brine smell", limits: "Only what dissolves" },
      spheres: [{ sphere: "Matter", uses: ["(Personal) Harden her scales", "(Personal) Turn a coin to salt"] }],
      mind: { priorities: "Shop", decisions: "Slowly", knows: "Little", underlings: "One apprentice" },
      tactics: { opening: "Flask", pressure: "Pestle", hurt: "Flees", retreat: "Back door", combo: "Brine then pestle", vsMages: "Breaks the floor jars", terrain: "Her shop", building: "Never" },
      roleplay: { voice: "Hissing", mannerisms: "Licks her eye", lines: ["Buying?", "Not that one.", "Out."], threats: "Calls the watch", bribes: "Takes them", flattery: "Likes it", mercy: "Remembers", secret: "Sells to smugglers" },
    },
    ...over,
  };
}

class FakeClaude implements ClaudeRunner {
  readonly calls: StructuredRequest[] = [];
  constructor(private readonly answers: unknown[]) {}
  async structured(req: StructuredRequest) {
    this.calls.push(req);
    return structuredClone(this.answers[Math.min(this.calls.length - 1, this.answers.length - 1)]);
  }
}

async function world(o: { folk?: boolean } = {}) {
  const data = await mkdtemp(join(tmpdir(), "nemesis-cast-"));
  const dir = join(data, "worlds", "testland");
  const s = await NemesisStore.open(dir, "testland");
  await s.putMany([
    { kind: "factions", record: { id: "march", name: "Kingdom of March", kind: "realm", state: 2, culture: "Yotunn", capital: 140, ruler: "king-dimitrios-vi" } },
    { kind: "persons", record: { id: "king-dimitrios-vi", name: "King Dimitrios VI", rank: "monarch", faction: "march", home: 140, state: "alive" } },
    { kind: "towns", record: { id: "town-119", town: 119, owner: "march" } },
  ]);
  await s.saveMeta({ title: "Testland" });
  await writeFile(join(dir, "atlas.json"), JSON.stringify({ source: "map-maker", realms: [{ id: 2, name: "Kingdom of March" }], towns: [{ id: 140, name: "Zugkatil", state: 2 }, { id: 119, name: "Narkoc", state: 2 }] }));
  await writeFile(join(dir, "lore.json"), JSON.stringify({ cultures: { Yotunn: { way: "the hard country", folk: ["minotaurs", "lizardfolk", "trolls"] } }, humans: "Humans are rare." }));
  if (o.folk !== false) await writeFile(join(dir, "folk.json"), JSON.stringify({ cultures: { Yotunn: YOTUNN } }));
  return { data, dir, s };
}

/** A biology answer for a culture: the first half of each namebook female, the rest male (myth kinds: one form). */
function bioOf(c: FolkCulture) {
  return {
    species: c.species.map((s) => {
      const myth = mythSex(s.name);
      const half = Math.ceil(s.given.length / 2);
      const form = (sex: string, given: string[]) => ({ sex, called: s.name === "minotaur" && sex === "female" ? "minotaur cow" : s.name, anatomy: `${sex} ${s.name} body`, given, looks: [1, 2, 3, 4, 5].map((n) => `${sex} ${s.name} look ${n}`) });
      return {
        name: s.name,
        forms: myth ? [form(myth, s.given)] : [form("female", s.given.slice(0, half)), form("male", s.given.slice(half))],
        origin: "born to two parents", lifespan: "grown at 16, old at 60", limits: `${s.name} limits`,
      };
    }),
  };
}

/** A fight-book answer for a culture: every kind, a power only where the rank has one, every species' weapon and trait. */
function fightOf(c: FolkCulture, o: { villagerPower?: boolean } = {}) {
  return {
    kinds: FIGHT_KINDS.map((k) => ({
      kind: k, called: `${k} fighter`, abilities: ["str", "con", "dex", "wis", "cha", "int"],
      attacks: [{ name: `${k} club`, kind: "melee", damageType: "bludgeoning", text: `A ${k}'s club.` }],
      ...(kindHasPower(k) || o.villagerPower ? { power: { name: `${k} shout`, save: "wis", effect: "frighten", damageType: "none", area: "cone", text: "A shout." } } : {}),
      trait: { name: `${k} guard`, when: "reaction", text: "When an ally within 5 ft is hit, they take the hit instead; a foe who shoves past makes a Str save against their DC." },
      style: `${k} style`, breaks: `${k} breaks`,
    })),
    species: c.species.map((s) => ({
      name: s.name,
      natural: s.name === "human" ? { name: "None", damageType: "none", text: "No weapon of the body." } : { name: `${s.name} gore`, damageType: "piercing", text: "Horns or claws." },
      trait: { name: `${s.name} hide`, when: "passive", text: "Thick hide." },
    })),
  };
}

async function waitFor(ok: () => Promise<boolean>, ms = 3000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

const SHOP = [
  { kind: "mage", role: "alchemist", seed: "Ursula, alchemist" },
  { kind: "commoner", role: "dockworker", seed: "Tancred, dockworker" },
  { kind: "commoner", role: "dockworker", seed: "Rosamund, dockworker" },
];

describe("folk book", () => {
  it("picks the same townsperson for the same seed, in the culture's proportions", () => {
    expect(pickFolk(YOTUNN, "narkoc:alchemist|Ursula")).toEqual(pickFolk(YOTUNN, "narkoc:alchemist|Ursula"));
    const counts = new Map<string, number>();
    for (let i = 0; i < 4000; i++) {
      const p = pickFolk(YOTUNN, `seed-${i}`);
      counts.set(p.species, (counts.get(p.species) ?? 0) + 1);
      expect(p.token).toMatch(/^systems\/dnd5e\/tokens\/.+\.webp$/);
      expect(p.name).toMatch(/^\S+ \S+$/);
    }
    expect(counts.get("minotaur")! / 4000).toBeGreaterThan(0.35);
    expect(counts.get("human")! / 4000).toBeLessThan(0.08);
  });

  it("names what a culture's folk breaks", () => {
    expect(folkProblems(YOTUNN, { humans: true })).toEqual([]);
    const bad: FolkCulture = { species: [{ ...species("minotaur", 60, "monstrosity/Cow"), given: ["Ana", "Ana"] }, species("troll", 30, "giant/Troll")], manners: ["one"] };
    expect(folkProblems(bad, { humans: true })).toEqual([
      "give 3 to 12 species (got 2)",
      "weights must add up to 100 (got 90)",
      'minotaur: token "monstrosity/Cow" is not in the list',
      "minotaur: give at least 20 different given names (got 1)",
      'list "human" with weight about 5 (humans are about one in twenty)',
      "give at least 8 manners",
    ]);
  });

  it("asks Claude again when its folk break the rules, and tidies the answer", async () => {
    const noHumans = { ...YOTUNN, species: [species("minotaur", 50, "monstrosity/Minotaur"), species("lizardfolk", 30, "humanoid/Lizardfolk"), species("troll", 20, "giant/Troll")] };
    const claude = new FakeClaude([noHumans, { ...YOTUNN, species: YOTUNN.species.map((s) => ({ ...s, name: ` ${s.name.toUpperCase()} ` })) }]);
    const c = await writeCulture({ claude, culture: "Yotunn", lore: { cultures: { Yotunn: { way: "the hard country", folk: ["minotaurs"] } } }, townNames: ["Narkoc", "Zugkatil"] });
    expect(claude.calls).toHaveLength(2);
    expect(claude.calls[0]!.prompt).toContain("Zugkatil");
    expect(claude.calls[1]!.prompt).toContain('list "human" with weight about 5');
    expect(c.species.map((s) => s.name)).toEqual(["minotaur", "lizardfolk", "troll", "human"]);
  });

  it("gives background folk a shared, unlinked actor on the rank ladder (a villager in the middle of 10-40)", () => {
    const a = folkActorData({ world: "testland", culture: "Yotunn", species: YOTUNN.species[0]!, rank: "villager" });
    expect(a.system.attributes.hp.max).toBe(30);
    expect(a.system.attributes.ac.flat).toBe(kitFor("villager").ac);
    expect(a.prototypeToken.actorLink).toBe(false);
    expect(a.prototypeToken.texture.src).toBe("systems/dnd5e/tokens/monstrosity/Minotaur.webp");
    expect(a.flags["georgios-nemesis"].folk).toBe("yotunn-minotaur-villager");
    expect(a.items.some((i: any) => i.name === "Dynamic Magic")).toBe(false);
    expect([folkHp("guard"), folkHp("soldier")]).toEqual([160, 340]);
  });

  it("lists only token figures dnd5e ships (when Foundry's data folder is on this PC)", () => {
    const root = join(process.env.LOCALAPPDATA ?? "", "FoundryVTT", "Data", "systems", "dnd5e", "tokens");
    if (!existsSync(root)) return;
    expect(FOLK_TOKENS.filter((k) => !existsSync(join(root, `${k}.webp`)))).toEqual([]);
  });
});

describe("scene cast", () => {
  it("makes the keeper the place is named for its main person, or one or two keepers, else nobody", () => {
    expect(mainIndexes(SHOP, "Narkoc: Alchemist")).toEqual([0]);
    expect(mainIndexes([{ role: "patron" }, { role: "barkeep" }, { role: "cook" }], "The Drowned Ox")).toEqual([1]);
    expect(mainIndexes([{ role: "baker" }, { role: "butcher" }, { role: "cobbler" }, { role: "shopper" }], "Market street")).toEqual([]);
    expect(mainIndexes([{ role: "wizard, asleep" }], "Tower")).toEqual([0]);
    expect(roleKey("Lord of the house, asleep")).toBe("lord of the house");
    // Map Maker's scene names carry the town and the asset pack; "patron of" would read as the owner.
    expect(placeName("Chadonvel: Tavern by the gate (Mansion Furniture)", "Chadonvel")).toBe("Tavern by the gate");
    expect(placeName(undefined)).toBeUndefined();
    expect(roleAt("barkeep", "Tavern by the gate")).toBe("the barkeep of the Tavern by the gate");
    expect(roleAt("patron", "The Drowned Ox")).toBe("a patron at the Drowned Ox (not one of its keepers)");
    expect(roleAt("wizard, asleep", undefined)).toBe("the wizard, asleep");
    expect([rankOfKind("commoner"), rankOfKind("guard"), rankOfKind("knight"), rankOfKind(undefined)]).toEqual(["villager", "guard", "veteran", "villager"]);
  });

  it("casts the same people each time and finds a written keeper by their place", () => {
    const o = { culture: "Yotunn", folk: YOTUNN, town: 119, place: "city1:alchemist", scene: "Alchemist", people: SHOP, persons: [] };
    const a = castScene(o);
    expect(castScene(o)).toEqual(a);
    expect(a.map((p) => [p.role, p.main, p.post.n, p.rank])).toEqual([["alchemist", true, 0, "guard"], ["dockworker", false, 0, "villager"], ["dockworker", false, 1, "villager"]]);
    expect(a[0]!.actorKey).toBe(`yotunn-${a[0]!.folk.species}-guard`);
    const keeper = { id: "ixa-hol", name: "Ixa Hol", state: "alive", post: { town: 119, place: "city1:alchemist", role: "alchemist", n: 0 } };
    const b = castScene({ ...o, persons: [keeper] });
    expect(b[0]!.person?.id).toBe("ixa-hol");
    expect(b[1]!.person).toBeUndefined();
    expect(castScene({ ...o, persons: [{ ...keeper, state: "dead" }] })[0]!.person).toBeUndefined();
  });

  it("never recasts a token the table knows or the GM renamed, and does not write it up as the keeper", () => {
    const people = [
      { kind: "commoner", role: "barkeep", seed: "Alys, barkeep", given: "Alys" },
      { kind: "commoner", role: "patron", seed: "Bob the Brave", renamed: true },
      { kind: "commoner", role: "patron", seed: "Hugh, patron", given: "Hugh" },
    ];
    const persons = [
      { id: "alice", name: "Alice", aliases: ["Alys"], state: "alive" },
      { id: "galauche-greymane", name: "Galauche Greymane", state: "alive", post: { town: 34, place: "x", role: "barkeep", n: 0 } },
      { id: "king-dimitrios-vi", name: "King Dimitrios VI", state: "alive" },
    ];
    const known = knownNames(persons, ["Drogo", "the dockworker"]);
    expect([...known].sort()).toEqual(["alice", "alys", "drogo", "galauche greymane", "king", "king dimitrios vi", "the dockworker"]);
    const cast = castScene({ culture: "Yotunn", folk: YOTUNN, town: 119, place: "tavern", scene: "Tavern", people, persons, known });
    expect(cast.map((p) => [p.skip, p.main])).toEqual([["known", false], ["renamed", false], [undefined, false]]);
  });

  it("protects a met person's name only until they have a token of their own; after that, placeholders with it are namesakes", () => {
    const people = [{ kind: "commoner", role: "patron", seed: "Drogo, patron", given: "Drogo" }, { kind: "commoner", role: "dockworker", seed: "Alys, dockworker", given: "Alys" }];
    const persons = [
      { id: "drogo", name: "Drogo", state: "alive", links: { actor: "Actor.abc" } },
      { id: "alice", name: "Alice", aliases: ["Alys"], state: "alive" },
    ];
    const known = protectedNames(persons, ["Drogo", "Alys", "the dockworker"]);
    expect(known.has("drogo")).toBe(false);
    expect(known.has("alys")).toBe(true);
    expect(castScene({ culture: "Yotunn", folk: YOTUNN, town: 34, place: "tavern", scene: "Tavern", people, persons, known }).map((p) => p.skip)).toEqual([undefined, "known"]);
  });

  it("gives no two people in a scene the same look or name while the species has more", () => {
    const one: FolkCulture = { species: [{ ...species("harpy", 100, "monstrosity/Harpy"), given: names("Ka", 24), family: ["Crag"] }], manners: YOTUNN.manners };
    const crowd = Array.from({ length: 6 }, (_, i) => ({ kind: "commoner", role: "patron", seed: `p${i}` }));
    const cast = castScene({ culture: "Luarian", folk: one, town: 1, place: "tavern", scene: "Tavern", people: crowd, persons: [] });
    expect(new Set(cast.map((p) => p.folk.look)).size).toBe(6);
    expect(new Set(cast.map((p) => p.folk.name)).size).toBe(6);
    expect(castScene({ culture: "Luarian", folk: one, town: 1, place: "tavern", scene: "Tavern", people: crowd, persons: [] })).toEqual(cast);
  });
});

const SKETCH = {
  look: " A grey-scaled lizardfolk, six feet of her, ink to the wrist. ",
  mannerisms: "Licks one eye; taps the counter twice before every price.",
  voice: "Hissing and slow, calls everyone 'warm-blood'.",
  lines: ["Buying, warm-blood?", "Not that one.", "Out.", "Fourth line"],
};

describe("sketch", () => {
  it("writes a quick sketch from the species' body and the place, tidied, and refuses one without a look", async () => {
    const claude = new FakeClaude([SKETCH]);
    const s = await writeSketch({ claude, model: "sonnet", input: { name: "Ixa Holvane", species: "lizardfolk", anatomy: "Upright reptile, pebbled scales", role: "alchemist", scene: "Narkoc: Alchemist", town: "Narkoc", faction: "Kingdom of March", culture: "Yotunn", way: "the hard country" } });
    expect(s.look).toBe("A grey-scaled lizardfolk, six feet of her, ink to the wrist.");
    expect(s.lines).toHaveLength(3);
    expect(claude.calls[0]!.model).toBe("sonnet");
    expect(claude.calls[0]!.prompt).toContain("Upright reptile, pebbled scales");
    expect(claude.calls[0]!.prompt).toContain("They are the alchemist of the Alchemist in Narkoc");
    await expect(writeSketch({ claude: new FakeClaude([{ ...SKETCH, look: " " }]), input: { name: "X", species: "troll", role: "baker" } })).rejects.toThrow(/without a look/);
  });

  it("puts both portraits at the top of the card, marks the one on the token, and stays empty without art", async () => {
    // @ts-expect-error plain JS module without types
    const { artHtml, journalHtml } = await import("../../module/scripts/board-html.js");
    const t = (k: string) => k;
    const html = artHtml({ id: "ixa", name: "Ixa", art: { final: "f.png", layout: "l.png", picked: "layout" } }, t);
    expect(html.match(/<figure class="gn-card-art">/g)).toHaveLength(2);
    // One reroll link per card, once there is something painted to reroll.
    expect(html.match(/class="gn-reroll" data-person="ixa"/g)).toHaveLength(1);
    expect(artHtml({ id: "ixa", name: "Ixa", art: { own: "o.png" } }, t)).not.toContain("gn-reroll");
    expect(html).toContain('<img src="f.png"');
    expect(html).toMatch(/Card\.layout <em>Card\.OnActor<\/em>/);
    expect(html).not.toMatch(/Card\.final <em>/);
    expect(html.match(/gn-show-players/g)).toHaveLength(2);
    // Only the picture not on the actor offers to go there.
    expect(html.match(/class="gn-use-art" data-person="ixa" data-which="(\w+)"/g)).toEqual(['class="gn-use-art" data-person="ixa" data-which="final"']);
    expect(artHtml({ name: "Ixa" }, t)).toBe('<div class="gn-art"></div>');
    expect(html).not.toContain("gn-undo-art");
    expect(journalHtml({ name: "Ixa", art: { final: "f.png" } }, t).startsWith('<div class="gn-art"><figure')).toBe(true);
  });

  it("keeps the replaced pair on a reroll, and undo and redo swap it back and forth", async () => {
    // @ts-expect-error plain JS module without types
    const { artHtml, rerolledArt, swappedArt } = await import("../../module/scripts/board-html.js");
    const t = (k: string) => k;
    const before = { final: "f1.png", layout: "l1.png", picked: "layout", prompt: "first", base: "first" };
    // The companion wrote the correction into the art while it painted.
    const now = { ...before, prompt: "rewritten", notes: ["older"] };
    const art = rerolledArt(before, now, { final: "f2.png", layout: "l2.png" });
    expect(art).toEqual({ final: "f2.png", layout: "l2.png", picked: "final", prompt: "rewritten", notes: ["older"], base: "first", prev: { final: "f1.png", layout: "l1.png", picked: "layout", prompt: "first", newer: false } });
    expect(artHtml({ id: "ixa", name: "Ixa", art }, t)).toContain('class="gn-undo-art" data-person="ixa"');
    expect(artHtml({ id: "ixa", name: "Ixa", art }, t)).toContain("Card.Undo<");
    const undone = swappedArt(art);
    expect(undone).toEqual({ final: "f1.png", layout: "l1.png", picked: "layout", prompt: "first", base: "first", prev: { final: "f2.png", layout: "l2.png", picked: "final", prompt: "rewritten", notes: ["older"], newer: true } });
    expect(artHtml({ id: "ixa", name: "Ixa", art: undone }, t)).toContain("Card.Redo<");
    expect(swappedArt(undone)).toEqual(art);
    // A first portrait replaces nothing: no undo.
    expect(rerolledArt({ prompt: "first" }, { prompt: "first" }, { final: "f.png", layout: "l.png" }).prev).toBeUndefined();
    // The record keeps it.
    const { data, s } = await world();
    await s.put("persons", { id: "ixa", name: "Ixa", state: "alive", art: undone });
    expect((await NemesisStore.open(join(data, "worlds", "testland"), "testland")).get("persons", "ixa")!.art.prev.newer).toBe(true);
  });
});

describe("write-up of someone on record", () => {
  const ALICE = {
    id: "alice", name: "Alice", aliases: ["Alys"], species: "scaled folk", look: "Scaled skin, a tail and sharp fangs", rank: "villager", role: "Fisherman of Narkoc",
    faction: "march", home: 119, facts: ["Fishes all night and heads home to eat around noon"], wants: ["To book Blake's cup trick for a birthday party"],
    relationships: [{ kind: "spouse", with: "drogo" }], commitments: [{ kind: "promise", text: "Lets the party sleep on the floor", from: "Alice" }],
    memory: [{ when: "session 1", text: "Found the party at Narkoc's docks" }], feelings: [{ toward: "the party", feeling: "Kind and amazed" }],
    state: "alive", links: { scribbler: ["Alice"] }, source: "seed",
  };

  it("writes the full card, keeping everything the table established, and the companion hands back the actor", async () => {
    const { data, s } = await world();
    await s.putMany([{ kind: "persons", record: { id: "drogo", name: "Drogo", rank: "villager", faction: "march", home: 119, state: "alive" } }, { kind: "persons", record: ALICE }]);
    const claude = new FakeClaude([villagerCard({ name: "Somebody Else", species: "lizardfolk", wants: ["A bigger boat"], role: "fisher" })]);
    const svc = new NemesisService(data, { claude, model: "opus" });
    const { person, actor } = (await svc.call("nemesis.writeup", { world: "testland", id: "alice" })) as any;
    const prompt = claude.calls[0]!.prompt;
    for (const bit of ["Write the full card of Alice, a villager of the Kingdom of March whom the table has already met.", "- Species, as the table heard it: scaled folk.", "- How they look (keep every detail; you may add more): Scaled skin, a tail and sharp fangs", "spouse of Drogo", "session 1: Found the party at Narkoc's docks", "promise: Lets the party sleep on the floor"]) expect(prompt).toContain(bit);
    expect([person.name, person.species, person.role, person.source]).toEqual(["Alice", "lizardfolk", "Fisherman of Narkoc", "seed"]);
    expect(person.wants).toEqual(["To book Blake's cup trick for a birthday party", "A bigger boat"]);
    for (const k of ["facts", "relationships", "commitments", "memory", "feelings", "links", "aliases"]) expect(person[k]).toEqual((ALICE as any)[k]);
    expect(person.static.hp).toBeGreaterThanOrEqual(10);
    expect(person.static.hp).toBeLessThanOrEqual(40);
    expect(person.notes.roleplay.lines).toHaveLength(3);
    expect(actor.name).toBe("Alice");
    expect(actor.prototypeToken.disposition).toBe(0);
    // A painted person: the portrait is the actor's picture; the map keeps the species token.
    const store = await NemesisStore.open(join(data, "worlds", "testland"), "testland");
    await store.put("persons", { ...store.get("persons", "alice")!, art: { final: "georgios-nemesis/x/alice-final.png", picked: "final" } });
    const painted = (await svc.call("nemesis.actor", { world: "testland", id: "alice" })) as any;
    expect(painted.img).toBe("georgios-nemesis/x/alice-final.png");
    expect(painted.prototypeToken.texture.src).toBe("systems/dnd5e/tokens/humanoid/Lizardfolk.webp");
    expect((await NemesisStore.open(join(data, "worlds", "testland"), "testland")).get("persons", "alice")!.static.ac).toBe(kitFor("villager").ac);
    // Someone not written up has no sheet yet, unless the GM keeps them without numbers on purpose (plot-locked).
    await store.put("persons", { id: "mairy", name: "Mairy", rank: "unranked", state: "alive", look: "A little old woman.", flags: { plotLocked: true } });
    await expect(svc.call("nemesis.actor", { world: "testland", id: "drogo" })).rejects.toThrow("Drogo has no stat block yet");
    const mairy = (await svc.call("nemesis.actor", { world: "testland", id: "mairy" })) as any;
    expect([mairy.name, mairy.items]).toEqual(["Mairy", []]);
  });

  it("keeps fixed Spheres and a set HP, and leaves plot-locked people to the GM", async () => {
    const { data, s } = await world();
    await s.putMany([
      { kind: "persons", record: { ...ALICE, relationships: [], static: undefined, dynamic: { spheres: { Life: 2 } } } },
      { kind: "persons", record: { id: "dracula", name: "Dracula", rank: "unranked", state: "alive", flags: { plotLocked: true } } },
    ]);
    const claude = new FakeClaude([villagerCard({ spheres: [{ sphere: "Matter", rating: 2 }], tricks: [{ name: "Tide Skin", sphere: "Life", size: "Personal", intensity: "Moderate", text: "Gills open.", vsMages: "Personal." }], notes: { ...villagerCard().notes, spheres: [{ sphere: "Life", uses: ["(Personal) Breathe water", "(Personal) Close a cut"] }] } })]);
    const svc = new NemesisService(data, { claude });
    const { person } = (await svc.call("nemesis.writeup", { world: "testland", id: "alice" })) as any;
    expect(person.dynamic.spheres).toEqual({ Life: 2 });
    expect(claude.calls[0]!.prompt).toContain("Their Spheres are fixed: Life 2. Use exactly these.");
    await expect(svc.call("nemesis.writeup", { world: "testland", id: "dracula" })).rejects.toThrow(/plot-locked/);
  });
});

describe("companion: cast and keepers", () => {
  it("sketches a keeper once with the sketch model, and the full card keeps the sketch", async () => {
    const { data } = await world();
    const claude = new FakeClaude([SKETCH, villagerCard()]);
    const svc = new NemesisService(data, { claude, model: "opus", sketchModel: "sonnet" });
    const req = { world: "testland", town: 119, place: "city1:alchemist", role: "alchemist", n: 0, scene: "Alchemist", kind: "commoner", name: "Ixa Holvane", species: "lizardfolk" };
    const [a, b] =(await Promise.all([svc.call("nemesis.sketch", req), svc.call("nemesis.sketch", req)])) as any[];
    expect([claude.calls.length, claude.calls[0]!.model, a.sketch.voice, b.existing]).toEqual([1, "sonnet", SKETCH.voice, false]);
    expect(claude.calls[0]!.prompt).toContain("lizardfolk anatomy");
    const k = (await svc.call("nemesis.keeper", req)) as any;
    expect(claude.calls).toHaveLength(2);
    expect(claude.calls[1]!.model).toBe("opus");
    expect(claude.calls[1]!.prompt).toContain(`- How they look (keep every detail; you may add more): ${SKETCH.look.trim()}`);
    expect(claude.calls[1]!.prompt).toContain(`- Voice: ${SKETCH.voice}`);
    expect([k.person.notes.roleplay.voice, k.person.notes.roleplay.mannerisms]).toEqual([SKETCH.voice, SKETCH.mannerisms]);
    // Once written, the sketch comes from the card, with no Claude call.
    const again = (await svc.call("nemesis.sketch", req)) as any;
    expect([again.existing, again.sketch.voice, claude.calls.length]).toEqual([true, SKETCH.voice, 2]);
  });

  it("casts a scene from the town's culture without Claude, and makes the folk actors", async () => {
    const { data } = await world();
    const svc = new NemesisService(data);
    const res = (await svc.call("nemesis.cast", { world: "testland", townName: "narkoc", place: "city1:alchemist", scene: "Alchemist", people: SHOP })) as any;
    expect(res.town).toEqual({ id: 119, name: "Narkoc" });
    expect([res.faction, res.culture]).toEqual(["march", "Yotunn"]);
    expect(res.people).toHaveLength(3);
    const actors = (await svc.call("nemesis.folkActors", { world: "testland", wants: res.people.map((p: any) => ({ culture: "Yotunn", species: p.folk.species, rank: p.rank })) })) as Record<string, any>;
    for (const p of res.people) expect(actors[p.actorKey]?.flags["georgios-nemesis"].folk).toBe(p.actorKey);
    await expect(svc.call("nemesis.cast", { world: "testland", townName: "Atlantis", place: "x", people: [] })).rejects.toThrow(/no town/);
  });

  it("writes a missing culture's folk with Claude once, then reuses it", async () => {
    const { data, dir } = await world({ folk: false });
    // The folk, then their biology; then, in the background, their fight book.
    const claude = new FakeClaude([YOTUNN, bioOf(YOTUNN), fightOf(YOTUNN)]);
    const svc = new NemesisService(data, { claude });
    await svc.call("nemesis.cast", { world: "testland", town: 119, place: "p", scene: "s", people: SHOP });
    await svc.call("nemesis.cast", { world: "testland", town: 119, place: "p", scene: "s", people: SHOP });
    expect(claude.calls.filter((c) => c.system !== FIGHT_SYSTEM)).toHaveLength(2);
    await waitFor(async () => !!(await loadFolkBook(dir))?.cultures.Yotunn?.fight);
    expect(claude.calls.filter((c) => c.system === FIGHT_SYSTEM)).toHaveLength(1);
    const folk = ((await svc.call("nemesis.folk", { world: "testland" })) as any).cultures.Yotunn;
    expect(folk.map((s: any) => s.name)).toEqual(["minotaur", "lizardfolk", "troll", "human"]);
    expect(folk[0].forms).toEqual([{ sex: "female", called: "minotaur cow" }, { sex: "male", called: "minotaur" }]);
    await expect(new NemesisService((await world({ folk: false })).data).call("nemesis.cast", { world: "testland", town: 119, place: "p", people: SHOP })).rejects.toThrow(/cannot reach Claude/);
  });

  it("writes a keeper once, with the name and species the table saw, no superior and no Boss AI seeds", async () => {
    const { data, dir } = await world();
    const claude = new FakeClaude([villagerCard()]);
    const svc = new NemesisService(data, { claude });
    const req = { world: "testland", town: 119, place: "city1:alchemist", role: "alchemist", n: 0, scene: "Alchemist", kind: "commoner", name: "Ixa Holvane", species: "lizardfolk" };
    const [a, b] = (await Promise.all([svc.call("nemesis.keeper", req), svc.call("nemesis.keeper", req)])) as any[];
    expect(claude.calls).toHaveLength(1);
    expect(b.person.id).toBe(a.person.id);
    expect(claude.calls[0]!.prompt).toContain("the alchemist of the Alchemist in Narkoc");
    expect(claude.calls[0]!.prompt).toContain("- Name: Ixa Holvane");
    expect(claude.calls[0]!.prompt).not.toContain("Rolled seeds");
    const p = a.person;
    expect([p.name, p.species, p.role, p.rank, p.faction, p.home, p.superior]).toEqual(["Ixa Holvane", "lizardfolk", "alchemist", "villager", "march", 119, undefined]);
    expect(p.post).toEqual({ town: 119, place: "city1:alchemist", role: "alchemist", n: 0, scene: "Alchemist" });
    expect(p.origin.seeds).toEqual({});
    expect(a.actor.system.attributes.hp.max).toBeGreaterThanOrEqual(10);
    expect(a.actor.system.attributes.hp.max).toBeLessThanOrEqual(40);
    const again = (await svc.call("nemesis.keeper", req)) as any;
    expect([again.existing, again.person.id, claude.calls.length]).toEqual([true, p.id, 1]);
    const cast = (await svc.call("nemesis.cast", { world: "testland", town: 119, place: "city1:alchemist", scene: "Alchemist", people: SHOP })) as any;
    expect(cast.people[0].person.id).toBe(p.id);
    const board = buildBoard(await NemesisStore.open(dir, "testland"), { source: "map-maker", realms: [], towns: [{ id: 119, name: "Narkoc", state: 2 }] });
    const march = board.factions.find((f) => f.id === "march")!;
    expect(march.townsfolk).toEqual([{ town: { id: 119, name: "Narkoc" }, people: [expect.objectContaining({ id: p.id, post: { role: "alchemist", scene: "Alchemist" } })] }]);
    expect(march.people.some((x) => x.id === p.id)).toBe(false);
    expect(cardProblems(villagerCard(), kitFor("villager"))).toEqual([]);
  });

  it("paints a keeper from the sketch while the full card is written, and hands the portrait to them", async () => {
    const { data, dir } = await world();
    // Claude answers by task, since the picture description and the card are written at the same time.
    const asked: StructuredRequest[] = [];
    const claude: ClaudeRunner = {
      structured: async (req) => {
        asked.push(req);
        if (req.system === SKETCH_SYSTEM) return structuredClone(SKETCH);
        if (req.system === KEEPER_ART_SYSTEM) return { description: "A grey-scaled lizard alchemist with a long snout behind a counter of green vials." };
        return villagerCard();
      },
    };
    let release!: () => void;
    const painted = new Promise<void>((r) => (release = r));
    const out = await mkdtemp(join(tmpdir(), "artgen-out-"));
    const drawn: string[] = [];
    const art: ArtRunner = {
      available: () => true,
      portrait: async (req) => {
        drawn.push(req.description);
        await painted;
        await writeFile(join(out, "f.png"), "FINAL");
        await writeFile(join(out, "l.png"), "LAYOUT");
        return { final: join(out, "f.png"), layout: join(out, "l.png") };
      },
    };
    const portraits = new PortraitQueue({ art, worldDir: (w) => join(data, "worlds", w) });
    const svc = new NemesisService(data, { claude, portraits, model: "opus", sketchModel: "sonnet" });
    expect(await svc.call("nemesis.warmArt", {})).toEqual({ warming: false }); // no launcher here
    const req = { world: "testland", town: 119, place: "city1:alchemist", role: "alchemist", n: 0, scene: "Alchemist", kind: "commoner", name: "Ixa Holvane", species: "lizardfolk" };
    const { sketch } = (await svc.call("nemesis.sketch", req)) as any;
    const [early, keeper] = (await Promise.all([svc.call("nemesis.keeperPortrait", { ...req, sketch }), svc.call("nemesis.keeper", { ...req, sketch })])) as any[];
    const artAsk = asked.find((a) => a.system === KEEPER_ART_SYSTEM)!;
    expect(artAsk.model).toBe("opus");
    expect(artAsk.prompt).toContain(SKETCH.look.trim());
    expect(artAsk.prompt).toContain("lizardfolk anatomy");
    // The painter got the early description before the card was done; the card's own art prompt is not used.
    expect(drawn).toEqual([early.description]);
    expect(keeper.job).toBe(early.job);
    expect(keeper.person.art.prompt).toBe(early.description);
    expect((await NemesisStore.open(dir, "testland")).get("persons", keeper.person.id)!.art.prompt).toBe(early.description);
    // Claimed while still painting: the images land in the person's folder.
    expect(portraits.get(early.job)!.person).toBe(keeper.person.id);
    release();
    for (let i = 0; i < 100 && portraits.get(early.job)!.state !== "done"; i++) await new Promise((r) => setTimeout(r, 10));
    expect(portraits.get(early.job)).toMatchObject({ state: "done", files: { final: `art/${keeper.person.id}/final.png`, layout: `art/${keeper.person.id}/layout.png` } });
    expect(existsSync(join(dir, "art", keeper.person.id, "layout.png"))).toBe(true);
    // Written: no second portrait for them.
    expect(await svc.call("nemesis.keeperPortrait", { ...req, sketch })).toEqual({ existing: true });
    expect(await new NemesisService(data, { claude }).call("nemesis.keeperPortrait", { ...req, sketch })).toEqual({ unavailable: true });
  });

  it("moves a finished portrait to the person who claims it", async () => {
    const data = await mkdtemp(join(tmpdir(), "nemesis-claim-"));
    const out = await mkdtemp(join(tmpdir(), "artgen-out-"));
    await writeFile(join(out, "f.png"), "FINAL");
    const portraits = new PortraitQueue({ art: { available: () => true, portrait: async () => ({ final: join(out, "f.png") }) }, worldDir: (w) => join(data, w) });
    const job = portraits.add("w", "pending-x", "a troll baker");
    for (let i = 0; i < 100 && job.state !== "done"; i++) await new Promise((r) => setTimeout(r, 10));
    expect(job.files).toEqual({ final: "art/pending-x/final.png" });
    await portraits.claim(job.id, "brok-the-baker");
    expect(job.files).toEqual({ final: "art/brok-the-baker/final.png" });
    expect([existsSync(join(data, "w", "art", "brok-the-baker", "final.png")), existsSync(join(data, "w", "art", "pending-x"))]).toEqual([true, false]);
  });
});

describe("biology: sexes, forms and bodies", () => {
  const BIO_YOTUNN = (): FolkCulture => ({
    ...YOTUNN,
    species: YOTUNN.species.map((s) => {
      const b = bioOf(YOTUNN).species.find((x) => x.name === s.name)!;
      return { ...s, biology: { forms: b.forms as any, origin: b.origin, lifespan: b.lifespan, limits: b.limits } };
    }),
  });

  it("brings back the same townsperson after the folk book gains biology; their name decides their form and look", () => {
    const bio = BIO_YOTUNN();
    for (let i = 0; i < 300; i++) {
      const before = pickFolk(YOTUNN, `seed-${i}`);
      const after = pickFolk(bio, `seed-${i}`);
      expect([after.name, after.species, after.manner, after.token]).toEqual([before.name, before.species, before.manner, before.token]);
      const sp = bio.species.find((s) => s.name === after.species)!;
      const form = sp.biology!.forms.find((f) => f.given.includes(after.name.split(" ")[0]!))!;
      expect([after.sex, form.looks.includes(after.look)]).toEqual([form.sex, true]);
    }
  });

  it("keeps the myths, and every name in exactly one form", () => {
    const harpies: FolkCulture = { manners: [], species: [species("harpy", 50, "monstrosity/Harpy"), species("minotaur", 50, "monstrosity/Minotaur")] };
    const good = bioOf(harpies);
    expect(good.species[0]!.forms.map((f) => f.sex)).toEqual(["female"]);
    expect(biologyProblems(harpies, good as any)).toEqual([]);
    const bad = structuredClone(good) as any;
    const h = bad.species[0].forms[0];
    bad.species[0].forms = [{ ...h, given: h.given.slice(0, 10) }, { ...h, sex: "male", given: h.given.slice(10, 20) }];
    bad.species[1].forms[1].given.push(bad.species[1].forms[0].given[0], "Zzyzx");
    const errs = biologyProblems(harpies, bad);
    expect(errs).toContain("harpy: the myths make them female only: one female form");
    expect(errs.some((e) => e.startsWith("harpy: sort these names into a form too: "))).toBe(true);
    expect(errs.some((e) => e.startsWith("minotaur: these names are in both forms"))).toBe(true);
    expect(errs).toContain("minotaur: use only the names given; not in the list: Zzyzx");
    expect([mythSex("Harpies"), mythSex("satyr"), mythSex("minotaur")]).toEqual(["female", "male", undefined]);
  });

  it("writes a culture's biology with Claude, checked, and adds it to the folk", async () => {
    const claude = new FakeClaude([{ species: [] }, bioOf(YOTUNN)]);
    const out = await writeBiology({ claude, culture: "Yotunn", folk: YOTUNN });
    expect(claude.calls).toHaveLength(2);
    expect(claude.calls[1]!.prompt).toContain("Your last answer broke these rules");
    expect(out.species[0]!.biology!.forms[0]).toMatchObject({ sex: "female", called: "minotaur cow" });
    expect(out.species.map((s) => s.given)).toEqual(YOTUNN.species.map((s) => s.given));
  });

  it("tells the sketch and the card the form, and holds the card to it", () => {
    const bio = BIO_YOTUNN();
    const cow = bio.species[0]!.biology!.forms[0]!.given[0]!;
    const body = bodyOf(bio, "minotaur", { name: `${cow} Holvane` });
    expect(body).toMatchObject({ species: "minotaur", sex: "female", called: "minotaur cow", anatomy: "female minotaur body", limits: "minotaur limits" });
    expect(bodyLine(body)).toBe("a female minotaur, a minotaur cow to their folk: female minotaur body");
    expect(sketchPrompt({ name: `${cow} Holvane`, species: "minotaur", role: "alchemist", body })).toContain(`${cow} Holvane, a female minotaur, a minotaur cow to their folk: female minotaur body.`);
    expect(bodyOf(bio, "minotaur", { sex: "male" })).toMatchObject({ sex: "male", anatomy: "male minotaur body" });
    expect(bodyProblems({ species: "minotaur", sex: "female" }, bio)).toEqual([]);
    expect(bodyProblems({ species: "minotaur", sex: "none" }, bio)).toEqual(["sex: a minotaur is female or male, not none"]);
    expect(bodyProblems({ species: "harpy", sex: "male" }, bio)).toEqual(["sex: the myths make every harpy female"]);
    expect(bodyProblems({ species: "dragon", sex: "male" }, bio)).toEqual([]);
    expect(folkBodies(bio)).toContain("- minotaur (40%): female, called a minotaur cow: female minotaur body / male: male minotaur body. minotaur limits");
  });

  it("writes a keeper in the body of their form, with their sex and the culture's word on record", async () => {
    const { data, s, dir } = await world();
    const bio = BIO_YOTUNN();
    await writeFile(join(dir, "folk.json"), JSON.stringify({ cultures: { Yotunn: bio } }));
    const cow = bio.species[0]!.biology!.forms[0]!.given[0]!;
    // Claude says male; the table saw a cow's name, so she is a cow.
    const claude = new FakeClaude([villagerCard({ species: "minotaur", sex: "male" })]);
    const svc = new NemesisService(data, { claude });
    const k = (await svc.call("nemesis.keeper", { world: "testland", town: 119, place: "city1:alchemist", role: "alchemist", n: 0, scene: "Alchemist", name: `${cow} Holvane`, species: "minotaur" })) as any;
    expect(claude.calls[0]!.prompt).toContain("- Species and body: a female minotaur, a minotaur cow to their folk: female minotaur body");
    expect(claude.calls[0]!.prompt).toContain("- What their body rules out or needs: minotaur limits");
    expect([k.person.sex, k.person.form]).toEqual(["female", "minotaur cow"]);
    // Generate (no pin): the culture's forms are in the prompt, and a sex the species lacks is sent back.
    const gen = new FakeClaude([villagerCard({ name: "Brakka", species: "minotaur", sex: "none" }), villagerCard({ name: "Brakka", species: "minotaur", sex: "male" })]);
    const g = await generatePerson({ store: s, claude: gen, folk: bio, req: { faction: "march", rank: "villager" } });
    expect(gen.calls[0]!.prompt).toContain("## The folk of this culture: their forms and bodies");
    expect(gen.calls[1]!.prompt).toContain("sex: a minotaur is female or male, not none");
    expect([g.person.sex, g.person.form]).toEqual(["male", undefined]);
  });

  it("rewrites only the body lines of someone written in the wrong body", async () => {
    const rec: any = {
      id: "sronda", name: "Sronda", role: "potion maker", species: "minotaur", look: "Eight feet of brindle hide and curved horns.", personality: "Patient.",
      static: { ac: 15, attacks: [{ name: "Horns", text: "Gores like a bull clearing a gate." }] }, memory: [{ when: "s1", text: "Met the party" }],
      notes: { roleplay: { voice: "Low.", mannerisms: "Taps a hoof." } }, art: { prompt: "A bull-headed woman.", base: "A bull-headed woman.", notes: ["older"] },
    };
    expect(bodyTexts(rec).map((t) => t.path)).toEqual(["look", "personality", "static.attacks.0.name", "static.attacks.0.text", "notes.roleplay.voice", "notes.roleplay.mannerisms", "art.base"]);
    const claude = new FakeClaude([{ changes: [{ path: "look", text: "A slight cow of her kind, five feet tall." }, { path: "static.attacks.0.text", text: "Butts with her short horns." }, { path: "art.base", text: "A small cow-headed woman." }, { path: "name", text: "Hacked" }, { path: "memory.0.text", text: "Hacked" }] }]);
    const { person, changed } = await reshapePerson({ claude, rec, body: { species: "minotaur", sex: "female", called: "minotaur cow", anatomy: "cow-headed" }, note: "thin and small" });
    expect(claude.calls[0]!.prompt).toContain("Their true body: a female minotaur, a minotaur cow to their folk: cow-headed.");
    expect(claude.calls[0]!.prompt).toContain("The Game Master adds: thin and small");
    expect(changed).toEqual(["look", "static.attacks.0.text", "art.base"]);
    expect([person.name, person.memory[0].text, person.static.attacks[0].name, person.notes.roleplay.voice]).toEqual(["Sronda", "Met the party", "Horns", "Low."]);
    expect([person.look, person.static.attacks[0].text, person.art.base, person.art.prompt, person.art.notes, person.sex, person.form]).toEqual(["A slight cow of her kind, five feet tall.", "Butts with her short horns.", "A small cow-headed woman.", "A small cow-headed woman.", ["older"], "female", "minotaur cow"]);
  });
});

describe("fight book: how each kind of townsperson fights", () => {
  it("checks Claude's answer: every kind once, a power from the soldier rank up, every species", () => {
    expect(fightProblems(YOTUNN, fightOf(YOTUNN) as any)).toEqual([]);
    const bad = fightOf(YOTUNN) as any;
    bad.kinds = bad.kinds.filter((k: any) => k.kind !== "acolyte");
    delete bad.kinds.find((k: any) => k.kind === "priest").power;
    bad.kinds.find((k: any) => k.kind === "thug").abilities = ["str", "str", "dex", "wis", "cha", "int"];
    bad.species = bad.species.filter((s: any) => s.name !== "troll");
    expect(fightProblems(YOTUNN, bad)).toEqual([
      "acolyte: give this kind once (got 0)",
      "thug: list str, dex, con, int, wis and cha once each, strongest first",
      "priest: give this kind its innate power",
      "troll: give this species once (got 0)",
    ]);
  });

  it("writes it with Claude, again when it breaks the rules, and keeps powers only where the rank has them", async () => {
    const broken = { ...fightOf(YOTUNN), species: [] };
    const claude = new FakeClaude([broken, fightOf(YOTUNN, { villagerPower: true })]);
    const book = await writeFightBook({ claude, culture: "Yotunn", folk: YOTUNN });
    expect(claude.calls).toHaveLength(2);
    expect(claude.calls[0]!.system).toBe(FIGHT_SYSTEM);
    expect(claude.calls[0]!.prompt).toContain("- acolyte (villager): temple helpers");
    expect(claude.calls[0]!.prompt).toContain("- guard (guard): the watch");
    expect(claude.calls[0]!.prompt).toContain("- priest (guard, power): the priests");
    expect(claude.calls[0]!.prompt).toContain("- minotaur: minotaur anatomy");
    expect(claude.calls[1]!.prompt).toContain("## Your last answer broke these rules");
    expect(claude.calls[1]!.prompt).toContain("- minotaur: give this species once (got 0)");
    expect([book.kinds.acolyte!.power, book.kinds.guard!.power, book.kinds.priest!.power?.name, book.species.minotaur!.natural.name]).toEqual([undefined, undefined, "priest shout", "minotaur gore"]);
  });

  it("puts the kind's DC where a trait says 'their DC'", () => {
    expect(withDc("A Str save against their DC, or their DC halves it.", 16)).toBe("A Str save against DC 16, or DC 16 halves it.");
  });

  it("gives each species and kind the rank's numbers, the kind's kit and the body's weapon and trait", async () => {
    const book = await writeFightBook({ claude: new FakeClaude([fightOf(YOTUNN)]), culture: "Yotunn", folk: YOTUNN });
    const mino = YOTUNN.species[0]!;
    const human = YOTUNN.species[3]!;
    const commoner = fightStatBlock({ book, species: mino, kind: "commoner" });
    expect([commoner.hp, commoner.ac, commoner.attacksPerRound, commoner.attacks.map((a) => a.name), commoner.attacks[0]!.toHit, commoner.powers]).toEqual([30, 15, 1, ["commoner club", "minotaur gore"], 10, []]);
    expect(commoner.traits!.map((t) => [t.name, t.when])).toEqual([["commoner guard", "reaction"], ["minotaur hide", "passive"]]);
    expect(commoner.traits![0]!.text).toContain("Str save against DC 16");
    expect(fightStatBlock({ book, species: human, kind: "commoner" }).attacks.map((a) => a.name)).toEqual(["commoner club"]);
    const guard = fightStatBlock({ book, species: mino, kind: "guard" });
    expect([guard.hp, guard.ac, guard.attacksPerRound, guard.powers]).toEqual([folkHp("guard"), 16, 2, []]);
    expect(fightStatBlock({ book, species: mino, kind: "mage" }).powers.map((p) => [p.name, p.dc])).toEqual([["mage shout", 17]]);
    // An older book that gave the watch a power: the stat block leaves it out.
    const old = { ...book, kinds: { ...book.kinds, guard: { ...book.kinds.guard!, power: book.kinds.priest!.power } } };
    expect(fightStatBlock({ book: old, species: mino, kind: "guard" }).powers).toEqual([]);
    expect(guard.traits![0]!.text).toContain("DC 17");
    const a = fightActorData({ world: "testland", culture: "Yotunn", book, species: mino, kind: "acolyte" }) as any;
    expect([a.name, a.flags["georgios-nemesis"].folk, a.flags["georgios-nemesis"].kind, a.prototypeToken.actorLink]).toEqual(["Minotaur, acolyte fighter", "yotunn-minotaur-acolyte", "acolyte", false]);
    expect(a.flags["georgios-nemesis"].v).toMatch(/^[0-9a-z]+$/);
    const reaction = a.items.find((i: any) => i.name === "acolyte guard");
    const passive = a.items.find((i: any) => i.name === "minotaur hide");
    expect(Object.values(reaction.system.activities).map((x: any) => x.activation.type)).toEqual(["reaction"]);
    expect(Object.keys(passive.system.activities)).toEqual([]);
    expect(a.system.details.biography.value).toContain("<strong>Breaks:</strong> acolyte breaks");
  });

  it("casts each kind onto its own shared actor once the culture has a fight book", async () => {
    const book = await writeFightBook({ claude: new FakeClaude([fightOf(YOTUNN)]), culture: "Yotunn", folk: YOTUNN });
    const people = [{ kind: "acolyte", role: "acolyte", seed: "Ida, acolyte" }, { kind: "commoner", role: "worshipper", seed: "Odo, worshipper" }, { kind: "who knows", role: "visitor", seed: "Milo, visitor" }];
    const plain = castScene({ culture: "Yotunn", folk: YOTUNN, town: 119, place: "c:temple", scene: "Temple", people, persons: [] });
    const fought = castScene({ culture: "Yotunn", folk: { ...YOTUNN, fight: book }, town: 119, place: "c:temple", scene: "Temple", people, persons: [] });
    expect(plain.map((p) => p.actorKey)).toEqual(plain.map((p) => `yotunn-${p.folk.species}-villager`));
    expect(fought.map((p) => p.actorKey)).toEqual(fought.map((p, i) => `yotunn-${p.folk.species}-${["acolyte", "commoner", "commoner"][i]}`));
    expect(fought.map((p) => [p.kind, p.rank])).toEqual([["acolyte", "villager"], ["commoner", "villager"], ["commoner", "villager"]]);
    // The same people either way: the book changes their sheets, not who they are.
    expect(fought.map((p) => p.folk)).toEqual(plain.map((p) => p.folk));
  });

  it("companion: a cast without a fight book writes it in the background; the next cast and folkActors use it", async () => {
    const { data, dir } = await world();
    const claude = new FakeClaude([fightOf(YOTUNN)]);
    const svc = new NemesisService(data, { claude });
    const first = (await svc.call("nemesis.cast", { world: "testland", town: 119, place: "c:temple", scene: "Temple", people: SHOP })) as any;
    expect(first.fightV).toBeUndefined();
    await waitFor(async () => !!(await loadFolkBook(dir))?.cultures.Yotunn?.fight);
    const next = (await svc.call("nemesis.cast", { world: "testland", town: 119, place: "c:temple", scene: "Temple", people: SHOP })) as any;
    expect(claude.calls).toHaveLength(1);
    expect(next.fightV).toMatch(/^[0-9a-z]+$/);
    expect(next.people.map((p: any) => p.kind)).toEqual(["mage", "commoner", "commoner"]);
    const wants = next.people.map((p: any) => ({ culture: "Yotunn", species: p.folk.species, rank: p.rank, kind: p.kind }));
    const actors = (await svc.call("nemesis.folkActors", { world: "testland", wants })) as Record<string, any>;
    for (const p of next.people) expect([actors[p.actorKey]?.flags["georgios-nemesis"].kind, actors[p.actorKey]?.flags["georgios-nemesis"].v]).toEqual([p.kind, next.fightV]);
    expect(actors[next.people[0].actorKey].items.some((i: any) => i.name === "mage shout")).toBe(true);
  });
});

describe("crews: who fights at a place, and how", () => {
  const TEMPLE = [
    { seed: "Odo, worshipper", name: "Grukk Hornsby", species: "minotaur", kind: "commoner", role: "worshipper" },
    { seed: "Ida, acolyte", name: "Hesk Vane", species: "lizardfolk", kind: "acolyte", role: "acolyte" },
    { seed: "Milo, worshipper", name: "Rovald Tamm", species: "troll", kind: "commoner", role: "worshipper" },
    { seed: "priest", name: "Vinnet Thistlebeard", species: "minotaur", kind: "priest", role: "priest", person: "vinnet" },
  ];
  const VINNET = {
    id: "vinnet", name: "Vinnet Thistlebeard", species: "minotaur", rank: "soldier", faction: "march", home: 119, state: "alive",
    static: { hp: 300, ac: 18, cr: 9, size: "lg", speed: { walk: 30 }, scores: { str: 18, dex: 16, con: 16, int: 11, wis: 13, cha: 9 }, saves: ["str", "con"], attacksPerRound: 2, attacks: [{ name: "Horn Butt", kind: "melee", damageType: "piercing", toHit: 13, dice: { number: 3, die: 10, bonus: 6 } }], powers: [], resistances: [], legendary: { actions: 0, resistances: 0 }, trickDc: 19 },
  };
  const MARCH = { id: "march", name: "Kingdom of March" };

  function answer(over: Record<string, unknown> = {}) {
    return {
      name: "The Lord's Faithful", who: "The congregation of the Narkoc temple.", spark: "Anyone who lays a hand on the statue.",
      members: [
        { ref: "p0", stance: "fights", does: "Swings at the nearest hero." },
        { ref: "p1", stance: "shields", does: "Binds the wounded." },
        { ref: "p2", stance: "fights", does: "Swells into a giant." },
        { ref: "p3", stance: "fights", does: "Holds the altar steps." },
      ],
      standouts: [{
        ref: "p2", title: "the hidden mage", rank: "veteran",
        attacks: [{ name: "Pounding Fists", kind: "melee", damageType: "bludgeoning", text: "Huge fists." }, { name: "Grab", kind: "melee", damageType: "bludgeoning", text: "He pins." }],
        power: { name: "Roar", save: "wis", effect: "frighten", damageType: "none", area: "cone", text: "A roar." },
        moves: [{ name: "Swell", when: "bonus", text: "He grows huge; anyone grappled makes a Str save against their DC." }],
        trick: { name: "Bone Bloom", sphere: "Life", size: "Area", intensity: "Moderate", text: "Bones burst from the floor.", vsMages: "The floor itself rises." },
        tactic: "Grabs the strongest and pounds him.",
      }],
      opening: "The faithful crowd in.", turns: "When the priest falls they waver.", breaks: "When the giant falls.", lines: ["For the Lord!", "Out!"],
      ...over,
    };
  }

  async function crewWorld() {
    const w = await world();
    const book = await writeFightBook({ claude: new FakeClaude([fightOf(YOTUNN)]), culture: "Yotunn", folk: YOTUNN });
    await writeFile(join(w.dir, "folk.json"), JSON.stringify({ cultures: { Yotunn: { ...YOTUNN, fight: book } } }));
    await w.s.put("persons", VINNET as any);
    return { ...w, book, folk: { ...YOTUNN, fight: book } };
  }

  it("checks Claude's crew: everyone gets a stance, standouts are members and never written people, tricks fit the rank", async () => {
    const { folk } = await crewWorld();
    const input = { mode: "here" as const, place: "c:temple", culture: "Yotunn", folk, people: TEMPLE, persons: [VINNET as any] };
    expect(crewProblems(input, answer() as any)).toEqual([]);
    const bad = answer({ members: [...answer().members.filter((m: any) => m.ref !== "p1"), { ref: "p9", stance: "fights", does: "x" }] }) as any;
    bad.standouts.push({ ...bad.standouts[0], ref: "p3" });
    bad.standouts[0].rank = "soldier";
    expect(crewProblems(input, bad)).toEqual([
      "give these people a stance too: p1",
      "these refs are not among the people listed: p9",
      "standout p2: a soldier's working is Personal at most",
      "standout p3 is a written person; they fight from their own card",
    ]);
  });

  it("adds up the numbers: kits from the fight book, the standout's rank, the written person's card", async () => {
    const { folk } = await crewWorld();
    const input = { mode: "here" as const, place: "c:temple", scene: "Narkoc: Temple (Furniture)", town: { id: 119, name: "Narkoc" }, faction: MARCH as any, culture: "Yotunn", folk, people: TEMPLE, persons: [VINNET as any] };
    const villager = { ...answer().standouts[0], rank: "villager", trick: undefined };
    const claude = new FakeClaude([answer({ members: [] }), answer({ standouts: [villager] })]);
    const crew = await writeCrew({ claude, input, world: "testland", id: hereId("c:temple") });
    expect(claude.calls).toHaveLength(2);
    expect(claude.calls[0]!.system).toBe(CREW_SYSTEM);
    expect(claude.calls[0]!.prompt).toContain("The place: Temple in Narkoc, held by the Kingdom of March.");
    expect(claude.calls[0]!.prompt).toContain('- p0: Grukk Hornsby, minotaur, worshipper; "commoner fighter" (commoner): commoner club; reaction commoner guard; minotaur gore; passive minotaur hide');
    expect(claude.calls[0]!.prompt).toContain("- p3: Vinnet Thistlebeard, minotaur, priest (written, soldier): Horn Butt");
    expect(claude.calls[1]!.prompt).toContain("give these people a stance too: p0, p1, p2, p3");
    // Standouts first, then by stance (fights before shields).
    expect(crew.members.map((m) => m.ref)).toEqual(["p2", "p0", "p3", "p1"]);
    const [rovald, grukk, vinnet, hesk] = crew.members;
    // A villager has no innate power: Claude's is dropped.
    expect([rovald!.standout?.title, rovald!.rank, rovald!.stat.ac, rovald!.stat.power]).toEqual(["the hidden mage", "villager", 15, undefined]);
    expect([grukk!.stat.ac, grukk!.stat.hp, grukk!.stat.toHit, grukk!.stat.attacks.map((a) => a.name), grukk!.actorKey]).toEqual([15, 30, 10, ["commoner club", "minotaur gore"], "yotunn-minotaur-commoner"]);
    expect(grukk!.stat.perRound).toBe(Math.max(...grukk!.stat.attacks.map((a) => a.avg)));
    expect([vinnet!.stat.hp, vinnet!.stat.ac, vinnet!.stat.perRound, vinnet!.actorKey]).toEqual([300, 18, 44, undefined]);
    expect([hesk!.stance, hesk!.stat.traits.map((t) => t.name)]).toEqual(["shields", ["acolyte guard", "lizardfolk hide"]]);
    expect(crew.total).toBe(rovald!.stat.perRound + grukk!.stat.perRound + vinnet!.stat.perRound + hesk!.stat.perRound);
  });

  it("gives a veteran standout their rank's numbers, their power, moves with the DC, and their trick's line", async () => {
    const { folk } = await crewWorld();
    const input = { mode: "here" as const, place: "c:temple", culture: "Yotunn", folk, people: TEMPLE, persons: [VINNET as any] };
    const crew = await writeCrew({ claude: new FakeClaude([answer()]), input, world: "testland", id: "here-c-temple" });
    const r = crew.members[0]!;
    expect([r.rank, r.stat.ac, r.stat.attacksPerRound, r.stat.power?.name, r.stat.power?.dc, r.stat.trick?.line]).toEqual(["veteran", 20, 2, "Roar", 22, 13]);
    expect(r.stat.hp).toBeGreaterThanOrEqual(kitFor("veteran").hp[0]);
    expect(r.stat.traits[0]!.text).toContain("against DC 22");
    expect(r.stat.trick?.guide).toContain("(15% of the caster's hit)");
    const a = standoutActor(crew, "p2") as any;
    expect([a.name, a.prototypeToken.actorLink, a.flags["georgios-nemesis"].crew, a.flags["georgios-nemesis"].ref, a.prototypeToken.texture.src]).toEqual(["Rovald Tamm", true, "here-c-temple", "p2", "systems/dnd5e/tokens/giant/Troll.webp"]);
    expect(a.items.map((i: any) => i.name)).toEqual(expect.arrayContaining(["Multiattack", "Pounding Fists", "Grab", "Roar", "Swell", "Bone Bloom (Life Moderate Area)", "Dynamic Magic"]));
  });

  it("writes walk-ins: kind and species from the lists, names and tokens from the folk book, the same each time", async () => {
    const { folk } = await crewWorld();
    const input = { mode: "arrive" as const, place: "c:temple", culture: "Yotunn", folk, people: [], persons: [], count: 2, note: "the watch comes running" };
    const walk = (refs: string[], over: Record<string, unknown> = {}) => answer({ members: refs.map((ref, n) => ({ ref, kind: n ? "guard" : "veteran", species: n ? "troll" : "Minotaur", stance: "fights", does: "Charges." })), standouts: [], ...over });
    expect(crewProblems(input, walk(["n1", "p2", "n3"]) as any)).toEqual(["write exactly 2 walk-ins (got 3)", 'walk-in ref "p2" must be n1, n2, ...']);
    const odd = walk([], { members: [{ ref: "n1", kind: "pirate", species: "dragon", stance: "fights", does: "x" }, { ref: "n2", kind: "guard", species: "troll", stance: "fights", does: "x" }] });
    expect(crewProblems(input, odd as any)).toEqual(["n1: give a kind from the list", 'n1: species "dragon" is not one of the species given']);
    const claude = new FakeClaude([walk(["n1", "n2"])]);
    const crew = await writeCrew({ claude, input, world: "testland", id: "arrive-x" });
    expect(claude.calls[0]!.prompt).toContain("Write 2 people who come into this place.");
    expect(claude.calls[0]!.prompt).toContain("The GM's note: the watch comes running");
    expect(claude.calls[0]!.prompt).toContain('- "guard fighter" (guard): guard club; reaction guard guard');
    expect(crew.members.map((m) => [m.species, m.kind, m.rank, m.role, m.actorKey])).toEqual([["minotaur", "veteran", "veteran", "veteran fighter", "yotunn-minotaur-veteran"], ["troll", "guard", "guard", "guard fighter", "yotunn-troll-guard"]]);
    expect(crew.members[0]!.name).toBe(pickFolkOf(folk, "minotaur", "arrive-x|n1").name);
    expect(crew.members[1]!.token).toBe("systems/dnd5e/tokens/giant/Troll.webp");
    // Never the name of someone on record (nor their first name), nor of anyone already here.
    const taken = pickFolkOf(folk, "minotaur", "arrive-x|n1").name;
    const here = pickFolkOf(folk, "troll", "arrive-x|n2").name;
    const again = await writeCrew({
      claude: new FakeClaude([walk(["n1", "n2"])]), world: "testland", id: "arrive-x",
      input: { ...input, persons: [{ id: "known", name: `${taken.split(" ")[0]} of Elsewhere` } as any], people: [{ seed: "s", name: here, species: "troll", kind: "commoner", role: "patron" }] },
    });
    expect(again.members[0]!.name.split(" ")[0]).not.toBe(taken.split(" ")[0]);
    expect(again.members[1]!.name).not.toBe(here);
  });

  it("puts the DC into a power's text where Claude wrote 'against their DC'", async () => {
    const { folk } = await crewWorld();
    const input = { mode: "here" as const, place: "c:temple", culture: "Yotunn", folk, people: TEMPLE, persons: [VINNET as any] };
    const loud = answer();
    (loud.standouts[0] as any).power.text = "Anyone in the cone who fails against their DC is frightened.";
    const crew = await writeCrew({ claude: new FakeClaude([loud]), input, world: "testland", id: "here-c-temple" });
    expect(crew.members[0]!.stat.power?.text).toBe("Anyone in the cone who fails against DC 22 is frightened.");
  });

  it("companion: keeps a place's crew while its people are the same, writes it anew when they change or the GM asks", async () => {
    const { data, dir } = await crewWorld();
    const claude = new FakeClaude([answer()]);
    const svc = new NemesisService(data, { claude });
    const req = { world: "testland", mode: "here", townName: "Narkoc", place: "c:temple", scene: "Narkoc: Temple (Furniture)", people: TEMPLE };
    const first = (await svc.call("nemesis.crew", req)) as any;
    expect([first.existing, first.crew.id, first.crew.faction, first.crew.culture, Object.keys(first.actors)]).toEqual([false, "here-c-temple", "march", "Yotunn", ["p2"]]);
    expect(first.folk.map((w: any) => w.key).sort()).toEqual(["yotunn-lizardfolk-acolyte", "yotunn-minotaur-commoner"]);
    expect(first.fightV).toMatch(/^[0-9a-z]+$/);
    const kept = (await svc.call("nemesis.crew", { ...req, people: [...TEMPLE.slice(0, 2), { seed: "Newcomer", name: "Kib", species: "kobold", kind: "commoner", role: "worshipper" }] })) as any;
    expect([kept.existing, claude.calls.length]).toEqual([true, 1]);
    // Most of the people changed: the crew is theirs no more.
    const thief = (seed: string) => ({ seed, name: seed.toUpperCase(), species: "troll", kind: "thug", role: "thief" });
    await svc.call("nemesis.crew", { ...req, people: [thief("a"), thief("b"), thief("c"), TEMPLE[0]] });
    expect(claude.calls).toHaveLength(2);
    await svc.call("nemesis.crew", { ...req, again: true });
    expect(claude.calls).toHaveLength(3);
    const got = (await svc.call("nemesis.crewGet", { world: "testland", place: "c:temple" })) as any;
    expect([got.crew.id, got.existing, (await loadCrews(dir)).length]).toEqual(["here-c-temple", true, 1]);
    await expect(svc.call("nemesis.crew", { world: "testland", mode: "arrive", place: "c:x", people: [] })).rejects.toThrow(/pick a faction/);
  });
});
