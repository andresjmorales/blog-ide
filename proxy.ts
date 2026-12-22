import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isSupabaseConfigured } from "@/lib/supabase/config";

const PUBLIC_PATHS = [
  "/",
  "/login",
  "/signup",
  "/reset",
  "/reset/confirm",
  "/auth/confirm",
  "/auth/continue",
  "/hosting",
];

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  // Not configured yet (fresh clone / placeholder env): skip auth entirely.
  if (!isSupabaseConfigured()) {
    return response;
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Refresh the session if needed (do not remove: keeps auth tokens alive).
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;
  const isPublic = PUBLIC_PATHS.includes(pathname);

  if (!user && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  if (user && (pathname === "/login" || pathname === "/signup" || pathname === "/")) {
    const url = request.nextUrl.clone();
    url.pathname = "/editor";
    url.search = "";
    return NextResponse.redirect(url);
  }

  return response;
}

export const config = {
  matcher: [
    // Everything except API routes, static assets, and PWA files. Signed-out
    // visitors get a redirect to the login page for whatever is matched, so a
    // file in public/ that every page needs has to be listed here.
    "/((?!api|_next/static|_next/image|favicon.ico|manifest.webmanifest|sw.js|theme-init.js|offline.html|opengraph-image|icons/|vendor/|.*\\.(?:svg|png|jpg|jpeg|webp|ico)$).*)",
  ],
};
