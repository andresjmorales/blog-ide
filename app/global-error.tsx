"use client";

import "./globals.css";
import { useEffect } from "react";
import { ErrorScreen } from "@/components/ErrorScreen";

/** The root layout itself crashed, so this renders its own document. */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">
        <ErrorScreen detail={error.digest ?? error.message} onRetry={reset} />
      </body>
    </html>
  );
}
