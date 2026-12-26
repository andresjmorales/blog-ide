import { createClient } from "@/lib/supabase/client";
import { getClientUser } from "@/lib/supabase/currentUser";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { normalizeHarperDictionary } from "@/lib/editor/harper/dictionary";
import { normalizeHarperDisabledKinds } from "@/lib/editor/harper/kinds";
import { normalizeCustomActions, type CustomAiAction } from "@/lib/ai/customActions";
import type { MobileStartSurface } from "@/lib/mobile/surface";
import {
  DEFAULT_PANEL_LAYOUT,
  panelLayoutFromLegacy,
  type PanelLayout,
} from "@/lib/panels/layout";
import { normalizeSiteUrl } from "@/lib/siteRelative";
import {
  DEFAULT_TOOLBAR_LAYOUT,
  normalizeToolbarLayout,
  type ToolbarLayout,
} from "@/lib/editor/toolbarLayout";

export type SidenoteLayout = "anchored" | "sticky";
/** Where footnote bodies are listed: margin rail, a Notes section, or both. */
export type FootnoteDisplay = "rail" | "end" | "both";

/** Rich-text markdown typing shortcuts (TipTap input rules). */
export type MarkdownTypingShortcuts = "conservative" | "full";

export type EditorPrefs = {
  leftWidth?: number; // px
  rightWidth?: number; // px
  leftOpen?: boolean;
  rightOpen?: boolean;
  /** @deprecated Prefer panelLayout — kept for mobile drawers / migration. */
  rightTab?: "library" | "ai" | (string & {});
  /** @deprecated Prefer panelLayout.visible.shell */
  shellOpen?: boolean;
  /** Desktop Shell / bottom dock height in px. */
  shellHeight?: number;
  /** IDE dock layout (Files / AI / Shell). */
  panelLayout?: PanelLayout;
  /** @deprecated Read once to migrate into mobileStartSurface. */
  mobileOpenShell?: boolean;
  /** Phone launch surface: last used, Editor, or Notes. */
  mobileStartSurface?: MobileStartSurface;
  /** Outline shown beside the prose; null follows the window's width. */
  outlineOpen?: boolean | null;
  /** Show margin sidenotes beside the prose. */
  sidenotes?: boolean;
  /** Word goals by essay id. Kept here so they never reach the markdown. */
  wordGoals?: Record<string, number>;
  /** Anchored beside each mark, or a scrollable rail of all notes. */
  sidenoteLayout?: SidenoteLayout;
  /**
   * Margin rail (default), a collapsible Notes section after the essay that
   * scrolls with it, or both (the section starts collapsed).
   */
  footnoteDisplay?: FootnoteDisplay;
  /** Notes section open/closed; null follows footnoteDisplay's default. */
  endnotesExpanded?: boolean | null;
  /** Open the footnote editor card on superscript hover. */
  footnoteOpenOnHover?: boolean;
  /** Include footnote bodies in the outline word count. */
  wordCountFootnotes?: boolean;
  /**
   * Reserved: OG chrome on the link edit bubble (Open / Pin and read here / Library).
   * Currently always on in DocumentEditor; pref kept for future toggle.
   */
  linkPreviews?: boolean;
  /** Browser spellcheck in the editor (off by default). */
  spellcheckEnabled?: boolean;
  /** Default BCP-47 language tags when a document has none set. */
  spellcheckLanguages?: string[];
  /**
   * House dash style for Copyedit (check + converter) and citation defaults.
   * Chicago: closed em dash; MLA: spaced en dash; AP: spaced em dash.
   */
  dashStyle?: "chicago" | "mla" | "ap";
  /**
   * Markdown auto-transforms while typing in rich text.
   * `conservative` (default): lists, headings, code only.
   * `full`: also bold/italic/strike/blockquote/HR from markdown punctuation.
   */
  markdownTypingShortcuts?: MarkdownTypingShortcuts;
  /**
   * TipTap Typography while typing: curly quotes, `--` → em dash, `...` →
   * ellipsis, arrows, and a few symbols. Independent of the Copyedit panel.
   * Default on. Immediate Backspace / Ctrl+Z restores the original characters.
   */
  typography?: boolean;
  /**
   * @deprecated Use `typography`. Still read when merging older saved prefs.
   */
  smartQuotes?: boolean;
  /**
   * Opt-in fetch(bible): highlight English scripture references and open a
   * pinned Berean Standard Bible reader. Off by default.
   */
  fetchBibleEnabled?: boolean;
  /** Width (px) of the editable markdown pane in split view. */
  markdownSplitWidth?: number;
  /** Split view: scrolling either pane keeps the other on the same passage. */
  markdownSplitSyncScroll?: boolean;
  /**
   * When true, overflow offers “Markdown only” (full-pane source) and narrow
   * viewports may auto-open that mode. Default off: View raw markdown → split.
   */
  allowMarkdownOnly?: boolean;
  /**
   * Harper lint_kind values to skip (e.g. "Readability"). Empty = all kinds.
   * Synced per-user with editor_prefs.
   */
  harperDisabledKinds?: string[];
  /**
   * Extra dictionary words for Harper (Add to dictionary). Synced per-user
   * with editor_prefs and used across every essay.
   */
  harperDictionary?: string[];
  /**
   * Essay formatting toolbar order: visible items, dividers, and the Aa+
   * overflow folder. Missing ids become unused chips in Settings → Toolbar.
   */
  toolbarLayout?: ToolbarLayout;
  /**
   * The writer's main site, e.g. `https://example.com`. Site-relative links
   * and images (`/writing/…`) resolve against it in the editor and become
   * absolute URLs on copy, export, and publish. Empty = leave them as-is.
   */
  siteUrl?: string;
  /** The writer's own AI assistant quick actions. */
  aiActions?: CustomAiAction[];
  /**
   * Ask before the tab closes when it holds finished AI chats, which closing
   * clears. Off by default. A reply still streaming always asks.
   */
  confirmCloseAiChats?: boolean;
};

export const DEFAULT_EDITOR_PREFS: Required<EditorPrefs> = {
  leftWidth: 240,
  rightWidth: 320,
  leftOpen: true,
  rightOpen: true,
  rightTab: "library",
  shellOpen: false,
  shellHeight: 220,
  panelLayout: DEFAULT_PANEL_LAYOUT,
  mobileOpenShell: true,
  mobileStartSurface: "last",
  outlineOpen: null,
  sidenotes: true,
  wordGoals: {},
  sidenoteLayout: "sticky",
  footnoteDisplay: "rail",
  endnotesExpanded: null,
  footnoteOpenOnHover: true,
  wordCountFootnotes: true,
  linkPreviews: false,
  spellcheckEnabled: false,
  spellcheckLanguages: ["en-US"],
  dashStyle: "chicago",
  markdownTypingShortcuts: "conservative",
  typography: true,
  smartQuotes: true,
  fetchBibleEnabled: false,
  markdownSplitWidth: 480,
  markdownSplitSyncScroll: true,
  allowMarkdownOnly: false,
  harperDisabledKinds: [],
  harperDictionary: [],
  toolbarLayout: DEFAULT_TOOLBAR_LAYOUT,
  siteUrl: "",
  aiActions: [],
  confirmCloseAiChats: false,
};

const LOCAL_KEY = "blogide.editorPrefs";

/**
 * With Files and Library docked, the outline and the footnote rail leave a
 * laptop only a sliver for the essay. Below these widths they start closed.
 */
const OUTLINE_MIN_WINDOW = 1600;
const SIDENOTES_MIN_WINDOW = 1400;

export function loadLocalPrefs(): EditorPrefs {
  if (typeof window === "undefined") return {};
  // Only until the person chooses: a saved choice overrides it.
  const byWidth: EditorPrefs =
    window.innerWidth < SIDENOTES_MIN_WINDOW ? { sidenotes: false } : {};
  try {
    return { ...byWidth, ...JSON.parse(localStorage.getItem(LOCAL_KEY) ?? "{}") };
  } catch {
    return byWidth;
  }
}

export function outlineStartsOpen(saved: boolean | null): boolean {
  if (saved != null) return saved;
  return typeof window === "undefined" || window.innerWidth >= OUTLINE_MIN_WINDOW;
}

const MAX_WORD_GOAL = 1_000_000;

/** A goal as typed ("1,500"), or null for none. */
export function parseWordGoal(text: string): number | null {
  const goal = Number(text.replace(/[\s,.]/g, ""));
  return Number.isInteger(goal) && goal > 0 ? Math.min(goal, MAX_WORD_GOAL) : null;
}

function normalizeWordGoals(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      ([, goal]) => Number.isInteger(goal) && goal > 0 && goal <= MAX_WORD_GOAL
    )
  );
}

function normalizeMobileStartSurface(
  partial: EditorPrefs
): MobileStartSurface {
  const value = partial.mobileStartSurface;
  if (value === "last" || value === "editor" || value === "notes") return value;
  // "Open Notes on phone" switched off meant "open the editor".
  if (partial.mobileOpenShell === false) return "editor";
  return DEFAULT_EDITOR_PREFS.mobileStartSurface;
}

export function normalizeFootnoteDisplay(value: unknown): FootnoteDisplay {
  return value === "end" || value === "both" ? value : "rail";
}

/** Whether the Notes section starts open for this display mode. */
export function endnotesOpenByDefault(display: FootnoteDisplay): boolean {
  return display === "end";
}

export function mergePrefs(partial: EditorPrefs = {}): Required<EditorPrefs> {
  const merged = { ...DEFAULT_EDITOR_PREFS, ...partial };
  const typography =
    partial.typography ??
    partial.smartQuotes ??
    DEFAULT_EDITOR_PREFS.typography;
  const panelLayout = panelLayoutFromLegacy({
    ...merged,
    panelLayout: partial.panelLayout ?? merged.panelLayout,
  });
  return {
    ...merged,
    mobileStartSurface: normalizeMobileStartSurface(partial),
    footnoteDisplay: normalizeFootnoteDisplay(merged.footnoteDisplay),
    endnotesExpanded:
      typeof merged.endnotesExpanded === "boolean" ? merged.endnotesExpanded : null,
    outlineOpen: typeof merged.outlineOpen === "boolean" ? merged.outlineOpen : null,
    wordGoals: normalizeWordGoals(merged.wordGoals),
    typography,
    smartQuotes: typography,
    panelLayout,
    leftWidth: panelLayout.sizes.left,
    rightWidth: panelLayout.sizes.right,
    shellHeight: panelLayout.sizes.bottom,
    leftOpen: panelLayout.visible.files,
    rightOpen: panelLayout.visible.ai,
    shellOpen: panelLayout.visible.shell,
    harperDisabledKinds: normalizeHarperDisabledKinds(
      partial.harperDisabledKinds ?? merged.harperDisabledKinds
    ),
    harperDictionary: normalizeHarperDictionary(
      partial.harperDictionary ?? merged.harperDictionary
    ),
    toolbarLayout: normalizeToolbarLayout(
      partial.toolbarLayout ?? merged.toolbarLayout
    ),
    siteUrl: normalizeSiteUrl(merged.siteUrl),
    aiActions: normalizeCustomActions(merged.aiActions),
  };
}

/**
 * Layout prefs that belong to one screen, not the account: synced up like
 * the rest, but never applied from another device on load.
 */
const DEVICE_PREF_KEYS = new Set<keyof EditorPrefs>([
  "leftWidth",
  "rightWidth",
  "leftOpen",
  "rightOpen",
  "rightTab",
  "shellOpen",
  "shellHeight",
  "panelLayout",
  "mobileOpenShell",
  "mobileStartSurface",
  "markdownSplitWidth",
  "endnotesExpanded",
  "outlineOpen",
]);

/** The signed-in account's saved prefs, or null (signed out, offline, none). */
export async function loadRemotePrefs(): Promise<EditorPrefs | null> {
  if (!isSupabaseConfigured()) return null;
  try {
    const supabase = createClient();
    const user = await getClientUser(supabase);
    if (!user) return null;
    const { data, error } = await supabase
      .from("user_settings")
      .select("editor_prefs")
      .eq("user_id", user.id)
      .maybeSingle();
    if (error || !data?.editor_prefs) return null;
    const prefs = data.editor_prefs as unknown;
    return prefs && typeof prefs === "object" && !Array.isArray(prefs)
      ? (prefs as EditorPrefs)
      : null;
  } catch {
    return null;
  }
}

/**
 * Apply account prefs saved from another device over this browser's copy.
 * Account-level settings come from the server; layout stays local. Harper
 * dictionary words from both sides are kept.
 */
export function mergeRemotePrefs(
  local: EditorPrefs,
  remote: EditorPrefs
): EditorPrefs {
  const next: Record<string, unknown> = { ...local };
  for (const [key, value] of Object.entries(remote)) {
    if (value === undefined || DEVICE_PREF_KEYS.has(key as keyof EditorPrefs)) {
      continue;
    }
    next[key] = value;
  }
  const words = [
    ...(local.harperDictionary ?? []),
    ...(remote.harperDictionary ?? []),
  ];
  if (words.length) next.harperDictionary = [...new Set(words)];
  return next as EditorPrefs;
}

let remotePrefsTimer: ReturnType<typeof setTimeout> | null = null;
let pendingRemotePrefs: EditorPrefs | null = null;

function flushRemotePrefs() {
  remotePrefsTimer = null;
  const prefs = pendingRemotePrefs;
  pendingRemotePrefs = null;
  if (!prefs || !isSupabaseConfigured()) return;

  const supabase = createClient();
  getClientUser(supabase).then((user) => {
    if (!user) return;
    void supabase
      .from("user_settings")
      .upsert(
        {
          user_id: user.id,
          editor_prefs: prefs,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id" }
      )
      .then(() => {});
  });
}

/** Persist prefs locally (instant) and to user_settings (debounced). */
export function savePrefs(prefs: EditorPrefs) {
  localStorage.setItem(LOCAL_KEY, JSON.stringify(prefs));

  if (!isSupabaseConfigured()) return;

  pendingRemotePrefs = prefs;
  if (remotePrefsTimer) clearTimeout(remotePrefsTimer);
  remotePrefsTimer = setTimeout(flushRemotePrefs, 450);
}
