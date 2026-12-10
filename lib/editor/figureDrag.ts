/**
 * TipTap marks an image's node view `draggable` so the figure can be moved.
 * Firefox and Safari then refuse to place the caret (or drag-select text)
 * where you click inside an input or contenteditable nested in it: the
 * press is read as the start of a drag, so only the arrow keys can move the
 * caret. The caption editor and the alt field both live inside the figure.
 */

/** Text fields inside a figure that must take ordinary clicks. */
export const FIGURE_TEXT_FIELD_SELECTOR =
  ".blogide-figcaption, .blogide-figure-alt";

/**
 * Turn dragging off on every draggable ancestor of `field`, up to (not
 * including) the editor root. Returns a function that turns it back on.
 */
export function suspendAncestorDrag(field: Element): () => void {
  const changed: HTMLElement[] = [];
  for (
    let el: HTMLElement | null = field.parentElement;
    el && !el.classList.contains("ProseMirror");
    el = el.parentElement
  ) {
    if (el.getAttribute("draggable") === "true") {
      el.setAttribute("draggable", "false");
      changed.push(el);
    }
  }
  return () => {
    for (const el of changed) {
      if (el.getAttribute("draggable") === "false") {
        el.setAttribute("draggable", "true");
      }
    }
  };
}

/**
 * Wire a figure so a press in its caption or alt field suspends dragging,
 * and the next press anywhere else (the image itself included) restores it
 * before the browser decides whether that press starts a drag.
 * Returns a cleanup for unmount.
 */
export function guardFigureTextFields(figure: HTMLElement): () => void {
  let restore: (() => void) | null = null;

  function release() {
    restore?.();
    restore = null;
    document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  }

  function onDocumentPointerDown(event: PointerEvent) {
    const target = event.target as Element | null;
    if (target?.closest?.(FIGURE_TEXT_FIELD_SELECTOR) && figure.contains(target)) {
      return;
    }
    release();
  }

  function onFigurePointerDown(event: PointerEvent) {
    const target = event.target as Element | null;
    const field = target?.closest?.(FIGURE_TEXT_FIELD_SELECTOR);
    if (!field || !figure.contains(field) || restore) return;
    restore = suspendAncestorDrag(field);
    document.addEventListener("pointerdown", onDocumentPointerDown, true);
  }

  // Capture, so this runs before the browser's own mousedown handling.
  figure.addEventListener("pointerdown", onFigurePointerDown, true);
  return () => {
    figure.removeEventListener("pointerdown", onFigurePointerDown, true);
    release();
  };
}
