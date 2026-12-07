import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CloudStore } from "./cloud-store";
import { DEFAULT_SDK_URL, enrichPlayHtml } from "./enrich";
import { gameIdFromSlug, gameVersionIdFromSlug } from "./ids";
import { MatchRuntime } from "./runtime";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".wasm": "application/wasm",
  ".map": "application/json",
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");
const farmRoot = path.resolve(pkgRoot, "../..");
const gamesRoot = path.resolve(
  process.env.LOCAL_GAMES_ROOT?.trim() || path.join(farmRoot, "games"),
);
const publicDir = path.join(pkgRoot, "public");
const PORT = Number(process.env.LOCAL_PORT || process.env.PORT || 4444);
const INTERNAL_SECRET =
  process.env.MATCH_RUNTIME_INTERNAL_SECRET || "dev-match-internal";
const PUBLIC_URL = (
  process.env.MATCH_RUNTIME_PUBLIC_URL || `http://localhost:${PORT}`
).replace(/\/$/, "");
const dataDir = path.join(farmRoot, ".emulator-data");
const SDK_URL = (process.env.DVOR_SDK_URL?.trim() || DEFAULT_SDK_URL).replace(
  /\s+/g,
  "",
);

const cloud = new CloudStore(dataDir);
const runtime = new MatchRuntime({
  gamesRoot,
  publicUrl: PUBLIC_URL,
  mainApiBase: `${PUBLIC_URL}/api`,
  internalSecret: INTERNAL_SECRET,
});

function listGames(): string[] {
  if (!existsSync(gamesRoot)) return [];
  return readdirSync(gamesRoot)
    .filter((name) => {
      const dir = path.join(gamesRoot, name);
      if (!statSync(dir).isDirectory()) return false;
      const pkg = path.join(dir, "package.json");
      if (!existsSync(pkg)) return false;
      try {
        const json = JSON.parse(readFileSync(pkg, "utf8")) as {
          scripts?: { build?: string };
        };
        return Boolean(json.scripts?.build);
      } catch {
        return false;
      }
    })
    .sort();
}

function gameTitle(slug: string): string {
  const pkgPath = path.join(gamesRoot, slug, "package.json");
  try {
    const json = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      dvor?: { card?: { title?: string }; slug?: string };
    };
    return json.dvor?.card?.title || json.dvor?.slug || slug;
  } catch {
    return slug;
  }
}

function hubHtml(slugs: string[]): string {
  const items = slugs
    .map((slug) => {
      const ready = existsSync(path.join(gamesRoot, slug, "dist", "index.html"));
      const title = gameTitle(slug);
      const status = ready ? "" : ' <span class="miss">нет dist/</span>';
      return `<li><a href="/play/${encodeURIComponent(slug)}">${title}</a> <code>${slug}</code>${status}</li>`;
    })
    .join("\n");
  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>dvor platform emulator</title>
  <style>
    :root { color-scheme: dark; font-family: system-ui, sans-serif; }
    body {
      max-width: 40rem; margin: 2rem auto; padding: 0 1rem; line-height: 1.5;
      background: #0f1115; color: #e8eaed;
    }
    h1 { font-size: 1.25rem; margin: 0 0 0.25rem; color: #f3f4f6; }
    p { color: #9aa0a6; margin: 0 0 1.25rem; }
    ul { padding: 0; list-style: none; }
    li { margin: 0.5rem 0; }
    a { font-weight: 600; color: #8ab4f8; text-decoration: none; }
    a:hover { color: #aecbfa; text-decoration: underline; }
    code { font-size: 0.85em; color: #bdc1c6; }
    .miss { color: #f0b429; font-size: 0.85em; }
  </style>
</head>
<body>
  <h1>Эмулятор платформы</h1>
  <p>Игры из <code>games/</code>. Без iframe — <code>/play/&lt;slug&gt;</code>. Порт ${PORT}.</p>
  <ul>
${items || "    <li>Нет игр с scripts.build</li>"}
  </ul>
</body>
</html>`;
}

function resolveUnder(root: string, rel: string): string | null {
  const filePath = path.resolve(root, rel);
  if (filePath !== root && !filePath.startsWith(root + path.sep)) return null;
  return filePath;
}

function sendFile(
  res: http.ServerResponse,
  filePath: string,
  extraHeaders?: Record<string, string>,
): void {
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    "Content-Type": MIME[ext] ?? "application/octet-stream",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  createReadStream(filePath).pipe(res);
}

type ReloadClient = { res: http.ServerResponse; slug: string | null };
const reloadClients = new Set<ReloadClient>();

function broadcastReload(slug: string): void {
  const payload = `data: ${JSON.stringify({ slug })}\n\n`;
  for (const client of [...reloadClients]) {
    if (client.slug && client.slug !== slug) continue;
    try {
      client.res.write(payload);
    } catch {
      reloadClients.delete(client);
    }
  }
}

async function onGameBuilt(slug: string): Promise<void> {
  console.log(`[emulator] reload ${slug}`);
  await runtime.reloadGame(slug);
  broadcastReload(slug);
}

function readJson(
  req: http.IncomingMessage,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  void (async () => {
    try {
      const url = new URL(req.url || "/", PUBLIC_URL);
      let pathname = decodeURIComponent(url.pathname);

      if (pathname === "/" || pathname === "/index.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(hubHtml(listGames()));
        return;
      }

      if (
        pathname === "/emulator-host.js" ||
        pathname === "/emulator-reload.js"
      ) {
        const filePath = path.join(publicDir, path.basename(pathname));
        if (!existsSync(filePath)) {
          res.writeHead(404);
          res.end(`missing ${path.basename(pathname)}`);
          return;
        }
        sendFile(res, filePath);
        return;
      }

      if (pathname === "/__reload") {
        const slug = url.searchParams.get("slug");
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
        });
        res.write("\n");
        const client: ReloadClient = { res, slug };
        reloadClients.add(client);
        req.on("close", () => {
          reloadClients.delete(client);
        });
        return;
      }

      if (pathname === "/health") {
        json(res, 200, { ok: true, rooms: runtime.roomCount });
        return;
      }

      // --- API ---
      if (pathname.startsWith("/api/")) {
        await handleApi(req, res, pathname, url);
        return;
      }

      // --- /play/:slug ---
      if (pathname === "/play" || pathname === "/play/") {
        res.writeHead(302, { Location: "/" });
        res.end();
        return;
      }

      if (pathname.startsWith("/play/")) {
        const parts = pathname.split("/").filter(Boolean); // play, slug, ...
        const slug = parts[1];
        if (!slug || slug.includes("..")) {
          res.writeHead(400);
          res.end("bad slug");
          return;
        }

        const distRoot = path.resolve(gamesRoot, slug, "dist");
        if (!existsSync(distRoot)) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(
            `Нет dist/ у ${slug}. Дождись build или pnpm run build в games/${slug}`,
          );
          return;
        }

        if (parts.length === 2 && !pathname.endsWith("/")) {
          res.writeHead(302, { Location: `/play/${encodeURIComponent(slug)}/` });
          res.end();
          return;
        }

        const rel = parts.slice(2).join("/") || "index.html";
        if (rel.includes("..")) {
          res.writeHead(400);
          res.end("bad path");
          return;
        }

        let filePath = resolveUnder(distRoot, rel);
        if (!filePath) {
          res.writeHead(403);
          res.end();
          return;
        }

        if (existsSync(filePath) && statSync(filePath).isDirectory()) {
          filePath = path.join(filePath, "index.html");
        }

        if (!existsSync(filePath) || !statSync(filePath).isFile()) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }

        if (path.basename(filePath) === "index.html") {
          const raw = readFileSync(filePath, "utf8");
          const enriched = enrichPlayHtml(raw, { slug, sdkUrl: SDK_URL });
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
          });
          res.end(enriched);
          return;
        }

        sendFile(res, filePath);
        return;
      }

      res.writeHead(404);
      res.end("Not found");
    } catch (err) {
      console.error(err);
      res.writeHead(500);
      res.end(err instanceof Error ? err.message : "error");
    }
  })();
});

async function handleApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  url: URL,
): Promise<void> {
  // GET /api/games/:slug/hello
  const helloMatch = pathname.match(/^\/api\/games\/([^/]+)\/hello$/);
  if (helloMatch && req.method === "GET") {
    const slug = decodeURIComponent(helloMatch[1]);
    json(res, 200, {
      gameId: gameIdFromSlug(slug),
      gameVersionId: gameVersionIdFromSlug(slug),
      slug,
    });
    return;
  }

  // POST /api/games/:slug/match-ticket
  const ticketMatch = pathname.match(/^\/api\/games\/([^/]+)\/match-ticket$/);
  if (ticketMatch && req.method === "POST") {
    const slug = decodeURIComponent(ticketMatch[1]);
    const body = await readJson(req);
    const kind = body.kind === "match" ? "match" : "lobby";
    const issued = runtime.issueTicket({
      slug,
      kind,
      mode: typeof body.mode === "string" ? body.mode : undefined,
      instanceId:
        typeof body.instanceId === "string" ? body.instanceId : undefined,
      lobbyShard:
        typeof body.lobbyShard === "number" ? body.lobbyShard : undefined,
    });
    json(res, 200, issued);
    return;
  }

  // Internal saves used by GameScriptRoom (ctx.player / ctx.game)
  const secret = req.headers["x-match-runtime-secret"] || "";
  const playerSave = pathname.match(
    /^\/api\/internal\/runtime\/games\/(\d+)\/saves\/([^/]+)$/,
  );
  if (playerSave) {
    if (secret !== INTERNAL_SECRET) {
      res.writeHead(401);
      res.end("unauthorized");
      return;
    }
    const gameId = Number(playerSave[1]);
    const playerId = decodeURIComponent(playerSave[2]);
    if (req.method === "GET") {
      json(res, 200, { data: cloud.getPlayer(gameId, playerId) });
      return;
    }
    if (req.method === "PUT" || req.method === "POST") {
      const body = await readJson(req);
      const data =
        body.data && typeof body.data === "object"
          ? (body.data as Record<string, unknown>)
          : body;
      cloud.setPlayer(gameId, playerId, data as Record<string, unknown>);
      json(res, 200, { ok: true });
      return;
    }
  }

  const sharedSave = pathname.match(
    /^\/api\/internal\/runtime\/games\/(\d+)\/shared$/,
  );
  if (sharedSave) {
    if (secret !== INTERNAL_SECRET) {
      res.writeHead(401);
      res.end("unauthorized");
      return;
    }
    const gameId = Number(sharedSave[1]);
    if (req.method === "GET") {
      const shared = cloud.getShared(gameId);
      json(res, 200, shared);
      return;
    }
    if (req.method === "PUT" || req.method === "POST") {
      const body = await readJson(req);
      const data =
        body.data && typeof body.data === "object"
          ? (body.data as Record<string, unknown>)
          : (body as Record<string, unknown>);
      const expected =
        typeof body.expectedVersion === "number"
          ? body.expectedVersion
          : typeof body.version === "number"
            ? body.version
            : undefined;
      const result = cloud.setShared(gameId, data, expected);
      if (!result.ok) {
        json(res, 409, { version: result.version });
        return;
      }
      json(res, 200, { ok: true, version: result.version });
      return;
    }
  }

  if (pathname === "/api/internal/lobbies") {
    if (secret !== INTERNAL_SECRET) {
      res.writeHead(401);
      res.end("unauthorized");
      return;
    }
    const gameId = Number(url.searchParams.get("gameId"));
    const gameVersionId = url.searchParams.get("gameVersionId") || "";
    const mode = url.searchParams.get("mode") || undefined;
    json(res, 200, runtime.listLobbies(gameId, gameVersionId, mode));
    return;
  }

  res.writeHead(404);
  res.end("api not found");
}

runtime.attach(server);

server.listen(PORT, () => {
  console.log(`[emulator] http://localhost:${PORT}/`);
  console.log(`[emulator] play: http://localhost:${PORT}/play/<slug>`);
  console.log(`[emulator] sdk:  ${SDK_URL}`);
  console.log(`[emulator] games: ${gamesRoot}`);
});

// Watch game sources → rebuild dist → restart rooms + browser reload.
const watchPath = path.join(
  farmRoot,
  "packages/deploy/bin/watch-games.mjs",
);
if (existsSync(watchPath)) {
  const mod = (await import(pathToFileURL(watchPath).href)) as {
    startWatchGames?: (opts?: {
      onBuilt?: (slug: string) => void;
    }) => unknown;
  };
  mod.startWatchGames?.({
    onBuilt: (slug) => {
      void onGameBuilt(slug);
    },
  });
}
