import { afterEach, describe, expect, it } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { ToastHost } from "@/components/ToastHost";
import { beginUploadStatus, updateUploadStatus } from "@/lib/assets/uploadStatus";
import { clearToasts, dismissToast, getToasts, showCopiedToast, showSuccessToast } from "@/lib/ui/toast";

describe("ToastHost", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    host?.remove();
    host = null;
    clearToasts();
  });

  it("renders clipboard and Files action toasts", () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root!.render(<ToastHost />);
    });
    expect(host.querySelector(".blogide-toasts")).toBeNull();

    act(() => {
      showCopiedToast("Copied Bracketed numbers [1]. Paste into the other editor.");
    });
    expect(host.textContent).toContain("Copied Bracketed numbers [1].");

    act(() => {
      showSuccessToast("Moved “clips/” to Trash.", undefined, "workspace-move");
    });
    expect(host.textContent).toContain("Moved “clips/” to Trash.");
    expect(host.querySelector(".blogide-toast.is-success")).toBeTruthy();
  });

  it("turns upload progress into its outcome on the same card", () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<ToastHost />));

    let id = 0;
    act(() => {
      id = beginUploadStatus("uploading", "Uploading image…");
    });
    act(() => updateUploadStatus(id, { phase: "uploading", progress: 40 }));
    const card = host.querySelector(".blogide-toast.is-progress");
    expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("40");
    expect(getToasts()[0].durationMs).toBe(0);

    act(() => updateUploadStatus(id, { phase: "done", message: "Image uploaded." }));
    expect(host.querySelectorAll(".blogide-toast")).toHaveLength(1);
    expect(host.querySelector(".blogide-toast.is-success")).toBe(card);
    expect(host.textContent).toContain("Image uploaded.");
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    expect(getToasts()[0].durationMs).toBeGreaterThan(0);
  });

  it("keeps running work when short news overflows, and reports after a dismissal", () => {
    const id = beginUploadStatus("uploading", "Uploading PDF…");
    for (const text of ["One", "Two", "Three"]) showSuccessToast(text);
    expect(getToasts().map((t) => t.message)).toEqual(["Uploading PDF…", "Two", "Three"]);

    dismissToast(getToasts()[0].id);
    updateUploadStatus(id, { phase: "uploading", progress: 80 });
    expect(getToasts().map((t) => t.message)).not.toContain("Uploading PDF…");
    updateUploadStatus(id, { phase: "error", message: "Could not upload PDF." });
    expect(getToasts().map((t) => t.message)).toContain("Could not upload PDF.");
  });
});
