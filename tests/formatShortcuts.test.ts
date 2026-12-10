// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  FORMAT_SHORTCUTS,
  formatShortcut,
  labelWithShortcut,
} from "@/lib/editor/formatShortcuts";
import { createExtensions } from "@/lib/editor/extensions";
import { Editor, getExtensionField, getSchemaTypeByName } from "@tiptap/core";

describe("formatShortcut", () => {
  it("spells keys for Windows/Linux", () => {
    expect(formatShortcut("Mod-Shift-f", false)).toBe("Ctrl+Shift+F");
    expect(formatShortcut("Mod-.", false)).toBe("Ctrl+.");
    expect(formatShortcut("Mod-Alt-c", false)).toBe("Ctrl+Alt+C");
  });

  it("uses symbols on a Mac", () => {
    expect(formatShortcut("Mod-Shift-f", true)).toBe("⌘⇧F");
    expect(formatShortcut("Mod-b", true)).toBe("⌘B");
    expect(formatShortcut("Ctrl-h", true)).toBe("⌃H");
  });

  it("appends the shortcut to a tool label", () => {
    expect(labelWithShortcut("Bold", "bold", false)).toBe("Bold (Ctrl+B)");
    expect(labelWithShortcut("Table", "table", false)).toBe("Table");
  });
});

/** "Shift-Mod-z" and "Mod-Shift-z" are the same binding. */
function normalizeKeys(keys: string): string {
  const parts = keys.toLowerCase().split(/-(?!$)/);
  const key = parts.pop()!;
  return [...parts.sort(), key].join("-");
}

describe("advertised shortcuts", () => {
  it("are all bound by the essay editor", () => {
    const editor = new Editor({ extensions: createExtensions() });
    const bound = new Set<string>();
    for (const ext of editor.extensionManager.extensions) {
      const add = getExtensionField<() => Record<string, unknown>>(
        ext,
        "addKeyboardShortcuts",
        {
          name: ext.name,
          options: ext.options,
          storage: ext.storage,
          editor,
          type: getSchemaTypeByName(ext.name, editor.schema),
        }
      );
      if (!add) continue;
      for (const key of Object.keys(add() ?? {})) bound.add(normalizeKeys(key));
    }
    for (const [id, keys] of Object.entries(FORMAT_SHORTCUTS)) {
      if (id === "find") continue; // document-level handler, not ProseMirror
      expect(bound.has(normalizeKeys(keys!)), `${id}: ${keys}`).toBe(true);
    }
    editor.destroy();
  });
});
