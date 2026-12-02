import "server-only";
import { headers } from "next/headers";

const isLocal = (url: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?/i.test(url);
const clean = (url: string) => url.replace(/\/+$/, "");

/**
 * The public address of the HRIS, used in invite / reset links and emails.
 *
 *   1. NEXT_PUBLIC_APP_URL, unless it still points at localhost
 *   2. Vercel's production domain (VERCEL_PROJECT_PRODUCTION_URL, set by Vercel)
 *   3. the address of the current request (local development, previews)
 *   4. http://localhost:3000
 *
 * This keeps links correct on the live site even if NEXT_PUBLIC_APP_URL was
 * left at its local value.
 */
export async function appUrl(): Promise<string> {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured && !isLocal(configured)) return clean(configured);

  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercel) return clean(vercel.startsWith("http") ? vercel : `https://${vercel}`);

  try {
    const h = await headers();
    const host = h.get("x-forwarded-host") ?? h.get("host");
    if (host) {
      const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
      return `${proto.split(",")[0].trim()}://${host.split(",")[0].trim()}`;
    }
  } catch {
    // Outside a request (cron, after()): fall through.
  }
  return clean(configured || "http://localhost:3000");
}
