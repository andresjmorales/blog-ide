import { useEffect } from "react";

/** Keep the header and toolbar in place on every screen. */
export function useAppFrame(isMobile: boolean): void {
  // Anchor the header/toolbar: the app scrolls in inner panes, so lock the
  // page itself while the shell is mounted.
  useEffect(() => {
    document.documentElement.classList.add("app-shell-lock");
    return () => document.documentElement.classList.remove("app-shell-lock");
  }, []);

  // iOS ignores interactive-widget=resizes-content: when the keyboard opens
  // it pans the page instead, sliding the header off-screen. Track the
  // visual viewport height into --app-height (the shell root uses it) and
  // undo any pan, so the caret scrolls inside the editor pane instead.
  useEffect(() => {
    if (!isMobile) return;
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    function apply() {
      if (!viewport) return;
      root.style.setProperty("--app-height", `${Math.round(viewport.height)}px`);
      if (window.scrollY || window.scrollX) window.scrollTo(0, 0);
      // Space the keyboard covers at the bottom of the layout viewport, so
      // fixed bottom sheets (the footnote card) can sit above it.
      const inset = Math.max(
        0,
        Math.round(window.innerHeight - viewport.height - viewport.offsetTop)
      );
      root.style.setProperty("--keyboard-inset", `${inset}px`);
    }
    apply();
    viewport.addEventListener("resize", apply);
    viewport.addEventListener("scroll", apply);
    return () => {
      viewport.removeEventListener("resize", apply);
      viewport.removeEventListener("scroll", apply);
      root.style.removeProperty("--app-height");
      root.style.removeProperty("--keyboard-inset");
    };
  }, [isMobile]);
}
