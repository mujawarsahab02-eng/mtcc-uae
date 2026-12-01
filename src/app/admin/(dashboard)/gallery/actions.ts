"use server";

import { createClient } from "@/lib/supabase/server";
import { getCurrentProfile } from "@/lib/supabase/profile";
import { SETTINGS_EDIT_ROLES } from "@/lib/constants";
import { GALLERY_CATEGORIES, youtubeId } from "@/lib/gallery";
import { revalidatePath } from "next/cache";

async function guard(): Promise<string | null> {
  const profile = await getCurrentProfile();
  if (!profile || !SETTINGS_EDIT_ROLES.includes(profile.role)) return "Only Super Admin or Tournament Admin can manage the gallery.";
  return null;
}

function refresh() {
  revalidatePath("/admin/gallery");
  revalidatePath("/gallery");
  revalidatePath("/");
}

// Camera file names (C0189, IMG_1234, MVI_0042, DSC01234, VID_2026...) make poor captions.
const isCameraName = (t: string) => /^(?:[A-Z]{1,4}[_-]?\d{3,}|\d{3,}|(?:PXL|VID|MOV|IMG|MVI|DSC|GOPR)[_-]?\w*)(?:\.\w{2,4})?$/i.test(t.trim());
const niceTitle = (t?: string | null) => (t && !isCameraName(t) ? t.trim() : null);

const cleanCategory = (c: string) => ((GALLERY_CATEGORIES as readonly string[]).includes(c) ? c : "Other");

export async function addGalleryPhotos(
  rows: { id: string; path: string; thumb_path: string; width: number; height: number; category: string; title?: string | null; featured?: boolean }[]
): Promise<any> {
  const denied = await guard();
  if (denied) return { error: denied };
  if (!rows.length) return { ok: true };
  const supabase: any = createClient();
  const { error } = await supabase.from("gallery_items").insert(
    rows.map((r) => ({
      id: r.id,
      kind: "photo",
      category: cleanCategory(r.category),
      title: r.title?.trim() || null,
      path: r.path,
      thumb_path: r.thumb_path,
      width: r.width,
      height: r.height,
      featured: !!r.featured,
    }))
  );
  if (error) return { error: error.message };
  refresh();
  return { ok: true };
}

export async function addGalleryVideo(url: string, title: string): Promise<any> {
  const denied = await guard();
  if (denied) return { error: denied };
  const link = url.trim();
  if (!/^https?:\/\//i.test(link)) return { error: "Paste the full video link, starting with https://" };
  const vid = youtubeId(link);
  const isInsta = /instagram\.com\//i.test(link);
  if (!vid && !isInsta) return { error: "Only YouTube and Instagram links are supported." };
  const supabase: any = createClient();
  const { error } = await supabase.from("gallery_items").insert({
    kind: "video",
    category: "Videos",
    title: title.trim() || null,
    video_url: link,
    video_id: vid,
    featured: false,
  });
  if (error) return { error: error.message };
  refresh();
  return { ok: true };
}

export async function updateGalleryItem(id: string, patch: { category?: string; title?: string | null; featured?: boolean; hidden?: boolean }): Promise<any> {
  const denied = await guard();
  if (denied) return { error: denied };
  const clean: Record<string, any> = {};
  if (patch.category !== undefined) clean.category = cleanCategory(patch.category);
  if (patch.title !== undefined) clean.title = patch.title?.trim() || null;
  if (patch.featured !== undefined) clean.featured = patch.featured;
  if (patch.hidden !== undefined) clean.hidden = patch.hidden;
  const supabase: any = createClient();
  const { error } = await supabase.from("gallery_items").update(clean).eq("id", id);
  if (error) return { error: error.message };
  refresh();
  return { ok: true };
}

// Bulk actions for long lists (for example the photographer's folder).
export async function bulkGallery(ids: string[], op: "hide" | "show" | "delete" | "category", value?: string): Promise<any> {
  const denied = await guard();
  if (denied) return { error: denied };
  if (!ids.length) return { ok: true };
  const supabase: any = createClient();
  if (op === "delete") {
    const { data: rows } = await supabase.from("gallery_items").select("id, path, thumb_path").in("id", ids);
    const files = (rows ?? []).flatMap((r: any) => [r.path, r.thumb_path]).filter(Boolean);
    if (files.length) await supabase.storage.from("gallery").remove(files);
    const { error } = await supabase.from("gallery_items").delete().in("id", ids);
    if (error) return { error: error.message };
  } else {
    const patch = op === "hide" ? { hidden: true } : op === "show" ? { hidden: false } : { category: cleanCategory(value || "Other") };
    const { error } = await supabase.from("gallery_items").update(patch).in("id", ids);
    if (error) return { error: error.message };
  }
  refresh();
  return { ok: true };
}

// Read a YouTube playlist and say which videos are not on the site yet.
export async function previewPlaylist(url: string): Promise<any> {
  const denied = await guard();
  if (denied) return { error: denied };
  const { playlistId, readPlaylist } = await import("@/lib/ytPlaylist");
  const id = playlistId(url);
  if (!id) return { error: "Paste the full playlist link (it contains list=...)." };
  const { videos, error } = await readPlaylist(id);
  if (error) return { error };
  if (!videos.length) return { error: "No videos found in that playlist." };
  const supabase: any = createClient();
  const { data } = await supabase.from("gallery_items").select("video_id").eq("kind", "video");
  const have = new Set((data ?? []).map((r: any) => r.video_id));
  const fresh = videos.filter((v) => !have.has(v.id));
  return { ok: true, total: videos.length, fresh };
}

export async function importPlaylistVideos(videos: { id: string; title: string }[]): Promise<any> {
  const denied = await guard();
  if (denied) return { error: denied };
  const supabase: any = createClient();
  const clean = videos.filter((v) => /^[A-Za-z0-9_-]{11}$/.test(v.id));
  const t0 = Date.now();
  for (let i = 0; i < clean.length; i += 50) {
    const rows = clean.slice(i, i + 50).map((v, j) => ({
      kind: "video",
      category: "Videos",
      title: niceTitle(v.title),
      video_url: `https://youtu.be/${v.id}`,
      video_id: v.id,
      featured: false,
      created_at: new Date(t0 + (i + j) * 1000).toISOString(),
    }));
    const { error } = await supabase.from("gallery_items").insert(rows);
    if (error) return { error: error.message };
  }
  refresh();
  return { ok: true, added: clean.length };
}

// Vertical videos are stored as 9x16, horizontal as 16x9 (the width/height columns).
export async function setVideoShape(ids: string[], shape: "vertical" | "horizontal"): Promise<any> {
  const denied = await guard();
  if (denied) return { error: denied };
  if (!ids.length) return { ok: true };
  const supabase: any = createClient();
  const dims = shape === "vertical" ? { width: 9, height: 16 } : { width: 16, height: 9 };
  const { error } = await supabase.from("gallery_items").update(dims).in("id", ids).eq("kind", "video");
  if (error) return { error: error.message };
  refresh();
  return { ok: true };
}

// Asks YouTube for each video's shape (its embed size is taller than wide for vertical videos).
export async function detectVideoShapes(ids: string[]): Promise<any> {
  const denied = await guard();
  if (denied) return { error: denied };
  const supabase: any = createClient();
  const { data } = await supabase.from("gallery_items").select("id, video_id").in("id", ids.slice(0, 60)).eq("kind", "video");
  const rows: { id: string; video_id: string | null }[] = data ?? [];
  const found: { id: string; shape: "vertical" | "horizontal" }[] = [];
  let failed = 0;
  let next = 0;
  async function worker() {
    while (next < rows.length) {
      const r = rows[next++];
      if (!r.video_id) { failed++; continue; }
      try {
        const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://youtu.be/${r.video_id}`)}&format=json`, { cache: "no-store" });
        if (!res.ok) { failed++; continue; }
        const j: any = await res.json();
        if (j.width && j.height) found.push({ id: r.id, shape: j.height > j.width ? "vertical" : "horizontal" });
        else failed++;
      } catch { failed++; }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
  const v = found.filter((f) => f.shape === "vertical").map((f) => f.id);
  const h = found.filter((f) => f.shape === "horizontal").map((f) => f.id);
  if (v.length) await supabase.from("gallery_items").update({ width: 9, height: 16 }).in("id", v);
  if (h.length) await supabase.from("gallery_items").update({ width: 16, height: 9 }).in("id", h);
  refresh();
  return { ok: true, vertical: v.length, horizontal: h.length, failed };
}

// Paste many YouTube links (one per line). Titles and shapes are fetched from YouTube.
export async function addVideosFromLinks(text: string): Promise<any> {
  const denied = await guard();
  if (denied) return { error: denied };
  const ids: string[] = [];
  const seenIds = new Set<string>();
  for (const line of text.split(/\s+/)) {
    const id = youtubeId(line.trim());
    if (id && !seenIds.has(id)) { seenIds.add(id); ids.push(id); }
  }
  if (!ids.length) return { error: "No YouTube links found. Paste one link per line." };
  if (ids.length > 150) return { error: "Please paste at most 150 links at a time." };
  const supabase: any = createClient();
  const { data } = await supabase.from("gallery_items").select("video_id").eq("kind", "video");
  const have = new Set((data ?? []).map((r: any) => r.video_id));
  const fresh = ids.filter((i) => !have.has(i));
  const info: Record<string, { title: string; vertical: boolean } | null> = {};
  let next = 0;
  async function worker() {
    while (next < fresh.length) {
      const id = fresh[next++];
      try {
        const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://youtu.be/${id}`)}&format=json`, { cache: "no-store" });
        if (!res.ok) { info[id] = null; continue; }
        const j: any = await res.json();
        info[id] = { title: String(j.title ?? "").trim(), vertical: (j.height ?? 0) > (j.width ?? 0) };
      } catch { info[id] = null; }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
  const t0 = Date.now();
  const rows = fresh.map((id, k) => {
    const x = info[id];
    return {
      kind: "video",
      category: "Videos",
      title: niceTitle(x?.title),
      video_url: `https://youtu.be/${id}`,
      video_id: id,
      width: x?.vertical ? 9 : 16,
      height: x?.vertical ? 16 : 9,
      featured: false,
      created_at: new Date(t0 + k * 1000).toISOString(),
    };
  });
  if (rows.length) {
    const { error } = await supabase.from("gallery_items").insert(rows);
    if (error) return { error: error.message };
  }
  refresh();
  const noTitle = fresh.filter((id) => !info[id]).length;
  return { ok: true, added: rows.length, already: ids.length - fresh.length, noTitle };
}

// Checks hidden videos with YouTube. Every video that now plays is shown, with its shape and title filled in.
export async function showPlayableVideos(ids: string[]): Promise<any> {
  const denied = await guard();
  if (denied) return { error: denied };
  const supabase: any = createClient();
  const { data } = await supabase.from("gallery_items").select("id, video_id, title").in("id", ids.slice(0, 40)).eq("kind", "video").eq("hidden", true);
  const rows: { id: string; video_id: string | null; title: string | null }[] = data ?? [];
  let shown = 0;
  let waiting = 0;
  const codes: Record<string, number> = {};
  let next = 0;
  async function worker() {
    while (next < rows.length) {
      const r = rows[next++];
      if (!r.video_id) { waiting++; continue; }
      try {
        const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://youtu.be/${r.video_id}`)}&format=json`, { cache: "no-store" });
        if (!res.ok) { waiting++; codes[String(res.status)] = (codes[String(res.status)] ?? 0) + 1; continue; }
        const j: any = await res.json();
        const vertical = (j.height ?? 0) > (j.width ?? 0);
        const patch: Record<string, any> = { hidden: false, width: vertical ? 9 : 16, height: vertical ? 16 : 9 };
        if (!r.title) { const t = niceTitle(j.title); if (t) patch.title = t; }
        await supabase.from("gallery_items").update(patch).eq("id", r.id);
        shown++;
      } catch { waiting++; codes.error = (codes.error ?? 0) + 1; }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
  refresh();
  return { ok: true, shown, waiting, codes };
}
