import { afterEach, describe, expect, it } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { GitHubDiffDialog } from "@/components/GitHubDiffDialog";
import type { GithubPullFile } from "@/lib/github/pull";

function file(local: string, remote: string | null): GithubPullFile {
  return {
    nodeId: "n1",
    label: "essay.md",
    repo: "o/r",
    branch: "main",
    mappedPath: "essays/essay.md",
    pullPath: "essays/essay.md",
    localMarkdown: local,
    remotes: { "essays/essay.md": remote },
    candidates: [],
    identical: remote === local,
    workspaceTwins: [],
  };
}

describe("GitHubDiffDialog", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  function render(f: GithubPullFile) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const noop = () => {};
    act(() => {
      root!.render(
        <GitHubDiffDialog
          open
          file={f}
          onClose={noop}
          onRefresh={noop}
          onPush={noop}
          onPull={noop}
        />
      );
    });
    return host;
  }

  it("says up to date when the copies match (ignoring CRLF)", () => {
    const el = render(file("# A\n\nBody\n", "# A\r\n\r\nBody\r\n"));
    expect(el.textContent).toContain("Up to date");
    expect(el.textContent).not.toContain("Push to GitHub");
  });

  it("shows word-level changes and offers push / pull", () => {
    const el = render(file("# A\n\nNew words\n", "# A\n\nOld words\n"));
    expect(el.querySelector(".word-diff ins")?.textContent).toBe("New");
    expect(el.querySelector(".word-diff del")?.textContent).toBe("Old");
    expect(el.textContent).toContain("+1");
    expect(el.textContent).toContain("Push to GitHub");
    expect(el.textContent).toContain("Pull from GitHub");
  });

  it("says so when only footnote numbers differ", () => {
    const el = render(file("A.[^2]\n\nB.[^3]\n", "A.[^1]\n\nB.[^2]\n"));
    expect(el.textContent).toContain("Only footnote numbers differ");
    expect(el.textContent).toContain("2 footnotes renumbered");
    expect(el.querySelector(".word-diff")).toBeNull();
    act(() => el.querySelector<HTMLButtonElement>(".diff-fold-toggle")!.click());
    expect(el.querySelectorAll(".word-diff")).toHaveLength(2);
    expect(el.textContent).toContain("Push to GitHub");
  });

  it("toggles line wrapping and expands to full screen", () => {
    const el = render(file("# A\n\nNew words\n", "# A\n\nOld words\n"));
    const button = (label: string) =>
      [...document.querySelectorAll("button")].find(
        (b) => b.textContent === label
      )!;
    expect(el.querySelector(".diff-viewer-body.is-wrapped")).not.toBeNull();
    act(() => button("Wrap lines").click());
    expect(el.querySelector(".diff-viewer-body.is-nowrap")).not.toBeNull();
    expect(button("Wrap lines").getAttribute("aria-pressed")).toBe("false");

    act(() => button("Expand").click());
    const expanded = document.querySelector(".diff-viewer-expanded");
    expect(expanded?.querySelector(".word-diff ins")?.textContent).toBe("New");
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector(".diff-viewer-expanded")).toBeNull();
    expect(el.querySelector(".word-diff ins")?.textContent).toBe("New");
    act(() => button("Wrap lines").click());
  });

  it("explains a file that is not on GitHub yet", () => {
    const el = render(file("# A\n", null));
    expect(el.textContent).toContain("Not on GitHub yet");
  });
});
