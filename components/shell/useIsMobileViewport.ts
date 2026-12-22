import { useSyncExternalStore } from "react";

const MD_BREAKPOINT = 768;
function subscribeMobileViewport(onStoreChange: () => void) {
  const mq = window.matchMedia(`(max-width: ${MD_BREAKPOINT - 1}px)`);
  mq.addEventListener("change", onStoreChange);
  return () => mq.removeEventListener("change", onStoreChange);
}

export function getMobileViewport() {
  return window.matchMedia(`(max-width: ${MD_BREAKPOINT - 1}px)`).matches;
}

/** True when viewport is below the md breakpoint (phone / small tablet). */
export function useIsMobileViewport() {
  return useSyncExternalStore(
    subscribeMobileViewport,
    getMobileViewport,
    () => false
  );
}
