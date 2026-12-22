"use client";

import { useEffect } from "react";
import { formatShortcut, useIsMac } from "@/lib/editor/formatShortcuts";

type Props = {
  open: boolean;
  onClose: () => void;
};

/** Keys in ProseMirror notation (`Mod` = ⌘ on Apple, Ctrl elsewhere). */
const ROWS: { keys: string[]; action: string }[] = [
  { keys: ["Mod-b", "Mod-i"], action: "Bold / italic" },
  { keys: ["Mod-Shift-s"], action: "Strikethrough" },
  { keys: ["Mod-e"], action: "Inline code" },
  { keys: ["Mod-.", "Mod-,"], action: "Superscript / subscript" },
  { keys: ["Mod-k"], action: "Link" },
  { keys: ["Mod-Shift-8", "Mod-Shift-7"], action: "Bullet / numbered list" },
  { keys: ["Mod-Shift-b"], action: "Blockquote" },
  { keys: ["Mod-Alt-1", "Mod-Alt-4"], action: "Heading 1 … 4" },
  { keys: ["Mod-Alt-0"], action: "Paragraph" },
  { keys: ["Mod-Shift-f"], action: "Footnote" },
  { keys: ["Mod-Shift-e", "Mod-Shift-d"], action: "Inline / display math" },
  { keys: ["Mod-Enter"], action: "Apply & close math (in LaTeX box)" },
  { keys: ["Mod-p"], action: "Go to an essay / search all essays" },
  { keys: ["Mod-f"], action: "Find (soft highlights)" },
  // ⌘H hides the window on macOS; the handler also accepts Ctrl there.
  { keys: ["Ctrl-h"], action: "Find & replace" },
  { keys: ["Mod-\\"], action: "Toggle markdown split / rich text" },
  { keys: ["Enter"], action: "Next find match (in find box)" },
  { keys: ["?"], action: "This cheatsheet (when not typing)" },
  { keys: ["Escape"], action: "Close bubbles / dialogs" },
];

function rowKeys(keys: string[], mac: boolean): string {
  if (keys[0] === "Escape") return "Esc";
  const [first, ...rest] = keys.map((k) => formatShortcut(k, mac));
  // "Ctrl+B / I": repeat only the final key after the first combo.
  return [first, ...rest.map((k) => k.slice(mac ? k.search(/[^⌘⇧⌥⌃]/) : k.lastIndexOf("+") + 1))].join(" / ");
}

export function ShortcutCheatsheet({ open, onClose }: Props) {
  const mac = useIsMac();
  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    }
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
      <button
        type="button"
        className="absolute inset-0 bg-black/40"
        aria-label="Close"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        className="relative z-[1] w-full max-w-sm rounded-lg border border-border bg-background p-4 shadow-xl"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold">Shortcuts</h2>
          <button
            type="button"
            className="rounded px-2 py-1 text-sm text-muted hover:bg-panel"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <ul className="space-y-2 text-sm">
          {ROWS.map((row) => (
            <li
              key={row.action}
              className="flex items-baseline justify-between gap-3"
            >
              <kbd className="shrink-0 rounded border border-border bg-panel px-1.5 py-0.5 font-mono text-[0.7rem]">
                {rowKeys(row.keys, mac)}
              </kbd>
              <span className="text-muted">{row.action}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
