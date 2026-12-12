/**
 * SSRF protection: classify IP addresses and decide whether a resolved address
 * may be contacted. Used by the fetcher's DNS lookup hook so the socket is bound
 * to the same address that was validated (no DNS-rebinding window).
 */
import net from "node:net";

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
}

const V4_BLOCKS: [string, number][] = [
  ["0.0.0.0", 8],        // "this" network
  ["10.0.0.0", 8],       // private
  ["100.64.0.0", 10],    // carrier-grade NAT
  ["127.0.0.0", 8],      // loopback
  ["169.254.0.0", 16],   // link-local incl. cloud metadata 169.254.169.254
  ["172.16.0.0", 12],    // private
  ["192.0.0.0", 24],     // IETF protocol assignments
  ["192.0.2.0", 24],     // TEST-NET-1
  ["192.88.99.0", 24],   // 6to4 relay anycast
  ["192.168.0.0", 16],   // private
  ["198.18.0.0", 15],    // benchmarking
  ["198.51.100.0", 24],  // TEST-NET-2
  ["203.0.113.0", 24],   // TEST-NET-3
  ["224.0.0.0", 4],      // multicast
  ["240.0.0.0", 4],      // reserved
  ["255.255.255.255", 32],
];

export function isBlockedIPv4(ip: string): boolean {
  if (net.isIPv4(ip) === false) return true;
  const n = ipv4ToInt(ip);
  return V4_BLOCKS.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (ipv4ToInt(base) & mask);
  });
}

function expandIPv6(ip: string): number[] | null {
  let addr = ip.toLowerCase();
  const zone = addr.indexOf("%");
  if (zone >= 0) addr = addr.slice(0, zone);
  // embedded IPv4 (e.g. ::ffff:1.2.3.4)
  const v4 = addr.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const n = ipv4ToInt(v4[1]);
    addr = addr.replace(v4[1], `${((n >>> 16) & 0xffff).toString(16)}:${(n & 0xffff).toString(16)}`);
  }
  const [head, tail] = addr.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined ? (tail ? tail.split(":") : []) : [];
  if (addr.includes("::")) {
    const fill = 8 - h.length - t.length;
    if (fill < 0) return null;
    return [...h, ...Array(fill).fill("0"), ...t].map((x) => parseInt(x, 16));
  }
  if (h.length !== 8) return null;
  return h.map((x) => parseInt(x, 16));
}

export function isBlockedIPv6(ip: string): boolean {
  const w = expandIPv6(ip);
  if (!w || w.some((x) => Number.isNaN(x))) return true;
  const allZeroPrefix = (n: number) => w.slice(0, n).every((x) => x === 0);
  if (allZeroPrefix(8)) return true;                                  // ::
  if (allZeroPrefix(7) && w[7] === 1) return true;                    // ::1 loopback
  if (allZeroPrefix(5) && w[5] === 0xffff) {                          // ::ffff:a.b.c.d (IPv4-mapped)
    return isBlockedIPv4(`${w[6] >> 8}.${w[6] & 255}.${w[7] >> 8}.${w[7] & 255}`);
  }
  if (allZeroPrefix(6)) return true;                                  // deprecated IPv4-compatible
  if (w[0] === 0x64 && w[1] === 0xff9b) {                             // 64:ff9b::/96 NAT64 → check embedded v4
    return isBlockedIPv4(`${w[6] >> 8}.${w[6] & 255}.${w[7] >> 8}.${w[7] & 255}`);
  }
  if ((w[0] & 0xfe00) === 0xfc00) return true;                        // fc00::/7 unique local
  if ((w[0] & 0xffc0) === 0xfe80) return true;                        // fe80::/10 link-local
  if ((w[0] & 0xffc0) === 0xfec0) return true;                        // fec0::/10 site-local (deprecated)
  if ((w[0] & 0xff00) === 0xff00) return true;                        // ff00::/8 multicast
  if (w[0] === 0x2001 && w[1] === 0x0db8) return true;                // documentation
  if (w[0] === 0x2002) return true;                                   // 6to4 (can embed private v4)
  if (w[0] === 0x2001 && w[1] === 0) return true;                     // Teredo
  if (w[0] === 0x0100 && allZeroPrefix(0) && w[1] === 0 && w[2] === 0 && w[3] === 0) return true; // discard 100::/64
  return false;
}

export function isBlockedAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return isBlockedIPv4(ip);
  if (family === 6) return isBlockedIPv6(ip);
  return true;
}

const BLOCKED_HOSTNAMES = [/^localhost$/i, /\.localhost$/i, /\.local$/i, /\.internal$/i, /\.home\.arpa$/i, /^metadata\.google\.internal$/i];

/** Reject hostnames that are IP literals in a blocked range or obviously internal names. */
export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) return isBlockedAddress(host);
  // Numeric forms like 2130706433 or 0x7f.1 are ambiguous; reject.
  if (/^[0-9.]+$/.test(host) || /^0x[0-9a-f]+/i.test(host) || /(^|\.)0x/i.test(host)) return true;
  return BLOCKED_HOSTNAMES.some((re) => re.test(host));
}
