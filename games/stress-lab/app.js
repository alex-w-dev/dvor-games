(function () {
  var LIMIT_PCT = 67;
  /** At ⅔ → room heap cap 64 MB. */
  var MEM_AT_LIMIT_MB = 64;
  /** At 100% → past isolate memoryLimit → heap_oom. */
  var MEM_AT_MAX_MB = 80;
  /** Soft ~10 ms ballpark (machine-dependent). */
  var CPU_AT_SOFT = 200000;
  /** At ⅔ → hard ~40 ms ballpark. */
  var CPU_AT_HARD = 1200000;
  /** At 100% → well past hard. */
  var CPU_AT_MAX = 3600000;
  /** Sync pad: ⅔ ≈ budget (leave headroom for JSON keys); 100% = state_too_large. */
  var SYNC_AT_LIMIT_KB = 500;
  var SYNC_AT_MAX_KB = 780;

  var playerEl = document.getElementById("player");
  var phaseEl = document.getElementById("phase");
  var statusEl = document.getElementById("status");
  var stateView = document.getElementById("state-view");
  var noteInput = document.getElementById("note");
  var memSlider = document.getElementById("mem-slider");
  var syncSlider = document.getElementById("sync-slider");
  var cpuSlider = document.getElementById("cpu-slider");
  var memSliderHitbox = document.getElementById("mem-slider-hitbox");
  var syncSliderHitbox = document.getElementById("sync-slider-hitbox");
  var cpuSliderHitbox = document.getElementById("cpu-slider-hitbox");
  var memLabel = document.getElementById("mem-label");
  var syncLabel = document.getElementById("sync-label");
  var cpuLabel = document.getElementById("cpu-label");
  var memZone = document.getElementById("mem-zone");
  var syncZone = document.getElementById("sync-zone");
  var cpuZone = document.getElementById("cpu-zone");
  var memBlock = document.getElementById("mem-block");
  var syncBlock = document.getElementById("sync-block");
  var cpuBlock = document.getElementById("cpu-block");

  var btnLobby = document.getElementById("btn-lobby");
  var btnLeave = document.getElementById("btn-leave");
  var btnMatch = document.getElementById("btn-match");
  var btnEnd = document.getElementById("btn-end");
  var btnNote = document.getElementById("btn-note");

  var sdk = null;
  var phase = "offline";
  var memTimer = null;
  var syncTimer = null;
  var cpuTimer = null;
  var syncingMem = false;
  var syncingSync = false;
  var syncingCpu = false;
  var draggingMem = false;
  var draggingSync = false;
  var draggingCpu = false;
  var memTouchedAt = 0;
  var syncTouchedAt = 0;
  var cpuTouchedAt = 0;
  var pendingMemMb = null;
  var pendingSyncKb = null;
  var pendingCpuWork = null;
  var pendingMemUntil = 0;
  var pendingSyncUntil = 0;
  var pendingCpuUntil = 0;

  function setStatus(text) {
    statusEl.textContent = text || "";
  }

  function setPhase(next) {
    phase = next;
    phaseEl.textContent = next;
    phaseEl.className = "badge " + (next === "offline" ? "" : next);
    var live = next === "lobby" || next === "match";
    btnLobby.disabled = live || !sdk;
    btnLeave.disabled = !live;
    btnMatch.disabled = next !== "lobby";
    btnEnd.hidden = next !== "match";
    btnEnd.disabled = next !== "match";
    memSlider.disabled = !live;
    if (syncSlider) syncSlider.disabled = !live;
    cpuSlider.disabled = !live;
    noteInput.disabled = !live;
    btnNote.disabled = !live;
  }

  function channel() {
    if (phase === "match" && sdk && sdk.match) return sdk.match;
    if (phase === "lobby" && sdk && sdk.lobby) return sdk.lobby;
    return null;
  }

  function send(type, payload) {
    var ch = channel();
    if (!ch || !ch.send) {
      setStatus("нет канала для send");
      return;
    }
    ch.send(type, payload || {});
  }

  function mapSlider(pct, atLimit, atMax) {
    pct = Math.max(0, Math.min(100, pct));
    if (pct <= LIMIT_PCT) {
      return Math.round((pct / LIMIT_PCT) * atLimit);
    }
    var t = (pct - LIMIT_PCT) / (100 - LIMIT_PCT);
    return Math.round(atLimit + t * (atMax - atLimit));
  }

  function pctFromValue(value, atLimit, atMax) {
    value = Math.max(0, value);
    if (value <= atLimit) {
      return Math.round((value / atLimit) * LIMIT_PCT);
    }
    if (value >= atMax) return 100;
    var t = (value - atLimit) / (atMax - atLimit);
    return Math.round(LIMIT_PCT + t * (100 - LIMIT_PCT));
  }

  function zoneForPct(pct) {
    if (pct > LIMIT_PCT) return "crash";
    if (pct >= LIMIT_PCT - 8) return "limit";
    if (pct >= Math.round(LIMIT_PCT * 0.35)) return "warn";
    return "ok";
  }

  function memMbFromPct(pct) {
    return mapSlider(pct, MEM_AT_LIMIT_MB, MEM_AT_MAX_MB);
  }

  function syncKbFromPct(pct) {
    return mapSlider(pct, SYNC_AT_LIMIT_KB, SYNC_AT_MAX_KB);
  }

  function cpuFromPct(pct) {
    return mapSlider(pct, CPU_AT_HARD, CPU_AT_MAX);
  }

  function updateMemUi(pct) {
    var mb = memMbFromPct(pct);
    var zone = zoneForPct(pct);
    memLabel.textContent = mb + " MB";
    memZone.textContent = zone;
    memBlock.setAttribute("data-zone", zone);
  }

  function updateSyncUi(pct) {
    if (!syncLabel || !syncZone || !syncBlock) return;
    var kb = syncKbFromPct(pct);
    var zone = zoneForPct(pct);
    syncLabel.textContent = kb + " KB";
    syncZone.textContent = zone;
    syncBlock.setAttribute("data-zone", zone);
  }

  function updateCpuUi(pct) {
    var work = cpuFromPct(pct);
    var zone = zoneForPct(pct);
    var softHint =
      work > 0 && work < CPU_AT_SOFT
        ? " (<soft)"
        : work >= CPU_AT_SOFT && work < CPU_AT_HARD
          ? " (~soft…hard)"
          : work >= CPU_AT_HARD
            ? " (≥hard)"
            : "";
    cpuLabel.textContent = work.toLocaleString("ru-RU") + " work" + softHint;
    cpuZone.textContent = zone;
    cpuBlock.setAttribute("data-zone", zone);
  }

  function scheduleMemSend() {
    clearTimeout(memTimer);
    memTimer = setTimeout(function () {
      var pct = parseInt(memSlider.value, 10) || 0;
      pendingMemMb = memMbFromPct(pct);
      pendingMemUntil = Date.now() + 2500;
      send("set_mem", { mb: pendingMemMb });
    }, 120);
  }

  function scheduleSyncSend() {
    if (!syncSlider) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(function () {
      var pct = parseInt(syncSlider.value, 10) || 0;
      pendingSyncKb = syncKbFromPct(pct);
      pendingSyncUntil = Date.now() + 2500;
      send("set_sync", { kb: pendingSyncKb });
    }, 120);
  }

  function scheduleCpuSend() {
    clearTimeout(cpuTimer);
    cpuTimer = setTimeout(function () {
      var pct = parseInt(cpuSlider.value, 10) || 0;
      pendingCpuWork = cpuFromPct(pct);
      pendingCpuUntil = Date.now() + 2500;
      send("set_cpu", { work: pendingCpuWork });
    }, 120);
  }

  function renderState(state) {
    if (!state || typeof state !== "object") {
      stateView.textContent = "—";
      return;
    }
    stateView.textContent = JSON.stringify(
      {
        room: state.room,
        memMb: state.memMb,
        syncKb: state.syncKb,
        cpuWork: state.cpuWork,
        note: state.note,
        tickN: state.tickN,
        players: state.players,
        heapChunks: state.heapChunks,
        padLen: state.pad ? String(state.pad).length : 0,
      },
      null,
      2,
    );

    if (
      typeof state.memMb === "number" &&
      !(pendingMemMb !== null && state.memMb !== pendingMemMb && Date.now() < pendingMemUntil) &&
      document.activeElement !== memSlider &&
      !draggingMem &&
      Date.now() - memTouchedAt > 400 &&
      !syncingMem
    ) {
      if (pendingMemMb !== null && state.memMb === pendingMemMb) {
        pendingMemMb = null;
        pendingMemUntil = 0;
      }
      syncingMem = true;
      var mp = pctFromValue(state.memMb, MEM_AT_LIMIT_MB, MEM_AT_MAX_MB);
      memSlider.value = String(mp);
      updateMemUi(mp);
      syncingMem = false;
    }
    if (
      syncSlider &&
      typeof state.syncKb === "number" &&
      !(pendingSyncKb !== null && state.syncKb !== pendingSyncKb && Date.now() < pendingSyncUntil) &&
      document.activeElement !== syncSlider &&
      !draggingSync &&
      Date.now() - syncTouchedAt > 400 &&
      !syncingSync
    ) {
      if (pendingSyncKb !== null && state.syncKb === pendingSyncKb) {
        pendingSyncKb = null;
        pendingSyncUntil = 0;
      }
      syncingSync = true;
      var sp = pctFromValue(state.syncKb, SYNC_AT_LIMIT_KB, SYNC_AT_MAX_KB);
      syncSlider.value = String(sp);
      updateSyncUi(sp);
      syncingSync = false;
    }
    if (
      typeof state.cpuWork === "number" &&
      !(pendingCpuWork !== null && state.cpuWork !== pendingCpuWork && Date.now() < pendingCpuUntil) &&
      document.activeElement !== cpuSlider &&
      !draggingCpu &&
      Date.now() - cpuTouchedAt > 400 &&
      !syncingCpu
    ) {
      if (pendingCpuWork !== null && state.cpuWork === pendingCpuWork) {
        pendingCpuWork = null;
        pendingCpuUntil = 0;
      }
      syncingCpu = true;
      var cp = pctFromValue(state.cpuWork, CPU_AT_HARD, CPU_AT_MAX);
      cpuSlider.value = String(cp);
      updateCpuUi(cp);
      syncingCpu = false;
    }
    if (typeof state.note === "string" && document.activeElement !== noteInput) {
      noteInput.value = state.note;
    }
  }

  function bindState(ch) {
    if (!ch || !ch.onState) return;
    ch.onState(function (state) {
      renderState(state);
    });
    if (ch.getState) {
      try {
        renderState(ch.getState());
      } catch (_) {}
    }
  }

  function bindSliderDrag(
    hitbox,
    slider,
    updateUi,
    scheduleSend,
    setDragging,
    markTouched
  ) {
    if (!hitbox || !slider) return;
    var dragging = false;

    function applyClientX(clientX) {
      var rect = hitbox.getBoundingClientRect();
      if (!rect.width) return;
      var ratio = (clientX - rect.left) / rect.width;
      var min = Number(slider.min || 0);
      var max = Number(slider.max || 100);
      var step = Number(slider.step || 1);
      var raw = min + Math.max(0, Math.min(1, ratio)) * (max - min);
      var stepped = step > 0 ? Math.round(raw / step) * step : raw;
      var next = Math.max(min, Math.min(max, stepped));
      markTouched();
      if (String(next) !== slider.value) {
        slider.value = String(next);
      }
      updateUi(next);
      scheduleSend();
    }

    hitbox.addEventListener("pointerdown", function (event) {
      if (slider.disabled) return;
      dragging = true;
      setDragging(true);
      if (hitbox.setPointerCapture) {
        try {
          hitbox.setPointerCapture(event.pointerId);
        } catch (_) {}
      }
      applyClientX(event.clientX);
      event.preventDefault();
    });

    hitbox.addEventListener("pointermove", function (event) {
      if (!slider.disabled && dragging) {
        applyClientX(event.clientX);
        event.preventDefault();
      }
    });

    function stopDragging(event) {
      dragging = false;
      setDragging(false);
      if (event && hitbox.releasePointerCapture) {
        try {
          hitbox.releasePointerCapture(event.pointerId);
        } catch (_) {}
      }
    }

    hitbox.addEventListener("pointerup", stopDragging);
    hitbox.addEventListener("pointercancel", stopDragging);
    hitbox.addEventListener("lostpointercapture", function () {
      dragging = false;
      setDragging(false);
    });
  }

  async function leaveAll() {
    try {
      if (sdk && sdk.match && sdk.match.leave) await sdk.match.leave();
    } catch (_) {}
    try {
      if (sdk && sdk.lobby && sdk.lobby.leave) await sdk.lobby.leave();
    } catch (_) {}
    setPhase("offline");
    renderState(null);
    setStatus("отключено");
  }

  async function joinLobby() {
    if (!sdk || !sdk.lobby || !sdk.lobby.join) {
      setStatus("lobby SDK недоступен");
      return;
    }
    setStatus("подключение к лобби…");
    try {
      await sdk.lobby.join();
      setPhase("lobby");
      bindState(sdk.lobby);
      if (sdk.lobby.onMatchStarting) {
        sdk.lobby.onMatchStarting(function () {
          setStatus("матч стартует…");
        });
      }
      if (sdk.match && sdk.match.onState) {
        sdk.match.onState(function (state) {
          if (phase !== "match") setPhase("match");
          renderState(state);
        });
      }
      if (sdk.match && sdk.match.onEnded) {
        sdk.match.onEnded(function (reason) {
          setStatus("матч завершён: " + (reason || ""));
          setPhase("offline");
          joinLobby().catch(function (err) {
            setStatus(String(err && err.message ? err.message : err));
          });
        });
      }
      setStatus("лобби подключено");
    } catch (err) {
      setStatus(String(err && err.message ? err.message : err));
      setPhase("offline");
    }
  }

  btnLobby.addEventListener("click", function () {
    joinLobby();
  });
  btnLeave.addEventListener("click", function () {
    leaveAll();
  });
  btnMatch.addEventListener("click", function () {
    send("start", {});
    setStatus("запрос старта матча…");
  });
  btnEnd.addEventListener("click", function () {
    send("end", {});
  });

  memSlider.addEventListener("input", function () {
    var pct = parseInt(memSlider.value, 10) || 0;
    memTouchedAt = Date.now();
    updateMemUi(pct);
    scheduleMemSend();
  });
  bindSliderDrag(
    memSliderHitbox,
    memSlider,
    updateMemUi,
    scheduleMemSend,
    function (value) {
      draggingMem = value;
    },
    function () {
      memTouchedAt = Date.now();
    }
  );
  if (syncSlider) {
    syncSlider.addEventListener("input", function () {
      var pct = parseInt(syncSlider.value, 10) || 0;
      syncTouchedAt = Date.now();
      updateSyncUi(pct);
      scheduleSyncSend();
    });
    bindSliderDrag(
      syncSliderHitbox,
      syncSlider,
      updateSyncUi,
      scheduleSyncSend,
      function (value) {
        draggingSync = value;
      },
      function () {
        syncTouchedAt = Date.now();
      }
    );
  }
  cpuSlider.addEventListener("input", function () {
    var pct = parseInt(cpuSlider.value, 10) || 0;
    cpuTouchedAt = Date.now();
    updateCpuUi(pct);
    scheduleCpuSend();
  });
  bindSliderDrag(
    cpuSliderHitbox,
    cpuSlider,
    updateCpuUi,
    scheduleCpuSend,
    function (value) {
      draggingCpu = value;
    },
    function () {
      cpuTouchedAt = Date.now();
    }
  );

  btnNote.addEventListener("click", function () {
    send("set_note", { note: noteInput.value || "" });
  });
  noteInput.addEventListener("change", function () {
    send("set_note", { note: noteInput.value || "" });
  });

  updateMemUi(0);
  updateSyncUi(0);
  updateCpuUi(0);

  async function boot() {
    if (typeof PlatformSDK === "undefined") {
      playerEl.textContent = "SDK не загрузился";
      setStatus("нет sdk.js");
      return;
    }
    try {
      sdk = await PlatformSDK.init();
      var me = await sdk.getPlayer();
      var name =
        (me && (me.username || me.displayName || me.name)) ||
        (me && me.id ? "Игрок " + String(me.id).slice(0, 6) : "Гость");
      playerEl.textContent = name + (me && me.isGuest ? " (гость)" : "");
      btnLobby.disabled = false;
      setPhase("offline");
      setStatus("нажмите «В лобби»");
    } catch (err) {
      playerEl.textContent =
        "Ошибка SDK: " + (err && err.message ? err.message : err);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();

