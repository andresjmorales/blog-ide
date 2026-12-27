"use client";

import { useEffect } from "react";

type Props = {
  open: boolean;
  onClose: () => void;
};

export function HelpPanel({ open, onClose }: Props) {
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="settings-overlay" role="presentation">
      <button
        type="button"
        className="settings-backdrop"
        aria-label="Close help"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-title"
        className="settings-panel"
      >
        <div className="settings-panel-header">
          <h2 id="help-title">Help</h2>
          <button type="button" onClick={onClose} aria-label="Close help">
            Close
          </button>
        </div>

        <section className="settings-section">
          <h3>Writing</h3>
          <p className="settings-help">
            BlogIDE is a markdown-native essay editor. Use the toolbar for
            formatting, or switch to Source for raw markdown. The essay title
            and the file name stay in sync.
          </p>
        </section>

        <section className="settings-section">
          <h3>Footnotes</h3>
          <p className="settings-help">
            Insert a footnote from the toolbar (or Ctrl+Shift+F). The editor
            opens right away. Hover a number to preview; click to keep it open.
            Drag the green number to move that note to another spot in the
            essay. The numbers (and any open footnote editors) update to match
            the new order; the note text stays with its mark. Pin keeps the
            note open when you click back into the essay. Unpin leaves it where
            it is until you click the essay again. The sidenote rail lists
            every note; keep it Linked to scroll with the essay, or Free to
            browse notes on their own. Deleted notes for the current essay stay
            in a collapsed section at the bottom of the rail so you can restore
            or dismiss them. In the Notes list at the end of the essay, click a
            note to edit it right there; Esc or a click elsewhere finishes.
            Notes can hold inline math (TeX button or Ctrl+Shift+E) but not
            headings, images, or other footnotes. Document and link pins keep
            their layout if you reload the tab.
          </p>
        </section>

        <section className="settings-section">
          <h3>Files</h3>
          <p className="settings-help">
            Use the icon buttons (new document / new folder) or hover a folder
            for the same actions. New document can also Import from .md / .txt /
            .docx (Word needs Pandoc on the server), or Import from GitHub by
            pasting a link to a .md file, which also maps the essay to that file
            for Push and Pull. A new account starts with
            essays/, drafts/, welcome.md, and scratchpad.md; those are ordinary
            items, so trashing them does not bring them back. Nest folders (e.g.
            essays/Veganism/). Pop out any document to keep a scratchpad
            floating. Right-click a folder or essay and use GitHub → Map,
            Pull, or Push (token stays on this device).
            The open essay can also be mapped under Essay settings → GitHub
            to a <code>.md</code> file (for example <code>drafts/new-essay.md</code>);
            first push creates that file if it is missing. Mapping an essay to a
            folder name is refused, because that would replace the folder on
            GitHub. Mapped items show a small GitHub icon: green if the path
            is still there, orange if it is new or git moved it, slash if git
            moved or deleted it.
            Two essays with the same file name get an “also …” chip so a
            workspace copy is obvious; GitHub extras under a mapped folder
            are listed and never imported as a new essay. Click a
            link (or Ctrl+K) for the link menu with Open Graph preview, Open,
            Pin, and Library. The{" "}
            <strong>Library</strong> panel (right dock, or pop it out) is
            one list of saved links, PDFs, Zotero hits, and BibTeX
            (paste or upload a .bib into the Library). Expand a row to
            cite, open, Copy URL, or remove it. Cited here is the
            bibliography for footnotes still in the essay (Copy list).
            Links in this essay lists every hyperlink, with a count if you
            used it more than once; expand a row to open it or add it to
            Library or Zotero.
            Toolbar Cite opens that panel (or a sheet on a phone). Use the essay
            menu → Preview in new tab for
            publication-style HTML. Copy → Rich text is the same formatted
            paste as selecting the essay and copying. Copy → Markdown copies
            the source. Copy → HTML pastes publication HTML. Prepare publish
            opens the Publish panel: Substack steps (native footnotes, title
            and subtitle, the helper), copy formats for other editors
            (bracketed [1], superscripts, linked endnotes), and a link check. Export Word when Pandoc is
            installed, or Push to GitHub. An optional Vault folder (Settings →
            Vault) encrypts titles and essay bodies in this browser before they
            are stored; it is free and the passphrase is not your sign-in
            password. Edits save locally first, then sync
            online.
          </p>
        </section>

        <section className="settings-section">
          <h3>Notes &amp; Shell</h3>
          <p className="settings-help">
            Notes to self land in Notes channels (default <code>general</code>) as
            a chat-style stream — open the <strong>Notes</strong> panel from the
            Panels menu. Channel files are managed from the Notes manager icon in
            that panel (new channel, open channel doc, rename, trash), not from
            the Files tree. In the AI chat, type <code>@</code> and pick a
            channel (or type its name, like <code>@general</code>) to send its
            newest notes with that message; @ also lists Library PDFs, which go to
            the model as files (by link with an Anthropic key, otherwise inline up
            to 3 MB). On phone, the header Notes button opens capture mode;
            Shell can open by default (Settings → Editor). A pinned
            scratchpad.md is seeded for scraps; treat it like any other essay.
            Optional Pushbullet or ntfy capture (Settings → Integrations)
            maps a virtual device or an ntfy topic to each Notes channel. Send
            from the Pushbullet or ntfy app with BlogIDE closed; the next time
            you open BlogIDE on a computer or phone, those notes catch up.
            Tokens and topic names are encrypted on your account after you paste
            them into Settings, never into a chat. Notes refresh pulls
            Pushbullet and ntfy immediately; background catch-up is every couple
            of minutes if the live stream is blocked. Create a Pushbullet token on
            the Pushbullet account page (Settings → Account). Ad blockers such
            as uBlock Origin often block Pushbullet’s hosts; BlogIDE talks to
            Pushbullet through this site so you usually do not need to disable
            the blocker. If Test token still fails, open the circled ? next to
            Pushbullet in Settings.
          </p>
        </section>

        <section className="settings-section">
          <h3>Shortcuts</h3>
          <ul className="settings-help list-disc space-y-1 pl-4">
            <li>
              <kbd>Ctrl</kbd>+<kbd>B</kbd> / <kbd>I</kbd>: bold / italic
            </li>
            <li>
              <kbd>Ctrl</kbd>+<kbd>.</kbd> / <kbd>,</kbd>: superscript /
              subscript
            </li>
            <li>
              <kbd>Ctrl</kbd>+<kbd>K</kbd>: link
            </li>
            <li>
              <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>: footnote
            </li>
            <li>
              <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd> /{" "}
              <kbd>D</kbd>: inline / display math (turns selected text into
              math). In the LaTeX box, Enter (inline) or{" "}
              <kbd>Ctrl</kbd>+<kbd>Enter</kbd> applies and closes; Esc cancels.
              Pasting <code>$…$</code>, <code>$$…$$</code>, or rendered math
              inserts it as math.
            </li>
            <li>
              <kbd>Ctrl</kbd>+<kbd>F</kbd> / <kbd>H</kbd>: find / replace
              (soft highlights; Enter = next match). Choose where to look:
              text, headings, footnotes, and, if you ask for them, link URLs
              and code. A match in a footnote opens its card and is
              highlighted in the sidebar and the notes list too
            </li>
            <li>
              <kbd>Ctrl</kbd>+<kbd>\</kbd>: toggle markdown split / rich text
            </li>
            <li>
              Copyedit (pencil): a formatting check (straight quotes, dashes
              off house style, double spaces, repeated words) with Find and
              one-click fixes, a dash converter (e.g. British “ – ” to “—”),
              AI proofread and consistency passes you review one by one, and
              Import fixes for pasted text (footnote links, wrapped lines);
              Aa+ = extra formatting (inline code, superscript, subscript,
              code block, convert case), customizable under Settings →
              Toolbar; Cite opens the
              Library panel (or a sheet on a phone) to search Zotero,
              saved items, or paste BibTeX into the Library, insert a footnote, Copy URL, or
              Add to Zotero
            </li>
            <li>
              <kbd>?</kbd>: shortcut cheatsheet (when not typing in the essay)
            </li>
            <li>
              Paste or drag an image into the essay to upload (select it to add
              alt text). Offline inserts stay in the essay until you reconnect.
            </li>
            <li>
              fetch(bible) (Settings → Integrations, off by default): highlights
              English scripture references; essay menu → Open Bible opens the pinned
              reader (Berean Standard Bible)
            </li>
            <li>
              <kbd>Esc</kbd>: close floating footnote / dialogs
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}
