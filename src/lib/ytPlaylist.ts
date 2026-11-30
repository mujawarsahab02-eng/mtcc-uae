// Reads a public/unlisted YouTube playlist from the server (no API key needed).
export type PlaylistVideo = { id: string; title: string };

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const PUBLIC_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
const headers = { "user-agent": UA, "accept-language": "en-US,en;q=0.9", cookie: "CONSENT=YES+1; SOCS=CAI" };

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

const text = (t: any): string => (t?.runs ? t.runs.map((x: any) => x.text).join("") : t?.simpleText ?? t?.content ?? "");

function collect(data: any, out: PlaylistVideo[], seen: Set<string>): string | null {
  let token: string | null = null;
  const add = (id: any, title: string) => {
    if (typeof id === "string" && /^[A-Za-z0-9_-]{11}$/.test(id) && !seen.has(id)) {
      seen.add(id);
      out.push({ id, title: String(title).trim() });
    }
  };
  walk(data, (o) => {
    if (o.playlistVideoRenderer) add(o.playlistVideoRenderer.videoId, text(o.playlistVideoRenderer.title));
    if (o.playlistPanelVideoRenderer) add(o.playlistPanelVideoRenderer.videoId, text(o.playlistPanelVideoRenderer.title));
    if (o.lockupViewModel && String(o.lockupViewModel.contentType ?? "").includes("VIDEO")) {
      add(o.lockupViewModel.contentId, text(o.lockupViewModel.metadata?.lockupMetadataViewModel?.title));
    }
    const t = o.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
    if (t) token = t;
  });
  return token;
}

async function browse(body: any, key: string, version: string): Promise<any | null> {
  const r = await fetch(`https://www.youtube.com/youtubei/v1/browse?key=${key}`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ context: { client: { clientName: "WEB", clientVersion: version, hl: "en", gl: "AE" } }, ...body }),
    cache: "no-store",
  });
  return r.ok ? r.json() : null;
}

async function pages(first: any, videos: PlaylistVideo[], seen: Set<string>, key: string, version: string) {
  let token = collect(first, videos, seen);
  let n = 0;
  while (token && n < 40) {
    n++;
    const j = await browse({ continuation: token }, key, version);
    if (!j) break;
    token = collect(j, videos, seen);
  }
}

export async function readPlaylist(id: string): Promise<{ videos: PlaylistVideo[]; error?: string }> {
  const videos: PlaylistVideo[] = [];
  const seen = new Set<string>();
  let key = PUBLIC_KEY;
  let version = "2.20250101.00.00";
  const notes: string[] = [];

  // 1) the playlist page itself
  try {
    const res = await fetch(`https://www.youtube.com/playlist?list=${id}&hl=en&gl=AE`, { headers, cache: "no-store" });
    const html = await res.text();
    key = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1] ?? key;
    version = html.match(/"INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)"/)?.[1] ?? version;
    const m = html.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});<\/script>/);
    notes.push(`page ${res.status}, ${html.length} bytes, data ${m ? "yes" : "no"}`);
    if (m) {
      try { await pages(JSON.parse(m[1]), videos, seen, key, version); } catch { notes.push("page data unreadable"); }
    } else {
      notes.push(/consent|before you continue/i.test(html) ? "consent page" : /unusual traffic|not a bot/i.test(html) ? "bot check" : "no data");
    }
  } catch (e: any) { notes.push("page failed: " + (e?.message ?? e)); }

  // 2) ask YouTube's own browse endpoint directly
  if (!videos.length) {
    try {
      const j = await browse({ browseId: "VL" + id }, key, version);
      notes.push(`browse ${j ? "ok" : "refused"}`);
      if (j) await pages(j, videos, seen, key, version);
    } catch (e: any) { notes.push("browse failed: " + (e?.message ?? e)); }
  }

  // 3) the playlist's public feed (newest 15 only)
  if (!videos.length) {
    try {
      const r = await fetch(`https://www.youtube.com/feeds/videos.xml?playlist_id=${id}`, { headers, cache: "no-store" });
      notes.push(`feed ${r.status}`);
      if (r.ok) {
        const xml = await r.text();
        for (const e of Array.from(xml.matchAll(/<entry>[\s\S]*?<yt:videoId>([\w-]{11})<\/yt:videoId>[\s\S]*?<title>([\s\S]*?)<\/title>/g))) {
          if (!seen.has(e[1])) { seen.add(e[1]); videos.push({ id: e[1], title: e[2].replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').trim() }); }
        }
      }
    } catch (e: any) { notes.push("feed failed: " + (e?.message ?? e)); }
  }

  if (!videos.length) return { videos, error: `No videos found in that playlist. (${notes.join("; ")})` };
  return { videos };
}
