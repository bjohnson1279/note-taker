import { isIP } from 'node:net';

/**
 * Read TRUST_PROXY: the addresses or CIDR ranges of the proxies in front of the
 * API, separated by commas. Only they may say who the visitor is, through
 * X-Forwarded-For. Returns false (trust nobody) when it isn't set.
 *
 * Trusting everyone is refused, because callers could then invent an address per
 * request and get past the limits on logins and sign-ups.
 */
export function trustedProxies(setting: string | undefined): string[] | false {
  const proxies = (setting ?? '').split(',').map((proxy) => proxy.trim()).filter(Boolean);

  for (const proxy of proxies) {
    const [address, range, ...rest] = proxy.split('/');
    const version = isIP(address);
    const validRange =
      range === undefined ||
      (/^\d+$/.test(range) && Number(range) >= 1 && Number(range) <= (version === 6 ? 128 : 32));
    if (!version || !validRange || rest.length > 0) {
      throw new Error(
        `TRUST_PROXY must list proxy addresses or ranges, such as "10.0.0.5" or "10.0.0.0/24". Got "${proxy}".`,
      );
    }
  }

  return proxies.length > 0 && proxies;
}
