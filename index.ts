/**
 * The STB F4 plugin: resolves an F4 player page (f4splay.vip / f4stream.com) to
 * the HLS playlist its player plays, with the headers the stream host requires.
 *
 * How F4 works: the embed page carries a player div with `data-api` pointing at
 * `/api/play/{uuid}`. Calling that API with `Accept: application/json` returns
 * `{ url, src, type, expires_in }`; `src` is the direct playlist. The stream
 * host answers 403 without an `Origin` header, so the plugin returns one.
 */

/** The API path the embed page points at, e.g. `/api/play/{uuid}`. */
const API_PATH = /data-api="([^"]+)"/;

/** Reads the `data-api` value from an embed page's HTML. */
const apiPathOf = (html: string): string | null => {
  const match = API_PATH.exec(html);
  return match === null ? null : (match[1] ?? null);
};

/** Builds the `/api/play` URL with the analytics params the player sends. */
const playUrl = (apiPath: string, embedOrigin: string): string => {
  const base = apiPath.startsWith("http") ? apiPath : `${embedOrigin}${apiPath}`;
  const url = new URL(base);
  url.searchParams.set("ab", "0");
  url.searchParams.set("ad", "1");
  url.searchParams.set("r", embedOrigin);
  return url.href;
};

/** Resolves one F4 address to its playlist and headers. */
const resolve = async (params: {
  url: string;
  referer: string | null;
  userAgent: string | null;
}): Promise<{ url: string; headers: Record<string, string>; title: string | null }> => {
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

  // Call the play API for the stream.
  const play = await fetch(playUrl(apiPath, embedOrigin), {
    ...headers,
    Accept: "application/json",
    Origin: embedOrigin,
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
    title: data.title ?? null,
  };
};

/** The plugin's entry: reads one request line from stdin, writes one result line. */
const main = async (): Promise<void> => {
  const reader = Bun.stdin.stream().getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const send = (message: unknown): void => {
    process.stdout.write(JSON.stringify(message) + "\n");
  };

  for await (const chunk of reader) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const text = line.trim();
      if (text === "") continue;
      let request: { id?: number; method?: string; params?: unknown };
      try {
        request = JSON.parse(text);
      } catch {
        continue;
      }
      if (request.method === "info") {
        send({
          jsonrpc: "2.0",
          id: request.id,
          result: { id: "stb-f4", name: "STB F4 (f4splay / f4stream)", version: "1.0.0" },
        });
        continue;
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
    }
  }
};

main().catch((error) => {
  process.stderr.write(String(error instanceof Error ? error.message : error) + "\n");
  process.exit(1);
});