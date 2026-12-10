import { afterEach, describe, expect, it } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { Editor } from "@tiptap/core";
import { FormattingOverflowMenu } from "@/components/FormattingOverflowMenu";
import { createExtensions } from "@/lib/editor/extensions";
import { parseBody } from "@/lib/markdown/pipeline";

describe("FormattingOverflowMenu", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  let editor: Editor | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root!.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    editor?.destroy();
    editor = null;
  });

  it("lists superscript, subscript, code block, convert case, and inline code", () => {
    editor = new Editor({
      extensions: createExtensions(),
      content: parseBody("Hello.\n"),
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root!.render(<FormattingOverflowMenu editor={editor!} />);
    });
    const button = host.querySelector<HTMLButtonElement>(
      'button[title="More formatting"]'
    );
    expect(button?.textContent).toContain("Aa+");
    act(() => {
      button!.click();
    });
    const rows = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="menuitem"], [role="menuitemcheckbox"]'
      ),
    ];
    // The label is the row's main text; shortcut hints sit beside it.
    const labels = rows.map((item) =>
      (item.querySelector(".flex-1")?.textContent ?? item.textContent)
        ?.replace("‹", "")
        .trim()
    );
    expect(labels).toContain("Inline code");
    expect(labels).toContain("Superscript");
    expect(labels).toContain("Subscript");
    expect(labels).toContain("Code block");
    expect(labels).toContain("Convert case");
  });

  it("marks on/off tools and shows their shortcuts", () => {
    editor = new Editor({
      extensions: createExtensions(),
      content: parseBody("H2O.\n"),
    });
    editor.commands.setTextSelection({ from: 2, to: 3 });
    editor.commands.toggleSuperscript();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root!.render(<FormattingOverflowMenu editor={editor!} />);
    });
    act(() => {
      host!
        .querySelector<HTMLButtonElement>('button[title="More formatting"]')!
        .click();
    });
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]'),
    ];
    const sup = rows.find((row) => row.textContent?.includes("Superscript"));
    const sub = rows.find((row) => row.textContent?.includes("Subscript"));
    expect(sup?.getAttribute("aria-checked")).toBe("true");
    expect(sub?.getAttribute("aria-checked")).toBe("false");
    expect(sup?.textContent).toContain("Ctrl+.");
  });
});
