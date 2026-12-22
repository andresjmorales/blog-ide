"use client";

/** What people see instead of a blank page when rendering fails. */
export function ErrorScreen({
  detail,
  onRetry,
}: {
  detail?: string;
  onRetry: () => void;
}) {
  return (
    <main
      role="alert"
      className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center"
    >
      <h1 className="mb-3 text-2xl font-semibold tracking-tight">
        Something went wrong on this page
      </h1>
      <p className="mb-6 max-w-md text-muted text-balance">
        BlogIDE saves your writing in this browser as you type, so your draft
        should still be here when the page opens again.
      </p>
      <div className="flex flex-wrap justify-center gap-3">
        <button
          type="button"
          onClick={onRetry}
          className="rounded border border-accent bg-accent/10 px-4 py-2 text-sm font-medium text-accent hover:bg-accent/20"
        >
          Try again
        </button>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded border border-border px-4 py-2 text-sm font-medium hover:bg-panel"
        >
          Reload the page
        </button>
      </div>
      {detail && (
        <details className="mt-8 max-w-md text-left text-sm text-muted">
          <summary className="cursor-pointer">Details</summary>
          <p className="mt-2 break-words font-mono text-xs">{detail}</p>
        </details>
      )}
    </main>
  );
}
