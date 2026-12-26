/**
 * The STB F4 plugin: resolves an F4 player page (f4splay.vip / f4stream.com) to
 * the HLS playlist its player plays, with the headers the stream host requires.
 *
 * How F4 works: the embed page carries a player div with `data-api` pointing at
 * `/api/play/{uuid}`. Calling that API with `Accept: application/json` returns
 * `{ url, src, type, expires_in }`; `src` is the direct playlist. The stream
 * host answers 403 without an `Origin` header, so the plugin returns one.
 */

// The build puts these values inside plugin.js, so it knows its own manifest wherever it runs.
import { hoard, version } from "../package.json";

/** The API path the embed page points at, e.g. `/api/play/{uuid}`. */
const API_PATH = /data-api="([^"]+)"/;

/** Reads the `data-api` value from an embed page's HTML. */
const apiPathOf = (html: string): string | null => {
  const match = API_PATH.exec(html);
  return match === null ? null : (match[1] ?? null);
};

/**
 * The site to name as the one that shows the player. The guard refuses the
 * player's own origin and accepts any other, so a player's address that was
 * pasted or opened by itself names a neutral site.
 */
const embedderOf = (referer: string | null, embedOrigin: string): string =>
  referer === null || URL.parse(referer)?.origin === embedOrigin ? "https://example.com/" : referer;

/** Builds the `/api/play` URL with the analytics params the player sends. */
const playUrl = (apiPath: string, embedOrigin: string, referer: string | null): string => {
  const base = apiPath.startsWith("http") ? apiPath : `${embedOrigin}${apiPath}`;
  const url = new URL(base);
  url.searchParams.set("ab", "0");
  url.searchParams.set("ad", "1");
  url.searchParams.set("r", embedderOf(referer, embedOrigin));
  return url.href;
};

/** Resolves one F4 address to its playlist and headers. */
const resolve = async (params: {
  url: string;
  referer: string | null;
  userAgent: string | null;
}): Promise<{
  url: string;
  headers: Record<string, string>;
  /** The video's own id, so Hoard goes on with a stopped download only for the same video. */
  id: string;
  title: string | null;
  kind: "file" | "hls" | "dash";
}> => {
  const embed = new URL(params.url);
  const embedOrigin = embed.origin;
  const headers: Record<string, string> = {
    "User-Agent":
      params.userAgent ??
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "text/html,application/json;q=0.9,*/*;q=0.8",
  };
  if (params.referer !== null) headers["Referer"] = params.referer;

  // Fetch the embed page to read its data-api.
  const page = await fetch(embed.href, { headers });
  if (!page.ok) throw new Error(`F4 embed page answered ${page.status}`);
  const html = await page.text();
  const apiPath = apiPathOf(html);
  if (apiPath === null) throw new Error("F4 embed page has no data-api");

  // Call the play API for the stream. The guard refuses a request that does not
  // look like an official embed: it wants the player's own Origin and Referer,
  // and the embedding site as `r`.
  const play = await fetch(playUrl(apiPath, embedOrigin, params.referer), {
    headers: {
      ...headers,
      Accept: "application/json",
      Origin: embedOrigin,
      Referer: embed.href,
    },
  });
  if (!play.ok) throw new Error(`F4 play API answered ${play.status}`);
  const data = (await play.json()) as { url?: string; src?: string; type?: string; title?: string };
  const src = data.src ?? data.url;
  if (src === undefined || src === "") throw new Error("F4 API returned no stream");

  const streamUrl = src.startsWith("http") ? src : `${embedOrigin}${src}`;
  return {
    url: streamUrl,
    headers: {
      Origin: embedOrigin,
      Referer: embed.href,
    },
    // The API path ends with the video's UUID; the playlist's address may change each time.
    id: new URL(apiPath, embedOrigin).pathname,
    title: data.title ?? null,
    // F4 resolves to an HLS playlist; yt-dlp handles it.
    kind: "hls",
  };
};

/** The plugin's entry: reads one request line from stdin, writes one result line. */
const main = async (): Promise<void> => {
  const decoder = new TextDecoder();
  let buffer = "";

  const send = (message: unknown): void => {
    process.stdout.write(JSON.stringify(message) + "\n");
  };

  const handleLine = async (text: string): Promise<void> => {
    if (text === "") return;
    let request: { id?: number; method?: string; params?: unknown };
    try {
      request = JSON.parse(text);
    } catch {
      return;
    }
    if (request.method === "info") {
      send({
        jsonrpc: "2.0",
        id: request.id,
        result: { ...hoard, version },
      });
      return;
    }
    if (request.method === "resolve") {
      try {
        const params = request.params as {
          url: string;
          referer: string | null;
          userAgent: string | null;
        };
        const resolved = await resolve(params);
        send({ jsonrpc: "2.0", id: request.id, result: resolved });
      } catch (error) {
        send({
          jsonrpc: "2.0",
          id: request.id,
          error: {
            code: -32000,
            message: error instanceof Error ? error.message : String(error),
          },
        });
      }
    }
  };

  // Read stdin line by line; Bun and Node both expose it as an async iterable.
  for await (const chunk of process.stdin) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      await handleLine(line.trim());
    }
  }
};

main().catch((error) => {
  process.stderr.write(String(error instanceof Error ? error.message : error) + "\n");
  process.exit(1);
});
