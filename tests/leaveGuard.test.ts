import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guardLeave } from "@/lib/ui/leaveGuard";
import { clearToasts, getToasts } from "@/lib/ui/toast";

function tryToLeave(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  vi.runAllTimers();
  return event.defaultPrevented;
}

describe("guardLeave", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    clearToasts();
    vi.useRealTimers();
  });

  it("asks only while held, and says the writing is safe when it is", () => {
    const release = guardLeave({ writing: false, reason: () => "Closing clears your AI chats." });
    expect(tryToLeave()).toBe(true);
    expect(getToasts()[0]).toMatchObject({
      title: "Your writing is saved",
      message: "Closing clears your AI chats.",
    });
    clearToasts();
    release();
    expect(tryToLeave()).toBe(false);
    expect(getToasts()).toEqual([]);
  });

  it("puts unsaved writing first", () => {
    const releases = [
      guardLeave({ writing: false, reason: () => "Chats." }),
      guardLeave({ writing: true, reason: () => "Draft." }),
    ];
    expect(tryToLeave()).toBe(true);
    expect(getToasts()[0]).toMatchObject({
      title: "Some edits aren’t saved yet",
      message: "Draft. Chats.",
    });
    releases.forEach((release) => release());
  });

  it("stays quiet when a guard has nothing at stake", () => {
    const release = guardLeave({ writing: true, reason: () => null });
    expect(tryToLeave()).toBe(false);
    release();
  });
});
