import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyRules, correctRecord, parseRules } from "../src/correct";
import { NemesisService } from "../src/service";
import { NemesisStore } from "../src/store";

describe("corrections from the GM", () => {
  it("replaces a name as a whole word, in its case or in capitals, and an exact phrase (as the Scribbler does)", () => {
    const alys = parseRules([{ from: "Alys", to: "Alice" }], []);
    expect(applyRules("Alys met ALYS at Alys's door; the alyssum by Alyssa's house.", alys)).toEqual({ text: "Alice met ALICE at Alice's door; the alyssum by Alyssa's house.", count: 3 });
    expect(applyRules("Will will come.", parseRules([{ from: "Will", to: "Wil" }], [])).text).toBe("Wil will come.");
    expect(applyRules("Gerhardt and Gérard", parseRules([{ from: "Gerhardt", to: "Gérard" }], [])).text).toBe("Gérard and Gérard");
    expect(applyRules("We met Drogo, a fisherman. drogo, a fisherman", parseRules([], [{ before: "Drogo, a fisherman", after: "Drogo, the cook" }]))).toEqual({ text: "We met Drogo, the cook. drogo, a fisherman", count: 1 });
    expect(() => parseRules([{ from: "Alys", to: "Alys" }], [{ before: "", after: "x" }])).toThrow(/needs a name/);
  });

  it("corrects a record's text and leaves ids, Foundry links and art alone", () => {
    const rec: any = {
      id: "alys", name: "Alys", aliases: ["Alice", "the fisher"], look: "Alys has green scales.", links: { actor: "Actor.Alys", journal: "JournalEntry.x", scribbler: ["Alys"] },
      art: { final: "georgios-nemesis/Alys-final.png" }, memory: [{ when: "Session 1", text: "Alys let the party sleep on her floor." }], relationships: [{ kind: "spouse", with: "drogo" }],
    };
    const { record, changes } = correctRecord(rec, parseRules([{ from: "Alys", to: "Alice" }], []));
    // The alias "Alice" is dropped, being the name now; ids, Foundry links and art paths stay.
    expect(changes.map((c) => c.path)).toEqual(["name", "look", "links.scribbler.0", "memory.0.text"]);
    expect([record.id, record.name, record.aliases, record.links, record.art.final]).toEqual(["alys", "Alice", ["the fisher"], { actor: "Actor.Alys", journal: "JournalEntry.x", scribbler: ["Alice"] }, "georgios-nemesis/Alys-final.png"]);
    expect(record.memory[0].text).toBe("Alice let the party sleep on her floor.");
  });

  it("previews, applies only what the GM ticked, and restores for undo", async () => {
    const data = await mkdtemp(join(tmpdir(), "nemesis-correct-"));
    const dir = join(data, "worlds", "testland");
    const s = await NemesisStore.open(dir, "testland");
    await s.putMany([
      { kind: "factions", record: { id: "march", name: "Kingdom of March", kind: "realm", summary: "Alys sells fish to the March." } },
      { kind: "persons", record: { id: "alys", name: "Alys", faction: "march", state: "alive", facts: ["Alys fishes all night"] } },
      { kind: "persons", record: { id: "drogo", name: "Drogo", faction: "march", state: "alive", facts: ["Married to Alys"] } },
    ]);
    await s.saveMeta({ title: "Testland" });
    const svc = new NemesisService(data);
    const req = { world: "testland", names: [{ from: "Alys", to: "Alice" }] };
    const prev = (await svc.call("nemesis.correct", req)) as any;
    expect(prev.records.map((r: any) => `${r.kind}:${r.id}:${r.name}`)).toEqual(["persons:alys:Alice", "persons:drogo:Drogo", "factions:march:Kingdom of March"]);
    expect(prev.undo).toBeUndefined();
    expect((await NemesisStore.open(dir, "testland")).get("persons", "alys")!.name).toBe("Alys");
    const done = (await svc.call("nemesis.correct", { ...req, apply: true, only: ["persons:alys", "persons:drogo"] })) as any;
    let now = await NemesisStore.open(dir, "testland");
    expect([now.get("persons", "alys")!.name, now.get("persons", "drogo")!.facts, now.get("factions", "march")!.summary]).toEqual(["Alice", ["Married to Alice"], "Alys sells fish to the March."]);
    expect(done.undo.map((u: any) => u.record.name)).toEqual(["Alys", "Drogo"]);
    expect(await svc.call("nemesis.restore", { world: "testland", records: done.undo })).toEqual({ restored: 2 });
    now = await NemesisStore.open(dir, "testland");
    expect([now.get("persons", "alys")!.name, now.get("persons", "drogo")!.facts]).toEqual(["Alys", ["Married to Alys"]]);
  });
});
