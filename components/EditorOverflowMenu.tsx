"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { claimFloatZ } from "@/lib/pins/pinStore";

export type OverflowAction = {
  kind?: "action";
  id: string;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  /** On/off tool (Bold, Superscript…): shows a check when on. */
  checked?: boolean;
  /** Right-aligned hint, e.g. a keyboard shortcut. */
  hint?: string;
};

function ActionRow({
  item,
  onPick,
}: {
  item: OverflowAction;
  onPick: () => void;
}) {
  const checkable = item.checked !== undefined;
  return (
    <button
      type="button"
      role={checkable ? "menuitemcheckbox" : "menuitem"}
      aria-checked={checkable ? item.checked : undefined}
      disabled={item.disabled}
      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-foreground hover:bg-panel disabled:opacity-40"
      // Keep the editor's selection while picking.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onPick}
    >
      {checkable ? (
        <span aria-hidden className="w-3 shrink-0 text-accent">
          {item.checked ? "✓" : ""}
        </span>
      ) : null}
      <span className="flex-1">{item.label}</span>
      {item.hint ? (
        <span className="shrink-0 pl-3 font-mono text-[0.7rem] text-muted">
          {item.hint}
        </span>
      ) : null}
    </button>
  );
}

export type OverflowSeparator = {
  kind: "separator";
  id: string;
};

export type OverflowSubmenu = {
  kind: "submenu";
  id: string;
  label: string;
  items: OverflowAction[];
};

export type OverflowItem = OverflowAction | OverflowSeparator | OverflowSubmenu;

type OverflowMenuProps = {
  items: OverflowItem[];
  menuClassName?: string;
  /** Visible control. Defaults to the chrome ⋯ kebab. */
  trigger?: ReactNode;
  label?: string;
  buttonClassName?: string;
};

/** Compact ⋯ menu for secondary editor actions (portaled so toolbar overflow cannot clip it). */
export function EditorOverflowMenu({
  items,
  menuClassName,
  trigger,
  label = "More actions",
  buttonClassName = "blogide-chrome-btn is-icon",
}: OverflowMenuProps) {
  const [open, setOpen] = useState(false);
  const [openSubmenu, setOpenSubmenu] = useState<string | null>(null);
  /** Fixed-position anchor so a scrolling menu cannot clip the submenu. */
  const [submenuAnchor, setSubmenuAnchor] = useState<{
    top: number;
    right: number;
  } | null>(null);
  const [coords, setCoords] = useState<{
    top: number;
    right: number;
    maxHeight?: number;
  } | null>(null);
  const [zIndex, setZIndex] = useState(50);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    setCoords({
      top: rect.bottom + 4,
      right: Math.max(8, window.innerWidth - rect.right),
    });
    setZIndex(claimFloatZ());
  }, [open]);

  // Once the menu has a size: open upward when there's more room above
  // (e.g. a button in a phone bottom sheet), and scroll when it still
  // doesn't fit. The visual viewport excludes the on-screen keyboard.
  useLayoutEffect(() => {
    if (!open || !coords || coords.maxHeight != null) return;
    const menu = menuRef.current;
    const button = buttonRef.current;
    if (!menu || !button) return;
    const rect = button.getBoundingClientRect();
    const viewportBottom =
      (window.visualViewport?.offsetTop ?? 0) +
      (window.visualViewport?.height ?? window.innerHeight);
    const gap = 8;
    const below = viewportBottom - rect.bottom - 4 - gap;
    const above = rect.top - 4 - gap;
    const height = menu.scrollHeight;
    if (height <= below) {
      // Fits: no max-height, so no overflow clipping of the side submenu.
      setCoords({ ...coords, maxHeight: Infinity });
    } else if (below >= above) {
      setCoords({ ...coords, maxHeight: Math.max(120, below) });
    } else {
      const fit = Math.min(height, above);
      setCoords({ ...coords, top: rect.top - 4 - fit, maxHeight: above });
    }
  }, [open, coords]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        setOpenSubmenu(null);
      }
    }
    function onPointer(e: PointerEvent) {
      const target = e.target as Node;
      if (
        buttonRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
      setOpenSubmenu(null);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, [open]);

  const scrolls = coords?.maxHeight != null && Number.isFinite(coords.maxHeight);

  function showSubmenu(id: string, row: HTMLElement) {
    const rect = row.getBoundingClientRect();
    setSubmenuAnchor({
      top: rect.top,
      right: window.innerWidth - rect.left + 2,
    });
    setOpenSubmenu(id);
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={[buttonClassName, open ? "is-active" : ""]
          .filter(Boolean)
          .join(" ")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        title={label}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          setOpen((v) => !v);
          setOpenSubmenu(null);
        }}
      >
        {trigger ?? (
          <span
            aria-hidden
            className="text-[0.95rem] font-bold leading-none tracking-widest"
          >
            ⋯
          </span>
        )}
        <span className="sr-only">{label}</span>
      </button>
      {open &&
        coords &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            className={[
              "fixed min-w-[11rem] rounded-md border border-border bg-background py-1 text-sm shadow-md",
              menuClassName,
            ]
              .filter(Boolean)
              .join(" ")}
            style={{
              top: coords.top,
              right: coords.right,
              zIndex,
              maxHeight: scrolls ? coords.maxHeight : undefined,
              overflowY: scrolls ? "auto" : undefined,
            }}
            onScroll={() => setOpenSubmenu(null)}
          >
            {items.map((item) => {
              if (item.kind === "separator") {
                return (
                  <div
                    key={item.id}
                    role="separator"
                    className="my-1 border-t border-border"
                  />
                );
              }
              if (item.kind === "submenu") {
                return (
                  <div
                    key={item.id}
                    className="relative"
                    onMouseEnter={(event) =>
                      showSubmenu(item.id, event.currentTarget)
                    }
                    onMouseLeave={() => setOpenSubmenu(null)}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      aria-haspopup="menu"
                      aria-expanded={openSubmenu === item.id}
                      className="flex w-full items-center justify-between gap-4 px-3 py-1.5 text-left text-foreground hover:bg-panel"
                      onMouseDown={(event) => event.preventDefault()}
                      // Open, not toggle: hover already opened it, and a
                      // toggle would close it again on the same click.
                      onClick={(event) =>
                        showSubmenu(
                          item.id,
                          event.currentTarget.parentElement as HTMLElement
                        )
                      }
                    >
                      <span>{item.label}</span>
                      <span className="text-muted">‹</span>
                    </button>
                    {openSubmenu === item.id && submenuAnchor && (
                      <div
                        role="menu"
                        className="fixed min-w-[10rem] rounded-md border border-border bg-background py-1 shadow-md"
                        style={{
                          top: submenuAnchor.top,
                          right: submenuAnchor.right,
                          zIndex,
                        }}
                      >
                        {item.items.map((sub) => (
                          <ActionRow
                            key={sub.id}
                            item={sub}
                            onPick={() => {
                              setOpen(false);
                              setOpenSubmenu(null);
                              sub.onSelect();
                            }}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                );
              }
              return (
                <ActionRow
                  key={item.id}
                  item={item}
                  onPick={() => {
                    setOpen(false);
                    item.onSelect();
                  }}
                />
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}
