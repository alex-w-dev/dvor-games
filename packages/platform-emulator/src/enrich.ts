const SDK_SRC_RE =
  /<script([^>]*\s)src=["'](?:https?:\/\/[^"']+\/)?sdk\.js["']([^>]*)>\s*<\/script>/gi;

/** Default: same URL game authors use on prod. Override via DVOR_SDK_URL. */
export const DEFAULT_SDK_URL = "https://dvor-play.ru/sdk.js";

export function enrichPlayHtml(
  html: string,
  opts: { slug: string; sdkUrl: string },
): string {
  const inject = `<script>
window.dvorSdkHost = window;
window.__DVOR_EMULATOR__ = { slug: ${JSON.stringify(opts.slug)} };
</script>
<script src="/emulator-host.js"></script>
<script src="/emulator-reload.js"></script>
<script src=${JSON.stringify(opts.sdkUrl)}></script>`;

  let out = html.replace(SDK_SRC_RE, "");
  // Inject early so classic sdk.js runs before deferred game modules.
  if (/<head[^>]*>/i.test(out)) {
    out = out.replace(/<head[^>]*>/i, (m) => `${m}\n${inject}`);
  } else if (/<body[^>]*>/i.test(out)) {
    out = out.replace(/<body[^>]*>/i, (m) => `${m}\n${inject}`);
  } else {
    out = `${inject}\n${out}`;
  }
  return out;
}
