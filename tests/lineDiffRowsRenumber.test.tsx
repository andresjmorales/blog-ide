import { afterEach, describe, expect, it } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { LineDiffRows } from "@/components/DiffViewer";
import { reviewLineDiff } from "@/lib/markdown/diff";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe("LineDiffRows footnote renumbers", () => {
  it("folds every renumber into one row and shows the -/+ pairs when opened", () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const diff = reviewLineDiff(
      "Alms.[^67]\nBread.[^68]\nOld.",
      "Alms.[^76]\nBread.[^77]\nNew."
    );
    act(() => root!.render(<LineDiffRows diff={diff} />));

    expect(host.querySelectorAll(".diff-fold-toggle")).toHaveLength(1);
    const toggle = host.querySelector<HTMLButtonElement>(".diff-fold-toggle")!;
    expect(toggle.textContent).toContain("2 footnotes renumbered");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelectorAll(".lossy-diff-remove")).toHaveLength(1);

    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const removed = [...host.querySelectorAll(".lossy-diff-remove")].map((n) => n.textContent);
    expect(removed).toContain("-Alms.[^67]");
    expect(removed).toContain("-Bread.[^68]");
  });
});
