/**
 * Whether a browser sent this request on behalf of another website. The API has no login, so
 * without this check any page open in the user's browser could drive the espresso machine: even
 * an <img> can, because the machine's own actions are plain GETs. Tools like curl and Home
 * Assistant send neither header and are unaffected.
 */
export function isCrossSite(request: Request): boolean {
  if (request.headers.get("sec-fetch-site") === "cross-site") return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== (request.headers.get("host") ?? new URL(request.url).host);
  } catch {
    return true; // "null": a sandboxed or local page
  }
}
