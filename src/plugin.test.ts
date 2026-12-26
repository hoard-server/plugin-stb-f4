/** Checks the built plugin.js, the file that is released, not the source. Run `bun run build` first. */
import { expect, test } from "bun:test";

import manifest from "../package.json";

const PLUGIN = new URL("../plugin.js", import.meta.url).pathname;

test("the built plugin answers with the manifest it was released with", async () => {
  const plugin = Bun.spawn([process.execPath, PLUGIN], {
    stdin: new Blob([`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "info", params: {} })}\n`]),
    stdout: "pipe",
  });
  const answer: unknown = JSON.parse(await new Response(plugin.stdout).text());
  expect(answer).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: { ...manifest.hoard, version: manifest.version },
  });
  expect(await plugin.exited).toBe(0);
});
