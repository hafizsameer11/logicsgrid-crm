import { NextResponse, type NextRequest } from "next/server";

const PUBLIC = ["/login", "/setup", "/u/", "/api/", "/_next", "/favicon"];

/** Cheap gate: no session cookie, no app pages. Real session checks happen server-side. */
export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC.some((p) => pathname.startsWith(p))) return NextResponse.next();
  if (!req.cookies.get("lgc_session")) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
