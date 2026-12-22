import { clearLocalWorkspace } from "@/lib/db/indexed";
import { forgetVaultSession } from "@/lib/vault/session";

const DELETED_FLAG = "blogide.accountDeleted";

/** Erase what BlogIDE keeps in this browser: drafts, settings, saved keys. */
export async function eraseLocalData(): Promise<void> {
  for (const storage of [localStorage, sessionStorage]) {
    for (const key of Object.keys(storage)) {
      if (/^blogide[.:_-]/i.test(key)) storage.removeItem(key);
    }
  }
  await Promise.allSettled([
    clearLocalWorkspace(),
    forgetVaultSession(),
    // The offline copy of the editor page names the account.
    globalThis.caches?.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key)))),
  ]);
}

/**
 * The open editor may save once more as the page closes, so the sign-in page
 * erases again. A flag in session storage, not in the address, so no link can
 * trigger it.
 */
export function markAccountDeleted(): void {
  sessionStorage.setItem(DELETED_FLAG, "1");
}

export function accountWasDeleted(): boolean {
  return typeof sessionStorage !== "undefined" && sessionStorage.getItem(DELETED_FLAG) === "1";
}
