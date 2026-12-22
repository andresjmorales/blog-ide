"use client";

import { useEffect, useState, type MouseEvent } from "react";
import {
  ExplorerContextMenu,
  type ContextMenuItem,
} from "@/components/ExplorerContextMenu";
import { formatShortcut, useIsMac } from "@/lib/editor/formatShortcuts";
import { GithubMark, LockIcon, SearchIcon, TreeCaret } from "@/components/icons";
import { githubActionMenuItems } from "@/lib/github/menu";
import { NODE_COLOR_PALETTE } from "@/lib/workspace/nodeColors";
import {
  classifyConflict,
  formatConflictTimestamp,
} from "@/lib/workspace/conflicts";
import {
  compareSiblings,
  eligibleMoveFolders,
  folderPathLabel,
  getTrashNode,
  isInTrash,
  isSystemFolder,
  sameNamedDocumentTwins,
  systemFolderDisplayName,
} from "@/lib/workspace/tree";
import { getVaultNode, isInVault, isVaultFolder } from "@/lib/vault/membership";
import {
  fileStem,
  explorerDisplayName,
} from "@/lib/workspace/explorerDisplay";
import { nodesWithDisplayNames } from "@/lib/vault/names";
import type { WorkspaceNode } from "@/lib/workspace/types";
import type { GithubMapStatus } from "@/lib/github/types";
import { githubMapLooksBroken, githubStatusTitle, githubStatusToneClass, unimportedGithubNoticePaths } from "@/lib/github/status";
import {
  DEFAULT_EXPLORER_FOLD,
  loadExplorerFold,
  pruneCollapsedIds,
  saveExplorerFold,
} from "@/lib/workspace/explorerFold";

type Props = {
  nodes: WorkspaceNode[];
  activeNodeId: string | null;
  /** Frontmatter titles keyed by node id (essays). */
  docTitles?: Map<string, string>;
  onOpen: (nodeId: string) => void;
  onNewDocument: (parentId: string | null) => void;
  onPopOutDocument: (nodeId: string) => void;
  onNewFolder: (parentId: string | null) => void;
  onMoveToTrash: (nodeId: string) => void;
  onRestore: (nodeId: string, parentId: string | null) => void;
  onMoveTo: (nodeId: string, parentId: string | null) => void;
  onRename: (nodeId: string) => void;
  onTogglePin: (nodeId: string, pinned: boolean) => void;
  onSetColor: (nodeId: string, color: string | null) => void;
  onDeleteForever: (nodeId: string) => void;
  onReviewConflict?: (copyId: string) => void;
  /** Download every essay (Trash excluded) as a .zip. */
  onExportAll?: () => void;
  /** Search across every essay. */
  onSearch?: () => void;
  /** Restore essays from an "Export all" .zip without overwriting any. */
  onImportBackup?: () => void;
  onMapToGithub?: (nodeId: string) => void;
  onPushToGithub?: (nodeId: string) => void;
  onPullFromGithub?: (nodeId: string) => void;
  onDiffWithGithub?: (nodeId: string) => void;
  githubByNode?: Map<string, GithubMapStatus>;
  loading?: boolean;
  /** Overrides the default "Loading workspace…" copy (retry countdown, etc.). */
  loadingLabel?: string;
  error?: string | null;
  vaultUnlocked?: boolean;
  vaultNames?: Map<string, string>;
  onCreateVault?: () => void;
  onUnlockVault?: () => void;
  onLockVault?: () => void;
  onMoveToVault?: (nodeId: string) => void;
  onMoveOutOfVault?: (nodeId: string) => void;
  /** Account email; used to remember expanded/collapsed folders across refresh. */
  accountEmail?: string | null;
};

type MenuState = {
  x: number;
  y: number;
  node: WorkspaceNode;
};

function childrenOf(
  nodes: WorkspaceNode[],
  parentId: string | null
): WorkspaceNode[] {
  return nodes
    .filter((node) => node.parent_id === parentId)
    .sort(compareSiblings);
}

function ambiguousDisplayTitles(
  nodes: WorkspaceNode[],
  trashId: string | null,
  docTitles?: Map<string, string>,
  vaultNames?: Map<string, string>
): Set<string> {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    if (node.kind !== "document") continue;
    if (isInTrash(node.id, nodes, trashId)) continue;
    const key = explorerDisplayName(node, docTitles, vaultNames)
      .trim()
      .toLowerCase();
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const ambiguous = new Set<string>();
  for (const [key, count] of counts) {
    if (count > 1) ambiguous.add(key);
  }
  return ambiguous;
}

function explorerLabel(
  node: WorkspaceNode,
  nodes: WorkspaceNode[],
  docTitles: Map<string, string> | undefined,
  ambiguous: Set<string>,
  vaultNames?: Map<string, string>
): string {
  const label = explorerDisplayName(node, docTitles, vaultNames);
  if (node.kind !== "document" || !ambiguous.has(label.trim().toLowerCase())) {
    return label;
  }
  return `${label} · ${folderPathLabel(node.id, nodes)}`;
}

export function FileExplorer({
  nodes,
  activeNodeId,
  docTitles,
  onOpen,
  onNewDocument,
  onPopOutDocument,
  onNewFolder,
  onMoveToTrash,
  onRestore,
  onMoveTo,
  onRename,
  onTogglePin,
  onSetColor,
  onDeleteForever,
  onReviewConflict,
  onExportAll,
  onSearch,
  onImportBackup,
  onMapToGithub,
  onPushToGithub,
  onPullFromGithub,
  onDiffWithGithub,
  githubByNode,
  loading,
  loadingLabel,
  error,
  vaultUnlocked = false,
  vaultNames,
  onCreateVault,
  onUnlockVault,
  onLockVault,
  onMoveToVault,
  onMoveOutOfVault,
  accountEmail,
}: Props) {
  const mac = useIsMac();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [fold] = useState(() =>
    accountEmail ? loadExplorerFold(accountEmail) : DEFAULT_EXPLORER_FOLD
  );
  const [trashOpen, setTrashOpen] = useState(fold.trashOpen);
  const [vaultOpen, setVaultOpen] = useState(fold.vaultOpen);
  const [collapsedIds, setCollapsedIds] = useState(
    () => new Set(fold.collapsedIds)
  );

  useEffect(() => {
    if (!accountEmail) return;
    const folderIds = nodes
      .filter((node) => node.kind === "folder")
      .map((node) => node.id);
    saveExplorerFold(accountEmail, {
      collapsedIds: nodes.length
        ? pruneCollapsedIds(collapsedIds, folderIds)
        : [...collapsedIds],
      trashOpen,
      vaultOpen,
    });
  }, [accountEmail, collapsedIds, trashOpen, vaultOpen, nodes]);

  function toggleCollapse(id: string) {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const labeled = nodesWithDisplayNames(nodes, vaultNames ?? new Map());
  const trash = getTrashNode(labeled);
  const trashId = trash?.id ?? null;
  const vault = getVaultNode(labeled);
  const vaultId = vault?.id ?? null;

  const mainRoots = childrenOf(labeled, null).filter(
    (n) =>
      n.system_key !== "trash" &&
      n.system_key !== "inbox" &&
      n.system_key !== "vault" &&
      !isInTrash(n.id, labeled, trashId)
  );
  const trashChildren = trashId ? childrenOf(labeled, trashId) : [];
  const ambiguousTitles = ambiguousDisplayTitles(
    labeled,
    trashId,
    docTitles,
    vaultNames
  );
  const nameTwins = sameNamedDocumentTwins(labeled);
  const unimportedGithub = unimportedGithubNoticePaths(
    githubByNode?.values() ?? []
  );

  function openMenu(e: MouseEvent, node: WorkspaceNode) {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, node });
  }

  function buildMenuItems(node: WorkspaceNode): ContextMenuItem[] {
    const inTrash = isInTrash(node.id, labeled, trashId);
    const systemFolder = isSystemFolder(node);
    const items: ContextMenuItem[] = [];
    const inVault = Boolean(vaultId && isInVault(node.id, labeled, vaultId));

    if (isVaultFolder(node)) {
      const vaultItems: ContextMenuItem[] = [];
      if (vaultUnlocked) {
        vaultItems.push({
          kind: "action",
          id: "new-doc",
          label: "New document",
          onSelect: () => onNewDocument(node.id),
        });
        vaultItems.push({
          kind: "action",
          id: "new-folder",
          label: "New folder",
          onSelect: () => onNewFolder(node.id),
        });
        vaultItems.push({ kind: "separator", id: "sep-vault" });
        vaultItems.push({
          kind: "action",
          id: "lock-vault",
          label: "Lock now",
          onSelect: () => onLockVault?.(),
        });
      } else {
        vaultItems.push({
          kind: "action",
          id: "unlock-vault",
          label: "Unlock…",
          onSelect: () => onUnlockVault?.(),
        });
      }
      return vaultItems;
    }

    if (systemFolder) {
      return [
        {
          kind: "action",
          id: "trash-info",
          label: "System Trash",
          disabled: true,
          onSelect: () => {},
        },
      ];
    }

    if (node.kind === "folder" && !inTrash) {
      items.push(
        {
          kind: "action",
          id: "new-doc",
          label: "New document",
          onSelect: () => onNewDocument(node.id),
        },
        {
          kind: "action",
          id: "new-folder",
          label: "New folder",
          onSelect: () => onNewFolder(node.id),
        },
        { kind: "separator", id: "sep-new" }
      );
    }

    if (node.kind === "document" && !inTrash) {
      const conflict = classifyConflict(node);
      if (conflict?.resolvable && onReviewConflict) {
        items.push({
          kind: "action",
          id: "review-conflict",
          label: "Review conflict",
          onSelect: () => onReviewConflict(node.id),
        });
      }
      items.push({
        kind: "action",
        id: "pop-out",
        label: "Pop out",
        onSelect: () => onPopOutDocument(node.id),
      });
    }

    if (
      (node.kind === "folder" || node.kind === "document") &&
      !inTrash &&
      (onMapToGithub || onPushToGithub || onPullFromGithub)
    ) {
      const githubItems = githubActionMenuItems({
        mapped: Boolean(githubByNode?.has(node.id)),
        includeMap: Boolean(onMapToGithub),
        includePull: Boolean(onPullFromGithub),
        includePush: Boolean(onPushToGithub),
        includeDiff: node.kind === "document" && Boolean(onDiffWithGithub),
      });
      if (githubItems.length > 0) {
        items.push({ kind: "separator", id: "sep-github" });
        items.push({
          kind: "submenu",
          id: "github",
          label: "GitHub",
          items: githubItems.map((item) => ({
            id: item.id,
            label: item.label,
            disabled: item.disabled,
            onSelect: () => {
              if (item.id === "map-github") onMapToGithub?.(node.id);
              else if (item.id === "pull-github") onPullFromGithub?.(node.id);
              else if (item.id === "diff-github") onDiffWithGithub?.(node.id);
              else onPushToGithub?.(node.id);
            },
          })),
        });
      }
    }

    items.push({
      kind: "action",
      id: "rename",
      label: "Rename",
      disabled: inTrash || Boolean(classifyConflict(node)?.unresolved),
      onSelect: () => onRename(node.id),
    });
    if (!inTrash) {
      items.push({
        kind: "action",
        id: "pin",
        label: node.pinned ? "Unpin" : "Pin to top",
        onSelect: () => onTogglePin(node.id, !node.pinned),
      });
    }

    if (!inTrash) {
      items.push({
        kind: "submenu",
        id: "color",
        label: "Color",
        items: [
          {
            id: "color-none",
            label: "None",
            swatch: null,
            onSelect: () => onSetColor(node.id, null),
          },
          ...NODE_COLOR_PALETTE.map((c) => ({
            id: `color-${c.id}`,
            label: c.label,
            swatch: c.value,
            onSelect: () => onSetColor(node.id, c.value),
          })),
        ],
      });
    }

    if (inTrash) {
      const restoreFolders = eligibleMoveFolders(labeled, node.id, {
        includeTrash: false,
        // Allow restoring a Notes channel back under Notes.
        includeInbox: true,
        includeVault: true,
      });
      items.push({
        kind: "submenu",
        id: "restore",
        label: "Restore to…",
        items: [
          {
            id: "restore-root",
            label: "Workspace root",
            onSelect: () => onRestore(node.id, null),
          },
          ...restoreFolders.map((folder) => ({
            id: `restore-${folder.id}`,
            label: folderPathLabel(folder.id, labeled),
            onSelect: () => onRestore(node.id, folder.id),
          })),
        ],
      });
    } else {
      const moveFolders = eligibleMoveFolders(labeled, node.id, {
        includeTrash: false,
        vaultOnly: inVault,
      }).filter((folder) => folder.id !== node.parent_id);

      items.push({
        kind: "submenu",
        id: "move",
        label: "Move to…",
        items: [
          ...(!inVault && node.parent_id != null
            ? [
                {
                  id: "move-root",
                  label: "Workspace root",
                  onSelect: () => onMoveTo(node.id, null),
                },
              ]
            : []),
          ...moveFolders.map((folder) => ({
            id: `move-${folder.id}`,
            label: folderPathLabel(folder.id, labeled),
            onSelect: () => onMoveTo(node.id, folder.id),
          })),
        ],
      });

      if (!inVault && vault && onMoveToVault) {
        items.push({
          kind: "action",
          id: "move-vault",
          label: "Move to vault…",
          disabled: !vaultUnlocked,
          onSelect: () => onMoveToVault(node.id),
        });
      }
      if (inVault && node.id !== vaultId && onMoveOutOfVault) {
        items.push({
          kind: "action",
          id: "move-out-vault",
          label: "Move out of vault…",
          disabled: !vaultUnlocked,
          onSelect: () => onMoveOutOfVault(node.id),
        });
      }

      items.push({
        kind: "action",
        id: "trash",
        label: "Move to Trash",
        disabled: !trashId,
        onSelect: () => onMoveToTrash(node.id),
      });
    }

    // Permanent deletion only from the Trash: everything else goes through
    // Move to Trash first, so one mis-click can't destroy an essay.
    if (inTrash) {
      items.push({ kind: "separator", id: "sep-del" });
      items.push({
        kind: "action",
        id: "delete",
        label: "Delete permanently",
        danger: true,
        onSelect: () => onDeleteForever(node.id),
      });
    }

    return items;
  }

  return (
    <div className="p-3">
      <div className="mb-3">
        <div className="explorer-toolbar">
          <button
            type="button"
            title="New document"
            aria-label="New document"
            className="explorer-toolbar-btn"
            onClick={() => onNewDocument(null)}
          >
            <DocPlusIcon />
          </button>
          <button
            type="button"
            title="New folder"
            aria-label="New folder"
            className="explorer-toolbar-btn"
            onClick={() => onNewFolder(null)}
          >
            <FolderPlusIcon />
          </button>
          {onSearch && (
            <button
              type="button"
              title={`Search all essays (${formatShortcut("Mod-p", mac)})`}
              aria-label="Search all essays"
              className="explorer-toolbar-btn"
              onClick={onSearch}
            >
              <SearchIcon />
            </button>
          )}
          {onImportBackup && (
            <button
              type="button"
              title="Import backup (.zip)"
              aria-label="Import essays from a backup zip"
              className="explorer-toolbar-btn ml-auto"
              onClick={onImportBackup}
            >
              <UploadIcon />
            </button>
          )}
          {onExportAll && (
            <button
              type="button"
              title="Export all essays (.zip)"
              aria-label="Export all essays as a zip"
              className={`explorer-toolbar-btn ${onImportBackup ? "" : "ml-auto"}`}
              onClick={onExportAll}
            >
              <DownloadIcon />
            </button>
          )}
          {!vault && onCreateVault && (
            <button
              type="button"
              title="Create vault"
              aria-label="Create vault"
              className={`explorer-toolbar-btn ${onExportAll || onImportBackup ? "" : "ml-auto"}`}
              onClick={onCreateVault}
            >
              <LockIcon size={14} />
            </button>
          )}
        </div>
      </div>

      {loading && (
        <p className="text-xs text-muted" role="status" aria-live="polite">
          {loadingLabel ?? "Loading workspace…"}
        </p>
      )}
      {error && (
        <p className="mb-2 text-xs text-red-600 dark:text-red-400">{error}</p>
      )}

      <ul className="space-y-0.5 text-sm">
        {mainRoots.map((node) => (
          <TreeNode
            key={node.id}
            node={node}
            nodes={labeled}
            depth={0}
            activeNodeId={activeNodeId}
            trashId={trashId}
            vaultId={vaultId}
            vaultNames={vaultNames}
            docTitles={docTitles}
            ambiguousTitles={ambiguousTitles}
            nameTwins={nameTwins}
            githubByNode={githubByNode}
            onOpen={onOpen}
            onNewDocument={onNewDocument}
            onNewFolder={onNewFolder}
            onContextMenu={openMenu}
            collapsedIds={collapsedIds}
            onToggleCollapse={toggleCollapse}
            onReviewConflict={onReviewConflict}
          />
        ))}
      </ul>

      {unimportedGithub.length > 0 && (
        <p className="mt-3 px-2 text-[11px] leading-snug text-muted">
          GitHub has extra markdown under a mapped folder (
          {unimportedGithub.slice(0, 3).join(", ")}
          {unimportedGithub.length > 3 ? ", …" : ""}). BlogIDE did not import
          {unimportedGithub.length === 1 ? " a second essay" : " extra essays"}.
        </p>
      )}

      {vault && (
        <div className="mt-4 border-t border-border pt-3">
          <button
            type="button"
            className="flex w-full items-center gap-1 rounded px-2 py-1.5 text-left text-xs font-mono uppercase tracking-wider text-muted hover:bg-panel hover:text-foreground"
            onClick={() => {
              if (!vaultUnlocked) {
                onUnlockVault?.();
                return;
              }
              setVaultOpen((o) => !o);
            }}
            onContextMenu={(e) => openMenu(e, vault)}
          >
            <TreeCaret expanded={vaultUnlocked && vaultOpen} />
            <LockIcon open={vaultUnlocked} />
            Vault
          </button>
          {vaultUnlocked && vaultOpen && (
            <ul className="mt-0.5 space-y-0.5 text-sm">
              {childrenOf(labeled, vault.id).length === 0 ? (
                <li className="px-2 py-1 text-xs text-muted">Empty</li>
              ) : (
                childrenOf(labeled, vault.id).map((node) => (
                  <TreeNode
                    key={node.id}
                    node={node}
                    nodes={labeled}
                    depth={0}
                    activeNodeId={activeNodeId}
                    trashId={trashId}
                    vaultId={vaultId}
                    vaultNames={vaultNames}
                    docTitles={docTitles}
                    ambiguousTitles={ambiguousTitles}
                    nameTwins={nameTwins}
                    githubByNode={githubByNode}
                    onOpen={onOpen}
                    onNewDocument={onNewDocument}
                    onNewFolder={onNewFolder}
                    onContextMenu={openMenu}
                    collapsedIds={collapsedIds}
                    onToggleCollapse={toggleCollapse}
                    onReviewConflict={onReviewConflict}
                  />
                ))
              )}
            </ul>
          )}
        </div>
      )}

      {trash && (
        <div className="mt-4 border-t border-border pt-3">
          <button
            type="button"
            className="flex w-full items-center gap-1 rounded px-2 py-1.5 text-left text-xs font-mono uppercase tracking-wider text-muted hover:bg-panel hover:text-foreground"
            onClick={() => setTrashOpen((o) => !o)}
            onContextMenu={(e) => openMenu(e, trash)}
          >
            <TreeCaret expanded={trashOpen} />
            {systemFolderDisplayName(trash)}
            {trashChildren.length > 0 && (
              <span className="ml-auto normal-case tracking-normal">
                {trashChildren.length}
              </span>
            )}
          </button>
          {trashOpen && (
            <ul className="mt-0.5 space-y-0.5 text-sm">
              {trashChildren.length === 0 ? (
                <li className="px-2 py-1 text-xs text-muted">Empty</li>
              ) : (
                trashChildren.map((node) => (
                  <TreeNode
                    key={node.id}
                    node={node}
                    nodes={labeled}
                    depth={0}
                    activeNodeId={activeNodeId}
                    trashId={trashId}
                    vaultId={vaultId}
                    vaultNames={vaultNames}
                    docTitles={docTitles}
                    ambiguousTitles={ambiguousTitles}
                    nameTwins={nameTwins}
                    githubByNode={githubByNode}
                    onOpen={onOpen}
                    onNewDocument={onNewDocument}
                    onNewFolder={onNewFolder}
                    onContextMenu={openMenu}
                    collapsedIds={collapsedIds}
                    onToggleCollapse={toggleCollapse}
                    onReviewConflict={onReviewConflict}
                  />
                ))
              )}
            </ul>
          )}
        </div>
      )}

      {menu && (
        <ExplorerContextMenu
          x={menu.x}
          y={menu.y}
          items={buildMenuItems(menu.node)}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

function DocPlusIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M4 1.5h5.5L13 5v9.5H4V1.5z"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path d="M9.5 1.5V5H13" stroke="currentColor" strokeWidth="1.2" />
      <path
        d="M8 8v4M6 10h4"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function PinIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden
      className="shrink-0"
    >
      <path
        d="M9.5 2.5l4 4-1.6.5-2.2 2.2.3 2.8-1.5-.1-2.4-2.4L3 12.6 2.4 12l3.1-3.1L3.1 6.5 3 5l2.8.3L8 3.1l.5-1.6z"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth="0.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function UploadIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M8 10V2.5M5 5l3-3 3 3"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M2.5 11.5v2.5h11v-2.5"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M8 2v7.5M5 7l3 3 3-3"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M2.5 11.5v2.5h11v-2.5"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function KebabIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <circle cx="8" cy="3.5" r="1.25" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="8" cy="12.5" r="1.25" />
    </svg>
  );
}

function FolderPlusIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M1.5 4.5h4l1.5 1.5H14.5v7.5H1.5V4.5z"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path
        d="M8 8v4M6 10h4"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function ColorDot({ color }: { color: string | null | undefined }) {
  if (!color) return null;
  return (
    <span
      className="inline-block size-2 shrink-0 rounded-full"
      style={{ backgroundColor: color }}
      aria-hidden
    />
  );
}

function TreeNode({
  node,
  nodes,
  depth,
  activeNodeId,
  trashId,
  docTitles,
  ambiguousTitles,
  nameTwins,
  githubByNode,
  onOpen,
  onNewDocument,
  onNewFolder,
  onContextMenu,
  collapsedIds,
  onToggleCollapse,
  onReviewConflict,
  vaultId,
  vaultNames,
}: {
  node: WorkspaceNode;
  nodes: WorkspaceNode[];
  depth: number;
  activeNodeId: string | null;
  trashId: string | null;
  vaultId?: string | null;
  vaultNames?: Map<string, string>;
  docTitles?: Map<string, string>;
  ambiguousTitles: Set<string>;
  nameTwins: Map<string, Array<{ nodeId: string; label: string }>>;
  githubByNode?: Map<string, GithubMapStatus>;
  onOpen: (nodeId: string) => void;
  onNewDocument: (parentId: string | null) => void;
  onNewFolder: (parentId: string | null) => void;
  onContextMenu: (e: MouseEvent, node: WorkspaceNode) => void;
  collapsedIds: Set<string>;
  onToggleCollapse: (id: string) => void;
  onReviewConflict?: (copyId: string) => void;
}) {
  // System folders are rendered separately; never nest them in the main tree.
  const visibleKids = childrenOf(nodes, node.id).filter(
    (c) => c.system_key !== "trash" && c.system_key !== "inbox" && c.system_key !== "vault"
  );

  const paddingLeft = 8 + depth * 12;
  const label = explorerLabel(node, nodes, docTitles, ambiguousTitles, vaultNames);
  const stem = fileStem({ ...node, name: vaultNames?.get(node.id) ?? node.name });
  const tip = label !== stem ? `${label} (${vaultNames?.get(node.id) ?? node.name})` : label;
  const twins = nameTwins.get(node.id) ?? [];
  const showLock = Boolean(vaultId && isInVault(node.id, nodes, vaultId));

  if (node.kind === "folder") {
    const expanded = !collapsedIds.has(node.id);
    return (
      <li>
        <div
          className="explorer-folder-row group flex items-center gap-0.5 rounded px-2 py-1 text-muted hover:bg-panel/50"
          style={{ paddingLeft }}
          onContextMenu={(e) => onContextMenu(e, node)}
        >
          <button
            type="button"
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 truncate text-left text-sm font-medium"
            aria-expanded={expanded}
            title={expanded ? `Collapse ${tip}` : `Expand ${tip}`}
            onClick={() => onToggleCollapse(node.id)}
          >
            <TreeCaret expanded={expanded} />
            <ColorDot color={node.color} />
            <span className="truncate">{label}/</span>
            {showLock && <LockIcon size={11} />}
            <GithubMappingIcon status={githubByNode?.get(node.id)} />
            {node.pinned && (
              <span className="ml-0.5 inline-flex shrink-0 text-muted" title="Pinned">
                <PinIcon />
              </span>
            )}
          </button>
          <span className="explorer-folder-actions inline-flex shrink-0 gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            {!isInTrash(node.id, nodes, trashId) && (
              <>
                <button
                  type="button"
                  title={`New document in ${node.name}`}
                  aria-label={`New document in ${node.name}`}
                  className="explorer-icon-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onNewDocument(node.id);
                  }}
                >
                  <DocPlusIcon />
                </button>
                <button
                  type="button"
                  title={`New folder in ${node.name}`}
                  aria-label={`New folder in ${node.name}`}
                  className="explorer-icon-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onNewFolder(node.id);
                  }}
                >
                  <FolderPlusIcon />
                </button>
              </>
            )}
            <button
              type="button"
              title={`Options for ${node.name}`}
              aria-label={`Options for ${node.name}`}
              className="explorer-icon-btn"
              onClick={(e) => onContextMenu(e, node)}
            >
              <KebabIcon />
            </button>
          </span>
        </div>
        {expanded && visibleKids.length > 0 && (
          <ul>
            {visibleKids.map((child) => (
              <TreeNode
                key={child.id}
                node={child}
                nodes={nodes}
                depth={depth + 1}
                activeNodeId={activeNodeId}
                trashId={trashId}
                vaultId={vaultId}
                vaultNames={vaultNames}
                docTitles={docTitles}
                ambiguousTitles={ambiguousTitles}
                nameTwins={nameTwins}
                githubByNode={githubByNode}
                onOpen={onOpen}
                onNewDocument={onNewDocument}
                onNewFolder={onNewFolder}
                onContextMenu={onContextMenu}
                collapsedIds={collapsedIds}
                onToggleCollapse={onToggleCollapse}
                onReviewConflict={onReviewConflict}
              />
            ))}
          </ul>
        )}
      </li>
    );
  }

  if (node.kind === "link") {
    return (
      <li>
        <div
          className="group flex items-center rounded hover:bg-panel"
          onContextMenu={(e) => onContextMenu(e, node)}
        >
          <a
            href={node.url ?? "#"}
            target="_blank"
            rel="noreferrer"
            className="flex min-w-0 flex-1 items-center gap-1.5 truncate rounded px-2 py-1.5 text-muted hover:text-foreground"
            style={{ paddingLeft }}
            title={node.url ?? node.name}
          >
            <ColorDot color={node.color} />
            <span className="truncate">↗ {label}</span>
            {node.pinned && (
              <span className="ml-0.5 inline-flex text-muted" title="Pinned">
                <PinIcon />
              </span>
            )}
          </a>
          <RowKebab node={node} onContextMenu={onContextMenu} />
        </div>
      </li>
    );
  }

  const active = node.id === activeNodeId;
  const conflict = classifyConflict(node);
  const origin = conflict?.originId
    ? nodes.find((candidate) => candidate.id === conflict.originId)
    : null;
  const conflictTime = conflict
    ? formatConflictTimestamp(conflict.createdAt)
    : null;
  const conflictTip = conflict
    ? `${conflict.badge}: ${node.name} · ${
        origin ? `original ${origin.name}` : "original unavailable"
      } · ${conflictTime}`
    : "";
  return (
    <li>
      <div
        className={`group flex items-center rounded ${
          active ? "bg-panel" : "hover:bg-panel/70"
        }`}
        onContextMenu={(e) => onContextMenu(e, node)}
      >
        <button
          type="button"
          onClick={() => onOpen(node.id)}
          className={`flex min-w-0 flex-1 items-center gap-1.5 truncate rounded px-2 py-1.5 text-left ${
            active
              ? "font-medium text-foreground"
              : "text-muted hover:text-foreground"
          }`}
          style={{ paddingLeft }}
          title={tip}
        >
          <ColorDot color={node.color} />
          <span className="truncate">{label}</span>
          {showLock && <LockIcon size={11} />}
          <GithubMappingIcon status={githubByNode?.get(node.id)} />
          {twins.length > 0 && (
            <SameNameCopyChip twins={twins} />
          )}
          {node.pinned && (
            <span className="ml-0.5 inline-flex shrink-0 text-muted" title="Pinned">
              <PinIcon />
            </span>
          )}
        </button>
        {conflict &&
          (conflict.resolvable && onReviewConflict ? (
            <button
              type="button"
              onClick={() => onReviewConflict(node.id)}
              className="mr-1 inline-flex shrink-0 items-center gap-1 rounded border border-amber-500/50 bg-amber-500/10 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
              title={`${conflictTip} · Review conflict`}
              aria-label={`Review conflict for ${label}`}
            >
              <span>{conflict.badge}</span>
              <span className="font-normal normal-case tracking-normal text-muted">
                {conflictTime}
              </span>
            </button>
          ) : (
            <span
              className={`mr-1 inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${
                conflict.badge === "Local copy"
                  ? "border-border bg-panel text-muted"
                  : "border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300"
              }`}
              title={conflictTip}
            >
              <span>{conflict.badge}</span>
              <span className="font-normal normal-case tracking-normal text-muted">
                {conflictTime}
              </span>
            </span>
          ))}
        <RowKebab node={node} onContextMenu={onContextMenu} />
      </div>
    </li>
  );
}

/** Hover-revealed ⋯ button opening the same menu as a right-click. */
function RowKebab({
  node,
  onContextMenu,
}: {
  node: WorkspaceNode;
  onContextMenu: (e: MouseEvent, node: WorkspaceNode) => void;
}) {
  return (
    <button
      type="button"
      title={`Options for ${node.name}`}
      aria-label={`Options for ${node.name}`}
      className="explorer-icon-btn mr-1 shrink-0 opacity-0 transition-opacity focus:opacity-100 group-hover:opacity-100"
      onClick={(e) => onContextMenu(e, node)}
    >
      <KebabIcon />
    </button>
  );
}

function SameNameCopyChip({
  twins,
}: {
  twins: Array<{ nodeId: string; label: string }>;
}) {
  const labels = twins.map((twin) => twin.label);
  const shown = labels[0] ?? "another file";
  const extra = labels.length > 1 ? ` (+${labels.length - 1})` : "";
  return (
    <span
      className="explorer-same-name-chip"
      title={`Same file name as ${labels.join(", ")}. BlogIDE did not create this from GitHub.`}
    >
      also {shown}
      {extra}
    </span>
  );
}

function GithubMappingIcon({
  status,
}: {
  status?: GithubMapStatus;
}) {
  if (!status) return null;
  const broken = githubMapLooksBroken(status);
  const healthClass = githubStatusToneClass(status);
  return (
    <span
      className={`explorer-github-icon ${healthClass}`}
      title={githubStatusTitle(status)}
      aria-label={githubStatusTitle(status)}
    >
      <GithubMark size={12} struck={broken} />
    </span>
  );
}
