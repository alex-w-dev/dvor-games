/**
 * Live reload for /play/:slug while platform-emulator watches game sources.
 */
(function () {
  var meta = window.__DVOR_EMULATOR__ || {};
  var slug = meta.slug || "";
  if (!slug || typeof EventSource === "undefined") return;

  var es = new EventSource(
    "/__reload?slug=" + encodeURIComponent(slug),
  );
  es.onmessage = function () {
    location.reload();
  };
  es.onerror = function () {
    /* browser reconnects EventSource automatically */
  };
})();
