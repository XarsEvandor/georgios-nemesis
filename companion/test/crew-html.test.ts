import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** The module's English strings, formatted the way Foundry's i18n does. */
const EN = JSON.parse(readFileSync(join(__dirname, "../../module/lang/en.json"), "utf8")).GN;
const t = (key: string, data?: Record<string, unknown>) => {
  const s = key.split(".").reduce((o: any, k) => o?.[k], EN);
  if (typeof s !== "string") throw new Error(`no string GN.${key}`);
  return data ? s.replace(/\{(\w+)\}/g, (_, k) => String(data[k] ?? `{${k}}`)) : s;
};

const stat = (o: Record<string, unknown> = {}) => ({
  ac: 15, hp: 400, toHit: 10, dc: 16, attacksPerRound: 1, perRound: 20,
  attacks: [{ name: "Peat Spade", kind: "melee", type: "bludgeoning", avg: 20, dice: "2d10 + 9" }],
  traits: [{ name: "Shoulder to Shoulder", when: "passive", text: "They can't be shoved." }],
  ...o,
});

const CREW = {
  id: "here-c-temple", world: "w", mode: "here", place: "c:temple", culture: "Yotunn", made: "", name: "The Lord's Faithful",
  who: "The congregation <of> the temple.", spark: "Touching the statue.", opening: "They crowd in.", turns: "They waver when the priest falls.", breaks: "When the giant falls.",
  lines: ["For the Lord!"], total: 3020, standouts: [], note: "the faithful defend the priestess",
  members: [
    {
      ref: "p2", seed: "s2", name: "Rovald Tamm", species: "troll", kind: "commoner", called: "hill rabble", role: "worshipper", rank: "veteran", stance: "fights", does: "Swells into a giant.",
      standout: { title: "the hidden mage", tactic: "Grabs the strongest." },
      stat: stat({ ac: 20, hp: 2750, toHit: 16, dc: 22, attacksPerRound: 2, perRound: 3000, power: { name: "Roar", save: "wis", dc: 22, effect: "frighten", area: "cone", recharge: 6, text: "A roar." }, trick: { name: "Bone Bloom", sphere: "Life", size: "Area", intensity: "Moderate", text: "Bones burst.", line: 13, guide: "Each creature caught takes..." } }),
    },
    { ref: "p0", seed: "s0", name: "Grukk Hornsby", species: "minotaur", kind: "commoner", called: "hill rabble", role: "worshipper", rank: "villager", stance: "fights", does: "Swings.", stat: stat() },
    { ref: "p4", seed: "s4", name: "Mavra", species: "minotaur", kind: "commoner", called: "hill rabble", role: "worshipper", rank: "villager", stance: "flees", does: "Runs.", stat: stat() },
    { ref: "p3", seed: "s3", name: "Vinnet Thistlebeard", species: "goatfolk", kind: "priest", role: "priest", rank: "soldier", person: "vinnet", stance: "shields", does: "Holds the steps.", stat: stat({ hp: 300, ac: 18 }) },
  ],
};

describe("crew page", () => {
  it("shows the sum, how it goes, the standouts in full, everyone's numbers and each shared kit once", async () => {
    // @ts-expect-error plain JS module without types
    const { crewHtml, statText } = await import("../../module/scripts/crew-html.js");
    const html: string = crewHtml(CREW, t);
    expect(html).toContain("The congregation &lt;of&gt; the temple.");
    expect(html).toContain("3 of 4 fight. Together about 3,020 damage a round if every attack hits (1,510 if half do).");
    expect(html).toContain("<h3>Rovald Tamm, the hidden mage</h3><p><em>troll, veteran.</em> Grabs the strongest.</p>");
    expect(html).toContain("<li><strong>Roar</strong> (WIS save DC 22, cone, recharge 6): frighten. A roar.</li>");
    expect(html).toContain("<strong>Bone Bloom</strong> (Life, Moderate Area: succeeds on 13+ on a d20)");
    expect(html).toContain("<td>fights</td><td>15</td><td>400</td><td>+10</td><td>20</td><td>Swings.</td>");
    expect(html).toContain("goatfolk, priest (their own card)");
    // The two minotaur worshippers share one kit; the standout and the written priest have none there.
    const kits = html.slice(html.indexOf("Their kits"));
    expect(kits.match(/<h3>/g)).toHaveLength(1);
    expect(kits).toContain("<h3>hill rabble (commoner), minotaur</h3><p><small>Grukk Hornsby, Mavra</small></p>");
    expect(kits).toContain("<li><strong>Shoulder to Shoulder</strong>: They can&#39;t be shoved.</li>");
    expect(html).toContain("Written from the GM&#39;s note: the faithful defend the priestess");
    expect(statText(stat(), t)).toBe("AC 15 · HP 400 · +10 to hit · 1 attack(s) a round, about 20 damage · DC 16");
    expect(html).not.toMatch(/[–—]/);
  });
});
