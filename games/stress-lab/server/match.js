var MAX_MEM_MB = 80;
var MAX_SYNC_KB = 800;
var MAX_CPU_WORK = 5000000;
var MAX_NOTE = 200;
var heapChunks = [];
var syncPad = "";
var controls = {
  room: "match",
  memMb: 0,
  syncKb: 0,
  cpuWork: 0,
  note: "",
  tickN: 0,
  players: 0,
};

function clampInt(v, min, max, fallback) {
  var n = typeof v === "number" ? v : parseInt(v, 10);
  if (!isFinite(n)) n = fallback;
  n = Math.floor(n);
  if (n < min) n = min;
  if (n > max) n = max;
  return n;
}

function applyMem(mb) {
  mb = clampInt(mb, 0, MAX_MEM_MB, 0);
  controls.memMb = mb;
  // Resize in place: discard+realloc peaks at old+new and trips the 64 MB cap
  // (e.g. 54→40 briefly holds ~94 MB until GC).
  while (heapChunks.length > mb) {
    heapChunks.pop();
  }
  while (heapChunks.length < mb) {
    // 1 MiB ArrayBuffer per unit. Touch every page — first/last only leaves
    // most pages uncommitted, so isolate external_memory / admin under-report
    // and the 64 MB cap trips late (logical size > measured).
    var buf = new Uint8Array(1024 * 1024);
    for (var off = 0; off < buf.length; off += 4096) {
      buf[off] = 1;
    }
    buf[buf.length - 1] = 1;
    heapChunks.push(buf);
  }
}

function applySync(kb) {
  kb = clampInt(kb, 0, MAX_SYNC_KB, 0);
  controls.syncKb = kb;
  syncPad = kb > 0 ? new Array(kb * 1024 + 1).join("x") : "";
}

function applyCpu(work) {
  controls.cpuWork = clampInt(work, 0, MAX_CPU_WORK, 0);
}

function applyNote(note) {
  var s = note == null ? "" : String(note);
  if (s.length > MAX_NOTE) s = s.slice(0, MAX_NOTE);
  controls.note = s;
}

function burnCpu(work) {
  var n = work | 0;
  if (n <= 0) return;
  var acc = 0;
  for (var i = 0; i < n; i++) {
    acc += Math.sqrt(i) * Math.sin(i);
  }
  return acc;
}

function publish(ctx) {
  var snap = {
    room: controls.room,
    memMb: controls.memMb,
    syncKb: controls.syncKb,
    cpuWork: controls.cpuWork,
    note: controls.note,
    tickN: controls.tickN,
    players: controls.players,
    heapChunks: heapChunks.length,
  };
  if (syncPad) snap.pad = syncPad;
  ctx.sync.shared.set(snap);
}

globalThis.hooks = {
  onCreate: function (ctx, options) {
    var data = (options && options.data) || {};
    controls = {
      room: "match",
      memMb: 0,
      syncKb: 0,
      cpuWork: 0,
      note: "",
      tickN: 0,
      players: 0,
    };
    heapChunks = [];
    syncPad = "";
    applyMem(data.memMb || 0);
    applySync(data.syncKb || 0);
    applyCpu(data.cpuWork || 0);
    applyNote(data.note || "");
    publish(ctx);
    ctx.log("stress-lab match created");
  },

  onJoin: function (ctx, player) {
    controls.players = ctx.players.keys().length;
    publish(ctx);
    ctx.log("match join", player.id);
  },

  onLeave: function (ctx, player) {
    controls.players = Math.max(0, ctx.players.keys().length - 1);
    publish(ctx);
    ctx.log("match leave", player.id);
  },

  onMessage: function (ctx, player, type, payload) {
    payload = payload && typeof payload === "object" ? payload : {};
    if (type === "set_mem") {
      applyMem(payload.mb);
      publish(ctx);
      ctx.send(player.id, "ok", { memMb: controls.memMb });
      return;
    }
    if (type === "set_sync") {
      applySync(payload.kb);
      publish(ctx);
      ctx.send(player.id, "ok", { syncKb: controls.syncKb });
      return;
    }
    if (type === "set_cpu") {
      applyCpu(payload.work);
      publish(ctx);
      ctx.send(player.id, "ok", { cpuWork: controls.cpuWork });
      return;
    }
    if (type === "set_note") {
      applyNote(payload.note);
      publish(ctx);
      ctx.send(player.id, "ok", { note: controls.note });
      return;
    }
    if (type === "end") {
      ctx.end("manual");
    }
  },

  onTick: function (ctx) {
    burnCpu(controls.cpuWork);
    controls.tickN = (controls.tickN | 0) + 1;
    if (!syncPad || controls.tickN % 10 === 0) publish(ctx);
  },
};
