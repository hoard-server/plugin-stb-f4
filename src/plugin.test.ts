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

test("a video keeps its id while its playlist's address changes", async () => {
  let asked = 0;
  const site = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) =>
      new URL(request.url).pathname === "/api/play/0b1c"
        ? Response.json({ src: `/hls/${++asked}/list.m3u8`, title: "A film" })
        : new Response('<div data-api="/api/play/0b1c"></div>', {
            headers: { "content-type": "text/html" },
          }),
  });
  const params = { url: `${site.url.origin}/e/1`, referer: null, userAgent: null, cookies: [] };
  const line = (id: number) =>
    `${JSON.stringify({ jsonrpc: "2.0", id, method: "resolve", params })}\n`;
  const plugin = Bun.spawn([process.execPath, PLUGIN], {
    stdin: new Blob([line(1), line(2)]),
    stdout: "pipe",
  });
  const answers = (await new Response(plugin.stdout).text())
    .trim()
    .split("\n")
    .map((text) => JSON.parse(text).result);
  await site.stop(true);
  expect(answers).toMatchObject([
    { id: "/api/play/0b1c", url: `${site.url.origin}/hls/1/list.m3u8`, title: "A film" },
    { id: "/api/play/0b1c", url: `${site.url.origin}/hls/2/list.m3u8`, title: "A film" },
  ]);
});
