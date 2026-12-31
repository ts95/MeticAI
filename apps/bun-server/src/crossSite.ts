/**
 * Whether a browser sent this request on behalf of another website. The API has no login, so
 * without this check any page open in the user's browser could drive the espresso machine: even
 * an <img> can, because the machine's own actions are plain GETs. Tools like curl and Home
 * Assistant send neither header and are unaffected.
 */
export function isCrossSite(request: Request): boolean {
  // "none" is the user typing the address. "same-site" is another host of the same domain.
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== (request.headers.get("host") ?? new URL(request.url).host);
  } catch {
    return true; // "null": a sandboxed or local page
  }
}
