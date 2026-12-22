import type { Metadata } from "next";
import Link from "next/link";
import { PRODUCT_NAME } from "@/lib/brand";

export const metadata: Metadata = { title: `Page not found · ${PRODUCT_NAME}` };

export default function NotFound() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
      <h1 className="mb-3 text-2xl font-semibold tracking-tight">
        There&apos;s nothing at this address
      </h1>
      <p className="mb-6 max-w-md text-muted">
        The link may be mistyped, or the page may have moved.
      </p>
      <Link
        href="/"
        className="inline-flex rounded border border-accent bg-accent/10 px-4 py-2 text-sm font-medium text-accent hover:bg-accent/20"
      >
        Go to {PRODUCT_NAME}
      </Link>
    </main>
  );
}
