/**
 * Same-page SDK host for the local platform emulator.
 * Speaks lf-platform-sdk postMessage like PlayPage (no PlatformSDK API override).
 */
(function () {
  var CHANNEL = "lf-platform-sdk";
  var meta = window.__DVOR_EMULATOR__ || {};
  var slug = meta.slug || "";
  var origin = window.location.origin;

  var playerCache = {
    id: "local-dev",
    username: "Local Dev",
    avatarUrl: undefined,
    authorized: true,
    isGuest: true,
  };

  var playerData = {};
  var sharedData = {};
  try {
    var rawP = localStorage.getItem("dvor-emu:player:" + slug);
    if (rawP) playerData = JSON.parse(rawP) || {};
    var rawS = localStorage.getItem("dvor-emu:shared:" + slug);
    if (rawS) sharedData = JSON.parse(rawS) || {};
  } catch (e) {
    /* ignore */
  }

  function reply(msg) {
    window.postMessage(msg, "*");
  }

  function error(requestId, message) {
    reply({
      channel: CHANNEL,
      type: "error",
      requestId: requestId,
      message: String(message || "error"),
    });
  }

  async function issueTicket(kind, extra) {
    var res = await fetch(
      "/api/games/" + encodeURIComponent(slug) + "/match-ticket",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          Object.assign({ kind: kind }, extra || {}),
        ),
      },
    );
    if (!res.ok) {
      var text = await res.text();
      throw new Error(text || "ticket failed");
    }
    return res.json();
  }

  var HOST_TYPES = {
    hello: 1,
    player: 1,
    login: 1,
    "player-get-data": 1,
    "player-set-data": 1,
    "game-get-shared": 1,
    "lobby-join": 1,
    "lobby-leave": 1,
    "lobby-players": 1,
    "lobby-queue": 1,
    "lobby-cancel-queue": 1,
    "match-join": 1,
    "match-leave": 1,
    "payments-products": 1,
    "payments-entitlements": 1,
    "payments-purchase": 1,
    "payments-confirm": 1,
    "track-event": 1,
    "social-friends": 1,
    "social-share": 1,
  };

  var LIMIT_ABORT = {
    heap_oom: "Игра исчерпала лимит кучи — 64 МБ.",
    tick_budget: "Игра исчерпала лимит CPU на тик — 40 мс (3 раза подряд).",
    state_too_large: "Игра исчерпала лимит sync-стейта — 512 КБ.",
    state_too_deep: "Игра исчерпала лимит глубины JSON — 12 уровней.",
  };

  function alertMatchAbort(reason) {
    var detail =
      LIMIT_ABORT[reason] || "Игра исчерпала лимиты платформы.";
    var code = String(reason || "abort");
    // window.alert is often suppressed in Cursor IDE browser — use DOM overlay.
    var prev = document.getElementById("dvor-emu-match-abort");
    if (prev) prev.remove();
    var overlay = document.createElement("div");
    overlay.id = "dvor-emu-match-abort";
    overlay.setAttribute("role", "alertdialog");
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.6);padding:16px;font:14px/1.4 system-ui,sans-serif;";
    var box = document.createElement("div");
    box.style.cssText =
      "max-width:22rem;width:100%;background:#1a1a1a;color:#f2f2f2;border:1px solid #444;border-radius:12px;padding:16px;display:flex;flex-direction:column;gap:10px;";
    var title = document.createElement("div");
    title.style.cssText = "font-weight:700;font-size:16px;";
    title.textContent = "Матч остановлен (" + code + ")";
    var p1 = document.createElement("div");
    p1.textContent = detail;
    var p2 = document.createElement("div");
    p2.style.opacity = "0.75";
    p2.textContent =
      "Комната остановлена — лимиты исчерпаны по вине разработчиков игры.";
    var btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Понятно";
    btn.style.cssText =
      "margin-top:4px;height:40px;border:0;border-radius:10px;background:#eee;color:#111;font-weight:600;cursor:pointer;";
    btn.onclick = function () {
      overlay.remove();
    };
    box.appendChild(title);
    box.appendChild(p1);
    box.appendChild(p2);
    box.appendChild(btn);
    overlay.appendChild(box);
    document.documentElement.appendChild(overlay);
  }

  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || data.channel !== CHANNEL) return;
    // SDK → host event (no requestId), same as PlayPage match-aborted.
    if (data.type === "match-aborted") {
      alertMatchAbort(data.reason);
      return;
    }
    if (!data.requestId || !HOST_TYPES[data.type]) return;

    void (async function () {
      try {
        var type = data.type;
        var requestId = data.requestId;

        if (type === "hello") {
          var helloRes = await fetch(
            "/api/games/" + encodeURIComponent(slug) + "/hello",
          );
          var hello = helloRes.ok
            ? await helloRes.json()
            : { gameId: 1, slug: slug };
          reply({
            channel: CHANNEL,
            type: "hello-ok",
            requestId: requestId,
            gameId: hello.gameId,
            slug: slug,
            playOrigin: origin,
            phase: "idle",
          });
          return;
        }

        if (type === "player") {
          reply({
            channel: CHANNEL,
            type: "player-ok",
            requestId: requestId,
            player: playerCache,
          });
          return;
        }

        if (type === "login") {
          playerCache.isGuest = false;
          playerCache.username = "Local Player";
          reply({
            channel: CHANNEL,
            type: "login-ok",
            requestId: requestId,
          });
          return;
        }

        if (type === "player-get-data") {
          reply({
            channel: CHANNEL,
            type: "player-data-ok",
            requestId: requestId,
            data: playerData,
          });
          return;
        }

        if (type === "player-set-data") {
          playerData =
            data.data && typeof data.data === "object" ? data.data : {};
          try {
            localStorage.setItem(
              "dvor-emu:player:" + slug,
              JSON.stringify(playerData),
            );
          } catch (e) {
            /* ignore */
          }
          reply({ channel: CHANNEL, type: "ok", requestId: requestId });
          return;
        }

        if (type === "game-get-shared") {
          reply({
            channel: CHANNEL,
            type: "player-data-ok",
            requestId: requestId,
            data: sharedData,
          });
          return;
        }

        if (type === "lobby-join") {
          var lobby = await issueTicket("lobby", {
            lobbyShard: data.lobbyShard,
            mode: data.mode,
          });
          reply({
            channel: CHANNEL,
            type: "lobby-ok",
            requestId: requestId,
            ticket: lobby.ticket,
            matchRuntimeUrl: origin,
            roomId: lobby.gameVersionId,
            players: [],
          });
          return;
        }

        if (
          type === "lobby-leave" ||
          type === "lobby-cancel-queue" ||
          type === "match-leave"
        ) {
          reply({ channel: CHANNEL, type: "ok", requestId: requestId });
          return;
        }

        if (type === "lobby-players") {
          reply({
            channel: CHANNEL,
            type: "lobby-players-ok",
            requestId: requestId,
            players: [],
          });
          return;
        }

        if (type === "lobby-queue") {
          await issueTicket("match", { mode: data.mode });
          reply({ channel: CHANNEL, type: "ok", requestId: requestId });
          return;
        }

        if (type === "match-join") {
          var matchIssued = data.ticket
            ? {
                ticket: data.ticket,
                matchRuntimeUrl: origin,
                gameVersionId: "",
              }
            : await issueTicket("match", { mode: data.mode });
          reply({
            channel: CHANNEL,
            type: "match-join-ok",
            requestId: requestId,
            ticket: matchIssued.ticket,
            matchRuntimeUrl: origin,
            roomId: matchIssued.gameVersionId || "",
            players: [],
          });
          return;
        }

        if (type === "payments-products") {
          reply({
            channel: CHANNEL,
            type: "payments-products-ok",
            requestId: requestId,
            products: [],
          });
          return;
        }

        if (type === "payments-entitlements") {
          reply({
            channel: CHANNEL,
            type: "payments-entitlements-ok",
            requestId: requestId,
            entitlements: [],
          });
          return;
        }

        if (type === "payments-purchase") {
          reply({
            channel: CHANNEL,
            type: "payments-purchase-ok",
            requestId: requestId,
            purchaseId: "local-purchase",
            status: "completed",
          });
          return;
        }

        if (type === "payments-confirm") {
          reply({
            channel: CHANNEL,
            type: "payments-confirm-ok",
            requestId: requestId,
            ok: true,
          });
          return;
        }

        if (type === "track-event") {
          reply({
            channel: CHANNEL,
            type: "track-event-ok",
            requestId: requestId,
          });
          return;
        }

        if (type === "social-friends" || type === "social-share") {
          reply({
            channel: CHANNEL,
            type: type + "-ok",
            requestId: requestId,
            friends: [],
            ok: true,
          });
          return;
        }

        error(requestId, "unsupported: " + type);
      } catch (err) {
        error(
          data.requestId,
          err && err.message ? err.message : String(err),
        );
      }
    })();
  });
})();
