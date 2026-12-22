import { useCallback, useEffect, useRef, useState } from "react";
import { getMobileViewport } from "@/components/shell/useIsMobileViewport";
import { showErrorToast, showSuccessToast, showToast } from "@/lib/ui/toast";
import { saveEnrichedLibraryLink } from "@/lib/citations/libraryCite";
import {
  findLibraryLinkByUrl,
  hydrateLibraryFromCloud,
} from "@/lib/library/sessionLibrary";
import {
  extractSharedUrl,
  isMobileSurface,
  loadLastMobileSurface,
  parseSurfaceParam,
  resolveStartSurface,
  saveLastMobileSurface,
  sharedLinkTitle,
  SURFACE_HISTORY_KEY,
  SURFACE_PARAM,
  type MobileStartSurface,
  type MobileSurface,
} from "@/lib/mobile/surface";
import type { PanelId } from "@/lib/panels/layout";

/** Launch params the app consumes once: shortcut surface + Android share. */
const LAUNCH_PARAMS = [SURFACE_PARAM, "url", "text", "title"] as const;

function historySurface(state: unknown): MobileSurface | null {
  const value = (state as Record<string, unknown> | null)?.[
    SURFACE_HISTORY_KEY
  ];
  return isMobileSurface(value) ? value : null;
}

/** Share-sheet link → Library. Returns false when nothing usable was shared. */
async function saveSharedLink(params: URLSearchParams): Promise<boolean> {
  const fields = {
    url: params.get("url"),
    text: params.get("text"),
    title: params.get("title"),
  };
  const url = extractSharedUrl(fields);
  if (!url) return false;
  try {
    await hydrateLibraryFromCloud();
    if (findLibraryLinkByUrl(url)) {
      showToast("Already in your Library.");
      return true;
    }
    await saveEnrichedLibraryLink({ url, title: sharedLinkTitle(fields, url) });
    showSuccessToast("Saved to Library.", undefined, "library-share");
  } catch (error) {
    showErrorToast(error, "Could not save the shared link.", "library-share");
  }
  return true;
}

/**
 * The phone's one-surface-at-a-time view: which surface shows, how Back
 * returns to the Editor, and what the app opens on.
 */
export function useMobileSurface({
  hydrated,
  start,
  onSwitch,
  onDesktopLaunch,
}: {
  hydrated: boolean;
  /** The "Start on" preference. */
  start: MobileStartSurface;
  onSwitch: () => void;
  /** Launched with ?surface= in a wide window: show that panel. */
  onDesktopLaunch: (panel: PanelId) => void;
}) {
  // Phones show one full-screen surface; the Editor stays mounted underneath.
  const [mobileSurface, setMobileSurfaceState] =
    useState<MobileSurface>("editor");
  // AI / Library mount on first visit, then stay mounted so a chat or search
  // survives switching away.
  const [visitedSurfaces, setVisitedSurfaces] = useState<
    ReadonlySet<MobileSurface>
  >(() => new Set(["editor"]));

  const showMobileSurface = useCallback((surface: MobileSurface) => {
    setMobileSurfaceState(surface);
    setVisitedSurfaces((prev) =>
      prev.has(surface) ? prev : new Set(prev).add(surface)
    );
    saveLastMobileSurface(surface);
  }, [setMobileSurfaceState, setVisitedSurfaces]);

  /**
   * Header switcher. Leaving the Editor pushes one history entry (swapped in
   * place between Notes / AI / Library), so Android Back returns to the
   * Editor instead of closing the app.
   */
  const switchMobileSurface = useCallback(
    (next: MobileSurface) => {
      onSwitch();
      const state = (window.history.state ?? {}) as Record<string, unknown>;
      const current = historySurface(state);
      const onSurfaceEntry = current != null && current !== "editor";
      if (next === "editor") {
        // popstate below lands us on the Editor.
        if (onSurfaceEntry) window.history.back();
        else showMobileSurface("editor");
        return;
      }
      if (current === next) {
        showMobileSurface(next);
        return;
      }
      const entry = { ...state, [SURFACE_HISTORY_KEY]: next };
      if (onSurfaceEntry) window.history.replaceState(entry, "");
      else window.history.pushState(entry, "");
      showMobileSurface(next);
    },
    [onSwitch, showMobileSurface]
  );

  useEffect(() => {
    function onPopState(event: PopStateEvent) {
      showMobileSurface(historySurface(event.state) ?? "editor");
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [showMobileSurface]);

  // Once per load: home-screen shortcuts (?surface=notes), Android shares
  // (?url= / ?text=), then the Start-on preference. Launch params are
  // stripped so a reload doesn't re-save the link.
  const launchHandled = useRef(false);
  useEffect(() => {
    if (!hydrated || launchHandled.current) return;
    launchHandled.current = true;
    const url = new URL(window.location.href);
    const params = url.searchParams;
    const hadParams = LAUNCH_PARAMS.some((key) => params.has(key));
    let requested = parseSurfaceParam(params.get(SURFACE_PARAM));
    const sharing = params.has("url") || params.has("text");
    if (sharing) {
      void saveSharedLink(new URLSearchParams(params));
      requested = "library";
    }
    const existing = historySurface(window.history.state);
    if (hadParams) {
      for (const key of LAUNCH_PARAMS) params.delete(key);
      const state = { ...(window.history.state ?? {}) } as Record<
        string,
        unknown
      >;
      delete state[SURFACE_HISTORY_KEY];
      window.history.replaceState(state, "", url.pathname + url.search + url.hash);
    }

    if (!getMobileViewport()) {
      if (requested && requested !== "editor") {
        const panel: PanelId = requested === "notes" ? "shell" : requested;
        onDesktopLaunch(panel);
      }
      return;
    }

    // A reload keeps its history entry: stay on that surface.
    if (!hadParams && existing) {
      // Runs once per load, from history the server can't see.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      showMobileSurface(existing);
      return;
    }
    const first = resolveStartSurface({
      param: requested,
      start,
      last: loadLastMobileSurface(),
    });
    if (first !== "editor") {
      window.history.pushState(
        { ...(window.history.state ?? {}), [SURFACE_HISTORY_KEY]: first },
        ""
      );
    }
    showMobileSurface(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- launch only
  }, [hydrated]);

  return { mobileSurface, visitedSurfaces, switchMobileSurface };
}
