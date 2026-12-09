/** Keep authentication returns on this application, including after URL normalization. */
export function safeDestination(value: string | null, origin: string): string {
  if (!value || value !== value.trim() || value.length > 4_096) return "/";
  if (/[\\\u0000-\u001f\u007f]/.test(value) || /%(?:00|0a|0d|5c)/i.test(value)) return "/";
  if (value.startsWith("//")) return "/";

  try {
    const base = new URL(origin);
    const destination = new URL(value, base.origin);
    if (
      !["http:", "https:"].includes(base.protocol) ||
      destination.origin !== base.origin ||
      destination.pathname.startsWith("//") ||
      destination.username ||
      destination.password
    ) return "/";

    return `${destination.pathname}${destination.search}${destination.hash}`;
  } catch {
    return "/";
  }
}
