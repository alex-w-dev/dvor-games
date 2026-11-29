var state = {};
function pushShared(ctx) { ctx.sync.shared.set(state); }

var COUNTDOWN_SEC = 5;
var MATCH_SEC = 30;
var SPAWN_MIN = 0.35;
var SPAWN_MAX = 1.1;
var MOLE_TTL_MIN = 0.7;
var MOLE_TTL_MAX = 1.6;
var LATE_WINDOW_SEC = 1;
var FRENZY_START_SEC = 10;
var FRENZY_MAX_SEC = 5;
var FRENZY_SPEED_MAX = 1.5;

/** Возраст «недавнего удара» по клетке (сек); вне state — не уходит клиентам. */
var lateByCell = emptyLateCells();

function emptyCells() {
  return [null, null, null, null, null, null, null, null, null];
}

function emptyLateCells() {
  return [null, null, null, null, null, null, null, null, null];
}

function roundHundredths(v) {
  return Math.round(v * 100) / 100;
}

function connectedPlayers(ctx) {
  return ctx.players.values().filter(function (p) {
    return !!p.connected;
  });
}

function connectedIds(ctx) {
  return connectedPlayers(ctx).map(function (p) {
    return p.id;
  });
}

function syncNames(ctx) {
  if (!state.names) state.names = {};
  connectedPlayers(ctx).forEach(function (p) {
    state.names[p.id] = playerLabel(ctx, p.id);
  });
}

function bothSidesConnected(ctx) {
  var left = state.sides && state.sides.left;
  var right = state.sides && state.sides.right;
  if (!left || !right) return false;
  var pl = ctx.players.get(left);
  var pr = ctx.players.get(right);
  return !!(pl && pl.connected && pr && pr.connected);
}

function startCountdown(ctx) {
  if (state.phase !== "waiting") return;
  var left = state.sides && state.sides.left;
  var right = state.sides && state.sides.right;
  if (!left || !right) {
    var ids = connectedIds(ctx);
    if (ids.length < 2) return;
    left = ids[0];
    right = ids[1];
    state.sides = { left: left, right: right };
  } else if (!bothSidesConnected(ctx)) {
    return;
  }
  syncNames(ctx);
  state.phase = "countdown";
  state.countdownLeft = COUNTDOWN_SEC;
  state.timeLeft = MATCH_SEC;
  state.cells = emptyCells();
  lateByCell = emptyLateCells();
  state.spawnIn = 0.2;
  state.nextMoleId = 1;
  state.winnerId = null;
  state.reason = null;
  state.endArmed = false;
  ctx.log("countdown start", left, right);
}

function sidesFromOptions(options) {
  var left = null;
  var right = null;
  var teams = options && options.teams;
  if (Array.isArray(teams)) {
    for (var i = 0; i < teams.length; i++) {
      var t = teams[i];
      if (!t || typeof t.id !== "string") continue;
      var pid =
        Array.isArray(t.playerIds) && typeof t.playerIds[0] === "string"
          ? t.playerIds[0]
          : null;
      if (!pid) continue;
      if (t.id === "left") left = pid;
      else if (t.id === "right") right = pid;
    }
    if ((!left || !right) && teams.length >= 2) {
      var a = teams[0] && teams[0].playerIds && teams[0].playerIds[0];
      var b = teams[1] && teams[1].playerIds && teams[1].playerIds[0];
      if (!left && typeof a === "string") left = a;
      if (!right && typeof b === "string") right = b;
    }
  }
  var players = options && options.players;
  if ((!left || !right) && Array.isArray(players)) {
    if (!left && typeof players[0] === "string") left = players[0];
    if (!right && typeof players[1] === "string") right = players[1];
  }
  return { left: left, right: right, fromLobby: !!(left && right) };
}

var TOP_N = 5;

function playerLabel(ctx, playerId) {
  var p = ctx.players.get(playerId);
  if (p && p.username) return String(p.username);
  return String(playerId).slice(0, 8);
}

function upsertBoard(list, entry, metric) {
  var next = Array.isArray(list) ? list.slice() : [];
  var row = null;
  for (var i = 0; i < next.length; i++) {
    if (next[i] && next[i].id === entry.id) {
      row = next[i];
      break;
    }
  }
  if (row) {
    row.name = entry.name;
    row.score = entry.score;
    row.wins = entry.wins;
    row.games = entry.games;
  } else {
    next.push({
      id: entry.id,
      name: entry.name,
      score: entry.score,
      wins: entry.wins,
      games: entry.games,
    });
  }
  next.sort(function (a, b) {
    return ((b && b[metric]) || 0) - ((a && a[metric]) || 0);
  });
  return next.slice(0, TOP_N);
}

function recordMatchStats(ctx) {
  if (!ctx.player || !ctx.player.getData || !ctx.player.setData) {
    return Promise.resolve();
  }
  if (!ctx.game || !ctx.game.getData || !ctx.game.setData) {
    return Promise.resolve();
  }
  var left = state.sides && state.sides.left;
  var right = state.sides && state.sides.right;
  var winnerId = state.winnerId;
  var ids = [];
  if (left) ids.push(left);
  if (right && right !== left) ids.push(right);
  if (!ids.length) return Promise.resolve();

  var chain = Promise.resolve();
  var snapshots = [];

  ids.forEach(function (playerId) {
    chain = chain.then(function () {
      var matchScore = (state.scores[playerId] || 0) | 0;
      var won = winnerId && playerId === winnerId ? 1 : 0;
      var name = playerLabel(ctx, playerId);
      return ctx.player.getData(playerId).then(function (data) {
        var prev = data && typeof data === "object" ? data : {};
        var next = Object.assign({}, prev, {
          score: ((prev.score || 0) | 0) + matchScore,
          wins: ((prev.wins || 0) | 0) + won,
          games: ((prev.games || 0) | 0) + 1,
        });
        snapshots.push({
          id: playerId,
          name: name,
          score: next.score,
          wins: next.wins,
          games: next.games,
        });
        return ctx.player.setData(playerId, next);
      });
    });
  });

  return chain
    .then(function () {
      return ctx.game.getData();
    })
    .then(function (shared) {
      var board = shared && typeof shared === "object" ? shared : {};
      var topScore = board.topScore;
      var topWins = board.topWins;
      var topGames = board.topGames;
      for (var i = 0; i < snapshots.length; i++) {
        var s = snapshots[i];
        topScore = upsertBoard(topScore, s, "score");
        if ((s.wins || 0) > 0) {
          topWins = upsertBoard(topWins, s, "wins");
        }
        topGames = upsertBoard(topGames, s, "games");
      }
      return ctx.game.setData({
        topScore: topScore,
        topWins: topWins,
        topGames: topGames,
      });
    })
    .catch(function (err) {
      ctx.log(
        "stats update failed",
        err && err.message ? err.message : err,
      );
    });
}

function finish(ctx, reason) {
  if (state.phase === "ended") return;
  state.phase = "ended";
  state.reason = reason;
  state.cells = emptyCells();
  state.endArmed = false;
  state.statsReady = false;
  var left = state.sides.left;
  var right = state.sides.right;
  var sl = (state.scores[left] || 0) | 0;
  var sr = (state.scores[right] || 0) | 0;
  if (reason === "opponent_left") {
    var ids = connectedIds(ctx);
    state.winnerId = ids.length === 1 ? ids[0] : null;
  } else if (sl > sr) {
    state.winnerId = left;
  } else if (sr > sl) {
    state.winnerId = right;
  } else {
    state.winnerId = null;
  }
  ctx.log("match end", reason, state.winnerId);
  recordMatchStats(ctx).then(function () {
    state.statsReady = true;
  });
  // Не зовём match.end здесь: сначала уйдёт state с phase=ended (после onTick),
  // после записи статистики закроем комнату.
}

function randRange(a, b) {
  return a + Math.random() * (b - a);
}

/** 1 → 1.5: с 10 с до 5 с до конца плавно, дальше максимум. */
function frenzySpeed(ctx) {
  var t = state.timeLeft || 0;
  if (t > FRENZY_START_SEC) return 1;
  if (t <= FRENZY_MAX_SEC) return FRENZY_SPEED_MAX;
  return (
    1 +
    (FRENZY_SPEED_MAX - 1) *
      ((FRENZY_START_SEC - t) / (FRENZY_START_SEC - FRENZY_MAX_SEC))
  );
}

function spawnMole(ctx) {
  var free = [];
  for (var i = 0; i < 9; i++) {
    if (!state.cells[i]) free.push(i);
  }
  if (!free.length) return;
  var cell = free[(Math.random() * free.length) | 0];
  var id = state.nextMoleId++;
  var scale = 1 / frenzySpeed(ctx);
  state.cells[cell] = {
    id: id,
    ttl: randRange(MOLE_TTL_MIN, MOLE_TTL_MAX) * scale,
  };
  state.spawnIn = randRange(SPAWN_MIN, SPAWN_MAX) * scale;
}

globalThis.hooks = {
  onCreate: function (ctx, options) {
    lateByCell = emptyLateCells();
    var sides = sidesFromOptions(options || {});
    state = {
      phase: "waiting",
      countdownLeft: COUNTDOWN_SEC,
      timeLeft: MATCH_SEC,
      scores: {},
      sides: { left: sides.left, right: sides.right },
      fromLobby: sides.fromLobby,
      colors: {},
      names: {},
      cells: emptyCells(),
      spawnIn: 0,
      nextMoleId: 1,
      winnerId: null,
      reason: null,
      endArmed: false,
    };
    if (sides.left) state.scores[sides.left] = 0;
    if (sides.right) state.scores[sides.right] = 0;
    ctx.log(
      "hamster-duel created",
      sides.fromLobby ? "fromLobby" : "open",
      sides.left,
      sides.right,
    );
  },

  onJoin: function (ctx, player) {
    state.scores[player.id] = state.scores[player.id] || 0;
    if (!state.colors) state.colors = {};
    state.colors[player.id] = state.colors[player.id] || "red";
    if (!state.names) state.names = {};
    state.names[player.id] = playerLabel(ctx, player.id);
    if (!state.sides) state.sides = { left: null, right: null };
    // Open match room: seat first/second. Lobby-started: sides already frozen.
    if (state.phase === "waiting" && !state.fromLobby) {
      if (!state.sides.left) {
        state.sides.left = player.id;
      } else if (
        !state.sides.right &&
        state.sides.left !== player.id
      ) {
        state.sides.right = player.id;
      }
    }
    if (ctx.player && ctx.player.getData) {
      ctx.player.getData(player.id).then(function (data) {
        var color =
          data && typeof data.sideColor === "string" ? data.sideColor : "red";
        if (!state.colors) state.colors = {};
        state.colors[player.id] = color;
        pushShared(ctx);
      });
    }
    var n = connectedIds(ctx).length;
    ctx.log("join", player.id, "connected=" + n, "phase=" + state.phase);
    if (state.phase === "waiting") {
      startCountdown(ctx);
    }
  },

  onLeave: function (ctx, player) {
    ctx.log("leave", player.id);
    if (state.phase === "countdown" || state.phase === "playing") {
      finish(ctx, "opponent_left");
      return;
    }
    if (state.phase === "waiting") {
      delete state.scores[player.id];
      if (state.colors) delete state.colors[player.id];
      if (state.names) delete state.names[player.id];
      if (state.sides) {
        if (state.sides.left === player.id) state.sides.left = null;
        if (state.sides.right === player.id) state.sides.right = null;
        if (!state.sides.left && state.sides.right) {
          state.sides.left = state.sides.right;
          state.sides.right = null;
        }
      }
    }
  },

  onMessage: function (ctx, player, type, payload) {
    if (type !== "hit" || state.phase !== "playing") return;
    var cell = payload && typeof payload.cell === "number" ? payload.cell | 0 : -1;
    if (cell < 0 || cell > 8) return;
    var mole = state.cells[cell];
    if (!mole) {
      var age = lateByCell[cell];
      if (age != null && age <= LATE_WINDOW_SEC) {
        ctx.send(player.id, "late", {
          cell: cell,
          delay: roundHundredths(age),
        });
      }
      return;
    }
    state.cells[cell] = null;
    lateByCell[cell] = 0;
    state.scores[player.id] = ((state.scores[player.id] || 0) | 0) + 1;
  },

  onTick: function (ctx, dt) {
    var phase = state.phase;

    if (phase === "ended") {
      if (!state.endArmed) {
        state.endArmed = true;
        return;
      }
      if (!state.statsReady) return;
      ctx.match.end(state.reason || "ended");
      return;
    }

    var live = connectedIds(ctx);
    if (
      (phase === "countdown" || phase === "playing") &&
      live.length < 2
    ) {
      finish(ctx, "opponent_left");
      return;
    }

    if (phase === "waiting") {
      startCountdown(ctx);
      return;
    }

    if (phase === "countdown") {
      state.countdownLeft -= dt;
      if (state.countdownLeft <= 0) {
        state.countdownLeft = 0;
        state.phase = "playing";
        state.timeLeft = MATCH_SEC;
        state.spawnIn = 0.15;
        ctx.log("playing");
      }
      return;
    }

    if (phase !== "playing") return;

    state.timeLeft -= dt;
    if (state.timeLeft < 0) state.timeLeft = 0;

    for (var i = 0; i < 9; i++) {
      var m = state.cells[i];
      if (!m) continue;
      m.ttl -= dt;
      if (m.ttl <= 0) state.cells[i] = null;
    }

    for (var j = 0; j < 9; j++) {
      if (lateByCell[j] == null) continue;
      lateByCell[j] += dt;
      if (lateByCell[j] > LATE_WINDOW_SEC) lateByCell[j] = null;
    }

    state.spawnIn -= dt * frenzySpeed(ctx);
    if (state.spawnIn <= 0) spawnMole(ctx);

    if (state.timeLeft <= 0) {
      finish(ctx, "time");
    }
    pushShared(ctx);
  },
};
