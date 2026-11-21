import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ArtRunner } from "../src/art";
import { PortraitQueue } from "../src/portraits";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await sleep(5);
  expect(ok()).toBe(true);
};

async function setup() {
  const data = await mkdtemp(join(tmpdir(), "nemesis-free-"));
  const png = join(data, "f.png");
  await writeFile(png, "png");
  const art: ArtRunner = { available: () => true, portrait: async () => ({ final: png }) };
  const calls: { url: string; body: unknown }[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response("{}", { status: 200 });
  }) as typeof globalThis.fetch;
  return { data, art, calls, fetch };
}

describe("the art server's memory", () => {
  it("asks ComfyUI to unload its models once the batch is over, not between a batch's portraits", async () => {
    const { data, art, calls, fetch } = await setup();
    const q = new PortraitQueue({ art, worldDir: (w) => join(data, "worlds", w), comfy: "http://comfy.test", freeAfterMs: 150, fetch });
    const a = q.add("w", "a", "one");
    const b = q.add("w", "b", "two");
    await until(() => a.state === "done" && b.state === "done");
    await sleep(80);
    expect(calls).toEqual([]); // a's end did not free: b was queued; b's end waits for the quiet time
    const c = q.add("w", "c", "three"); // another portrait inside the quiet time: no free yet
    await until(() => c.state === "done");
    await sleep(80);
    expect(calls).toEqual([]);
    await sleep(150);
    expect(calls).toEqual([{ url: "http://comfy.test/free", body: { unload_models: true, free_memory: true } }]);
    await sleep(200);
    expect(calls.length).toBe(1); // once per batch
  });

  it("frees after a failed portrait too, and never without an art server address", async () => {
    const { data, calls, fetch } = await setup();
    const failing: ArtRunner = { available: () => true, portrait: async () => Promise.reject(new Error("no")) };
    const q = new PortraitQueue({ art: failing, worldDir: (w) => join(data, "worlds", w), comfy: "http://comfy.test", freeAfterMs: 20, fetch });
    const a = q.add("w", "a", "one");
    await until(() => a.state === "failed");
    await sleep(80);
    expect(calls.length).toBe(1);

    const quiet = new PortraitQueue({ art: failing, worldDir: (w) => join(data, "worlds", w), freeAfterMs: 20, fetch });
    const b = quiet.add("w", "b", "two");
    await until(() => b.state === "failed");
    await sleep(80);
    expect(calls.length).toBe(1);
  });
});
