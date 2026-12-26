import { afterEach, describe, expect, it } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { EditorPrefsProvider } from "@/components/EditorPrefsContext";
import { SettingsPanel } from "@/components/SettingsPanel";
import { mergePrefs } from "@/lib/settings";
import { clearToasts, getToasts } from "@/lib/ui/toast";

describe("SettingsPanel", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root!.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    clearToasts();
  });

  function render(initialTab?: "account" | "editor" | "toolbar" | "writing" | "integrations") {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root!.render(
        <SettingsPanel
          open
          onClose={() => {}}
          previewMode
          initialTab={initialTab}
        />
      );
    });
  }

  function tabLabels() {
    return [...host!.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);
  }

  it("shows former Preferences as Settings tabs", () => {
    render();
    expect(tabLabels()).toEqual([
      "Account",
      "Editor",
      "Writing check",
      "Toolbar",
      "Vault",
      "Integrations",
    ]);
    expect(host!.textContent).not.toContain("Preferences");
  });

  it("keeps phone and typing prefs on Editor, not Account", () => {
    render();
    expect(host!.textContent).not.toContain("Phone");
    const editorTab = [...host!.querySelectorAll('[role="tab"]')].find(
      (tab) => tab.textContent === "Editor"
    ) as HTMLButtonElement;
    act(() => {
      editorTab.click();
    });
    expect(host!.textContent).toContain("Phone");
    expect(host!.textContent).toContain("Markdown shortcuts");
    expect(host!.textContent).toContain("Count footnotes in word count");
    expect(host!.textContent).not.toContain("Rearrange toolbar");
  });

  it("gives the toolbar layout its own tab", () => {
    render("toolbar");
    expect(host!.textContent).toContain("Rearrange toolbar");
    expect(host!.textContent).toContain("Aa+");
  });

  it("does not offer an AI import assist toggle", () => {
    render("integrations");
    expect(host!.textContent).toContain("AI API keys");
    expect(host!.textContent).toContain("Zotero");
    expect(host!.textContent).toContain("Pushbullet");
    expect(host!.textContent).toContain("ntfy");
    expect(
      host!.querySelector('button[aria-label="Troubleshooting"]')
    ).not.toBeNull();
    expect(host!.textContent).not.toContain("AI import assist");
  });

  it("offers to ask before a tab with AI chats closes, off by default", () => {
    render("integrations");
    const box = host!.querySelector<HTMLInputElement>(
      'input[aria-label="Ask before closing a tab with AI chats"]'
    );
    expect(box?.checked).toBe(false);
  });

  it("moves long setting copy behind info controls", () => {
    render("editor");
    expect(host!.textContent).toContain("Markdown shortcuts");
    expect(host!.textContent).not.toContain("Auto-transforms while typing");
    expect(
      host!.querySelectorAll('button[aria-label="More information"]').length
    ).toBeGreaterThan(0);
  });

  it("lets you turn off Harper issue types and edit the dictionary", () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root!.render(
        <EditorPrefsProvider
          prefs={mergePrefs({ spellcheckEnabled: true })}
          updatePrefs={() => {}}
        >
          <SettingsPanel
            open
            onClose={() => {}}
            previewMode
            initialTab="writing"
          />
        </EditorPrefsProvider>
      );
    });
    expect(host!.textContent).toContain("Issue types");
    expect(host!.textContent).toContain("Readability");
    expect(host!.textContent).toContain("Long sentences and similar");
    expect(host!.textContent).toContain("Dictionary");
    expect(
      host!.querySelector('input[aria-label="Add a word to the dictionary"]')
    ).toBeTruthy();
  });

  it("toasts Zotero save instead of muted inline copy", () => {
    render("integrations");
    const save = [...host!.querySelectorAll("button")].find(
      (button) => button.textContent === "Save Zotero"
    ) as HTMLButtonElement;
    act(() => {
      save.click();
    });
    expect(getToasts()[0]?.tone).toBe("success");
    expect(getToasts()[0]?.message).toBe("Saved on this device.");
    expect(host!.textContent).not.toContain("Saved on this device.");
  });
});
