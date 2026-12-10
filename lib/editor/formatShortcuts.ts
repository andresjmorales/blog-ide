import { useSyncExternalStore } from "react";
import type { ToolbarItemId } from "@/lib/editor/toolbarLayout";

/**
 * One source for the keyboard shortcuts every formatting surface advertises
 * (essay toolbar, Aa+ menu, footnote card, image caption, cheatsheet).
 * Keys use ProseMirror notation; `Mod` is ⌘ on Apple devices, Ctrl elsewhere.
 * Each entry must match a binding the editor really has (TipTap defaults or
 * our extensions), so a tooltip never promises a dead key.
 */
export const FORMAT_SHORTCUTS: Partial<Record<ToolbarItemId, string>> = {
  undo: "Mod-z",
  redo: "Mod-Shift-z",
  bold: "Mod-b",
  italic: "Mod-i",
  strike: "Mod-Shift-s",
  code: "Mod-e",
  blockquote: "Mod-Shift-b",
  link: "Mod-k",
  superscript: "Mod-.",
  subscript: "Mod-,",
  codeBlock: "Mod-Alt-c",
  bullet: "Mod-Shift-8",
  ordered: "Mod-Shift-7",
  footnote: "Mod-Shift-f",
  find: "Mod-f",
};

const MAC_SYMBOLS: Record<string, string> = {
  Mod: "⌘",
  Shift: "⇧",
  Alt: "⌥",
  Ctrl: "⌃",
  Enter: "↩",
};

function keyName(key: string): string {
  return key.length === 1 ? key.toUpperCase() : key;
}

/** "Mod-Shift-f" → "Ctrl+Shift+F", or "⌘⇧F" on a Mac. */
export function formatShortcut(keys: string, mac: boolean): string {
  // Split on "-" but keep a literal "-" key ("Mod--").
  const parts = keys.split(/-(?!$)/);
  if (mac) {
    return parts.map((part) => MAC_SYMBOLS[part] ?? keyName(part)).join("");
  }
  return parts
    .map((part) => (part === "Mod" ? "Ctrl" : keyName(part)))
    .join("+");
}

/** "Bold" → "Bold (Ctrl+B)" when the item has a shortcut. */
export function labelWithShortcut(
  label: string,
  id: ToolbarItemId,
  mac: boolean
): string {
  const keys = FORMAT_SHORTCUTS[id];
  return keys ? `${label} (${formatShortcut(keys, mac)})` : label;
}

export function shortcutHint(
  id: ToolbarItemId,
  mac: boolean
): string | undefined {
  const keys = FORMAT_SHORTCUTS[id];
  return keys ? formatShortcut(keys, mac) : undefined;
}

export function detectMac(): boolean {
  if (typeof navigator === "undefined") return false;
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData?.platform ??
    navigator.platform ??
    "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

const noopSubscribe = () => () => {};

/** Apple platform? False during SSR and hydration, so markup matches. */
export function useIsMac(): boolean {
  return useSyncExternalStore(noopSubscribe, detectMac, () => false);
}
