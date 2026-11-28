// Reads a public/unlisted YouTube playlist from the server (no API key needed).
export type PlaylistVideo = { id: string; title: string };

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

export function playlistId(input: string): string | null {
  const m = input.match(/[?&]list=([A-Za-z0-9_-]+)/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{10,}$/.test(input.trim()) ? input.trim() : null;
}

function walk(node: any, fn: (o: any) => void) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) { for (const n of node) walk(n, fn); return; }
  fn(node);
  for (const k of Object.keys(node)) walk(node[k], fn);
}

function collect(data: any, out: PlaylistVideo[], seen: Set<string>): string | null {
  let token: string | null = null;
  walk(data, (o) => {
    const r = o.playlistVideoRenderer;
    if (r?.videoId && !seen.has(r.videoId)) {
      seen.add(r.videoId);
      const title = r.title?.runs?.map((x: any) => x.text).join("") ?? r.title?.simpleText ?? "";
      out.push({ id: r.videoId, title: String(title).trim() });
    }
    const t = o.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
    if (t) token = t;
  });
  return token;
}

export async function readPlaylist(id: string): Promise<{ videos: PlaylistVideo[]; error?: string }> {
  const headers = { "user-agent": UA, "accept-language": "en-US,en;q=0.9", cookie: "CONSENT=YES+1; SOCS=CAI" };
  const res = await fetch(`https://www.youtube.com/playlist?list=${id}&hl=en`, { headers, cache: "no-store" });
  if (!res.ok) return { videos: [], error: `YouTube answered ${res.status}.` };
  const html = await res.text();
  const m = html.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});<\/script>/);
  if (!m) return { videos: [], error: "Could not read the playlist page. Is it Unlisted or Public (not Private)?" };
  let data: any;
  try { data = JSON.parse(m[1]); } catch { return { videos: [], error: "Could not read the playlist data." }; }
  const key = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1];
  const version = html.match(/"INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)"/)?.[1] ?? "2.20240101.00.00";
  const videos: PlaylistVideo[] = [];
  const seen = new Set<string>();
  let token = collect(data, videos, seen);
  let pages = 0;
  while (token && key && pages < 30) {
    pages++;
    const r = await fetch(`https://www.youtube.com/youtubei/v1/browse?key=${key}`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ context: { client: { clientName: "WEB", clientVersion: version, hl: "en" } }, continuation: token }),
      cache: "no-store",
    });
    if (!r.ok) break;
    token = collect(await r.json(), videos, seen);
  }
  return { videos };
}
