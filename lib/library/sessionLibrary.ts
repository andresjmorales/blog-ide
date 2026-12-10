/**
 * Library store: session cache + optional Supabase durability when signed in.
 * Preview / unauthenticated mode stays session-only (PDFs in memory).
 */

import { isSupabaseConfigured } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/client";
import { getClientUser } from "@/lib/supabase/currentUser";
import {
  cloudRowToMeta,
  deleteCloudLibraryItem,
  fetchCloudLibraryItems,
  publicUrlForAssetPath,
  uploadCloudLibraryPdf,
  upsertCloudLibraryBibtex,
  upsertCloudLibraryLink,
} from "@/lib/library/cloudLibrary";
import { canonicalizeLibraryUrl } from "@/lib/library/urls";
import {
  beginUploadStatus,
  updateUploadStatus,
} from "@/lib/assets/uploadStatus";
import { classifyStorageError } from "@/lib/assets/errors";

export { canonicalizeLibraryUrl };

export type LibraryKind = "pdf" | "link" | "bibtex";

export type LibraryMeta = {
  id: string;
  kind: LibraryKind;
  name: string;
  /** Present for kind === "link" (and sometimes pdf public URL or a BibTeX url). */
  url?: string;
  assetPath?: string;
  byteSize?: number;
  /** Raw BibTeX entry when kind === "bibtex". */
  bibtex?: string;
  /** Cite key when kind === "bibtex". */
  citeKey?: string;
};

export type LibraryBibtexInput = {
  citeKey: string;
  title: string;
  bibtex: string;
  url?: string;
};

type LibraryPdfEntry = LibraryMeta & {
  kind: "pdf";
  src: string;
  revokeOnClose: boolean;
};

const STORAGE_KEY = "blogide.library.v1";

const fileById = new Map<string, File>();
const srcById = new Map<string, string>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function normalizeMeta(raw: unknown): LibraryMeta[] {
  if (!Array.isArray(raw)) return [];
  const out: LibraryMeta[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id : "";
    const name = typeof record.name === "string" ? record.name : "";
    if (!id || !name) continue;
    if (record.kind === "bibtex") {
      const bibtex = typeof record.bibtex === "string" ? record.bibtex.trim() : "";
      if (!bibtex) continue;
      out.push({
        id,
        kind: "bibtex",
        name,
        url:
          typeof record.url === "string" && record.url.trim()
            ? record.url.trim()
            : undefined,
        bibtex,
        citeKey:
          typeof record.citeKey === "string" && record.citeKey.trim()
            ? record.citeKey.trim()
            : undefined,
        byteSize:
          typeof record.byteSize === "number" ? record.byteSize : undefined,
      });
      continue;
    }
    if (record.kind === "link" || (typeof record.url === "string" && record.url)) {
      const url =
        typeof record.url === "string" && record.url.trim()
          ? record.url.trim()
          : "";
      if (!url) continue;
      out.push({
        id,
        kind: "link",
        name,
        url,
        assetPath:
          typeof record.assetPath === "string" ? record.assetPath : undefined,
        byteSize:
          typeof record.byteSize === "number" ? record.byteSize : undefined,
        bibtex:
          typeof record.bibtex === "string" && record.bibtex.trim()
            ? record.bibtex.trim()
            : undefined,
        citeKey:
          typeof record.citeKey === "string" && record.citeKey.trim()
            ? record.citeKey.trim()
            : undefined,
      });
      continue;
    }
    out.push({
      id,
      kind: "pdf",
      name,
      url: typeof record.url === "string" ? record.url : undefined,
      assetPath:
        typeof record.assetPath === "string" ? record.assetPath : undefined,
      byteSize: typeof record.byteSize === "number" ? record.byteSize : undefined,
    });
  }
  return out;
}

function loadMeta(): LibraryMeta[] {
  if (typeof sessionStorage === "undefined") return [];
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    return normalizeMeta(JSON.parse(raw));
  } catch {
    return [];
  }
}

function saveMeta(entries: LibraryMeta[]) {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    /* quota / private mode */
  }
}

let meta = loadMeta();
let hydratePromise: Promise<void> | null = null;

/** Stable empty snapshot for SSR / useSyncExternalStore. */
const EMPTY_META: LibraryMeta[] = [];

export function subscribeLibrary(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function listLibraryEntries(): LibraryMeta[] {
  return meta;
}

export function getLibraryServerSnapshot(): LibraryMeta[] {
  return EMPTY_META;
}

export function getLibrarySrc(id: string): string | null {
  return srcById.get(id) ?? null;
}

async function signedIn(): Promise<boolean> {
  if (!isSupabaseConfigured()) return false;
  try {
    const supabase = createClient();
    const user = await getClientUser(supabase);
    return Boolean(user);
  } catch {
    return false;
  }
}

/** Pull durable Library rows from Supabase into the session cache. */
export async function hydrateLibraryFromCloud(): Promise<void> {
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    if (!(await signedIn())) return;
    try {
      const rows = await fetchCloudLibraryItems();
      const next: LibraryMeta[] = [];
      for (const row of rows) {
        const entry = cloudRowToMeta(row);
        next.push(entry);
        if (row.kind === "pdf" && row.asset_path) {
          try {
            const src =
              row.url || (await publicUrlForAssetPath(row.asset_path));
            srcById.set(row.id, src);
          } catch {
            /* open will re-resolve */
          }
        } else if (row.kind === "pdf" && row.url) {
          srcById.set(row.id, row.url);
        }
      }
      meta = next;
      saveMeta(meta);
      emit();
    } catch {
      /* keep session cache */
    }
  })();
  try {
    await hydratePromise;
  } finally {
    hydratePromise = null;
  }
}

export function addLibraryPdf(file: File): LibraryPdfEntry {
  const id = `lib:${crypto.randomUUID()}`;
  const src = URL.createObjectURL(file);
  const name = file.name.trim() || "document.pdf";
  fileById.set(id, file);
  srcById.set(id, src);
  meta = [...meta.filter((e) => e.id !== id), { id, kind: "pdf", name }];
  saveMeta(meta);
  emit();
  return { id, kind: "pdf", name, src, revokeOnClose: true };
}

/** Prefer cloud upload when signed in; otherwise session-only. */
export async function addLibraryPdfDurable(file: File): Promise<LibraryPdfEntry> {
  if (await signedIn()) {
    const statusId = beginUploadStatus("uploading", "Uploading PDF…");
    try {
      const { row, src } = await uploadCloudLibraryPdf(file, {
        onProgress: (progress) => {
          updateUploadStatus(statusId, {
            phase: "uploading",
            progress: progress.percent,
            message: `Uploading PDF… ${progress.percent}%`,
          });
        },
      });
      updateUploadStatus(statusId, {
        phase: "done",
        progress: 100,
        message: "PDF uploaded to Library.",
      });
      srcById.set(row.id, src);
      const entry = cloudRowToMeta(row);
      meta = [...meta.filter((e) => e.id !== entry.id), entry];
      saveMeta(meta);
      emit();
      return {
        id: entry.id,
        kind: "pdf",
        name: entry.name,
        src,
        revokeOnClose: false,
        url: entry.url,
        assetPath: entry.assetPath,
        byteSize: entry.byteSize,
      };
    } catch (err) {
      updateUploadStatus(statusId, {
        phase: "error",
        message:
          err instanceof Error
            ? classifyStorageError(err)
            : "Could not upload PDF.",
      });
      throw err;
    }
  }
  return addLibraryPdf(file);
}

export function findLibraryLinkByUrl(raw: string): LibraryMeta | null {
  const canonical = canonicalizeLibraryUrl(raw);
  if (!canonical) return null;
  return (
    meta.find(
      (entry) =>
        entry.kind === "link" &&
        entry.url &&
        canonicalizeLibraryUrl(entry.url) === canonical
    ) ?? null
  );
}

export function isLibraryLink(raw: string): boolean {
  return findLibraryLinkByUrl(raw) != null;
}

export function addLibraryLink(input: {
  url: string;
  title?: string;
  bibtex?: string;
  citeKey?: string;
}): LibraryMeta {
  const canonical = canonicalizeLibraryUrl(input.url);
  const url = canonical || input.url.trim();
  const id = `lib-link:${url}`;
  const previous = meta.find(
    (entry) =>
      entry.kind === "link" &&
      entry.url &&
      canonicalizeLibraryUrl(entry.url) === url
  );
  const name = (input.title || previous?.name || url).trim() || url;
  const bibtex = input.bibtex?.trim() || previous?.bibtex;
  const citeKey = input.citeKey?.trim() || previous?.citeKey;
  const entry: LibraryMeta = {
    id: previous?.id ?? id,
    kind: "link",
    name,
    url,
    bibtex,
    citeKey,
    assetPath: previous?.assetPath,
    byteSize: previous?.byteSize,
  };
  meta = [
    ...meta.filter(
      (e) =>
        e.id !== id &&
        !(e.kind === "link" && e.url && canonicalizeLibraryUrl(e.url) === url)
    ),
    entry,
  ];
  saveMeta(meta);
  emit();
  return entry;
}

function replaceMetaEntry(entry: LibraryMeta, sameAs: (item: LibraryMeta) => boolean) {
  meta = [...meta.filter((item) => item.id !== entry.id && !sameAs(item)), entry];
  saveMeta(meta);
  emit();
}

function sameBibtexKey(citeKey: string) {
  return (item: LibraryMeta) =>
    item.kind === "bibtex" &&
    (item.citeKey === citeKey || item.id === `lib-bibtex:${citeKey}`);
}

export function addLibraryBibtex(input: LibraryBibtexInput): LibraryMeta {
  const citeKey = input.citeKey.trim();
  const bibtex = input.bibtex.trim();
  const title = (input.title || citeKey).trim() || citeKey;
  const url = input.url?.trim() || undefined;
  const id = `lib-bibtex:${citeKey}`;
  const existing = meta.find(sameBibtexKey(citeKey));
  const entry: LibraryMeta = {
    id: existing?.id ?? id,
    kind: "bibtex",
    name: title,
    url,
    bibtex,
    citeKey,
    byteSize: new TextEncoder().encode(bibtex).length,
  };
  replaceMetaEntry(entry, sameBibtexKey(citeKey));
  return entry;
}

export async function addLibraryBibtexDurable(
  input: LibraryBibtexInput
): Promise<LibraryMeta> {
  const optimistic = addLibraryBibtex(input);
  if (await signedIn()) {
    const row = await upsertCloudLibraryBibtex(input);
    const entry = cloudRowToMeta(row);
    replaceMetaEntry(entry, (item) =>
      item.id === optimistic.id || sameBibtexKey(input.citeKey.trim())(item)
    );
    return entry;
  }
  return optimistic;
}

export async function addLibraryBibtexEntriesDurable(
  inputs: LibraryBibtexInput[]
): Promise<LibraryMeta[]> {
  const out: LibraryMeta[] = [];
  for (const input of inputs) {
    out.push(await addLibraryBibtexDurable(input));
  }
  return out;
}

export async function addLibraryLinkDurable(input: {
  url: string;
  title?: string;
  bibtex?: string;
  citeKey?: string;
}): Promise<LibraryMeta> {
  if (await signedIn()) {
    const row = await upsertCloudLibraryLink(input);
    const entry = cloudRowToMeta(row);
    meta = [
      ...meta.filter(
        (e) =>
          e.id !== entry.id &&
          !(
            e.kind === "link" &&
            e.url &&
            canonicalizeLibraryUrl(e.url) === canonicalizeLibraryUrl(entry.url || "")
          )
      ),
      entry,
    ];
    saveMeta(meta);
    emit();
    return entry;
  }
  return addLibraryLink(input);
}

export function toggleLibraryLink(input: {
  url: string;
  title?: string;
  bibtex?: string;
  citeKey?: string;
}): { added: boolean; entry: LibraryMeta | null } {
  const existing = findLibraryLinkByUrl(input.url);
  if (existing) {
    void removeLibraryEntryDurable(existing.id);
    return { added: false, entry: null };
  }
  const optimistic = addLibraryLink(input);
  void (async () => {
    if (await signedIn()) {
      try {
        const row = await upsertCloudLibraryLink({
          url: input.url,
          title: input.title,
          bibtex: input.bibtex,
          citeKey: input.citeKey,
        });
        const entry = cloudRowToMeta(row);
        meta = [
          ...meta.filter(
            (e) =>
              e.id !== optimistic.id &&
              e.id !== entry.id &&
              !(
                e.kind === "link" &&
                e.url &&
                canonicalizeLibraryUrl(e.url) ===
                  canonicalizeLibraryUrl(entry.url || "")
              )
          ),
          entry,
        ];
        saveMeta(meta);
        emit();
      } catch {
        /* keep optimistic session entry */
      }
    }
  })();
  return { added: true, entry: optimistic };
}

export async function toggleLibraryLinkDurable(input: {
  url: string;
  title?: string;
  bibtex?: string;
  citeKey?: string;
}): Promise<{ added: boolean; entry: LibraryMeta | null }> {
  const existing = findLibraryLinkByUrl(input.url);
  if (existing) {
    await removeLibraryEntryDurable(existing.id);
    return { added: false, entry: null };
  }
  const entry = await addLibraryLinkDurable(input);
  return { added: true, entry };
}

export function removeLibraryEntry(id: string): void {
  const src = srcById.get(id);
  if (src?.startsWith("blob:")) {
    try {
      URL.revokeObjectURL(src);
    } catch {
      /* ignore */
    }
  }
  srcById.delete(id);
  fileById.delete(id);
  meta = meta.filter((e) => e.id !== id);
  saveMeta(meta);
  emit();
}

export async function removeLibraryEntryDurable(id: string): Promise<void> {
  removeLibraryEntry(id);
  if (await signedIn()) {
    try {
      await deleteCloudLibraryItem(id);
    } catch {
      /* session already cleared */
    }
  }
}

/** Resolve a PDF src for opening a pin (cloud URL or local blob). */
export async function resolveLibraryPdfSrc(
  entry: LibraryMeta
): Promise<string | null> {
  const cached = getLibrarySrc(entry.id);
  if (cached) return cached;
  if (entry.url && entry.kind === "pdf") {
    srcById.set(entry.id, entry.url);
    return entry.url;
  }
  if (entry.assetPath) {
    const src = await publicUrlForAssetPath(entry.assetPath);
    srcById.set(entry.id, src);
    return src;
  }
  return null;
}
