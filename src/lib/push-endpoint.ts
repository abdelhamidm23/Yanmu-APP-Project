/**
 * The phone makers' push services. The server sends to the address a phone gives, so it must be one
 * of these and never an address inside the server's own network (security review 2026-11-29).
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/];

export function isPushServiceUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && (u.port === "" || u.port === "443") && PUSH_HOSTS.some((h) => h.test(u.hostname));
  } catch {
    return false;
  }
}
