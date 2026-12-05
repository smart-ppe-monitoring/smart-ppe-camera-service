import dns from "node:dns";

/**
 * Stream Host SSRF Helper (camera-service)
 *
 * Phát hiện Loopback / Cloud Metadata / hostname nội bộ cho URL luồng camera và phân giải
 * + ghim DNS trước khi mở socket (chống DNS Rebinding). Cho phép IP LAN private cho IP camera.
 * Kiểm tra HTTP redirect/DNS cho URL công khai dùng bản chuẩn trong @smart-ppe/common (shared-contracts).
 */

/**
 * Mở rộng địa chỉ IPv6 (đã bỏ dấu ngoặc vuông) thành mảng 8 hextet 16-bit (0..65535).
 * Hỗ trợ dạng nén `::` lẫn IPv4-embedded cuối chuỗi (vd: `::ffff:127.0.0.1`).
 */
function parseIpv6Hextets(raw: string): number[] | null {
  let addr = raw.split("%")[0].toLowerCase();
  if (!addr.includes(":")) return null;

  const lastColon = addr.lastIndexOf(":");
  const tail = addr.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = tail.split(".");
    if (octets.length !== 4 || !octets.every((o) => /^\d+$/.test(o))) {
      return null;
    }
    const nums = octets.map(Number);
    if (nums.some((n) => n < 0 || n > 255)) return null;
    const h1 = ((nums[0] << 8) | nums[1]).toString(16);
    const h2 = ((nums[2] << 8) | nums[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${h1}:${h2}`;
  }

  const halves = addr.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right =
    halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const totalProvided = left.length + right.length;

  if (halves.length === 1 && totalProvided !== 8) return null;
  if (halves.length === 2 && totalProvided >= 8) return null;

  const missingZeros = halves.length === 2 ? 8 - totalProvided : 0;
  const parts = [...left, ...Array(missingZeros).fill("0"), ...right];
  if (parts.length !== 8 || !parts.every((p) => /^[0-9a-f]{1,4}$/.test(p))) {
    return null;
  }
  return parts.map((p) => parseInt(p, 16));
}

function hextetsToIpv4(h1: number, h2: number): string {
  return `${(h1 >> 8) & 0xff}.${h1 & 0xff}.${(h2 >> 8) & 0xff}.${h2 & 0xff}`;
}

function extractEmbeddedIpv4(ip: string): string | null {
  const h = parseIpv6Hextets(ip);
  if (!h) return null;

  const isZeroFirst5 =
    h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
  const isZeroFirst4 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0;

  // ::ffff:x.x.x.x
  if (isZeroFirst5 && h[5] === 0xffff) {
    return hextetsToIpv4(h[6], h[7]);
  }
  // ::ffff:0:x.x.x.x (SIIT / IPv4-translated)
  if (isZeroFirst4 && h[4] === 0xffff && h[5] === 0) {
    return hextetsToIpv4(h[6], h[7]);
  }
  // ::x.x.x.x (IPv4-compatible, excluding :: and ::1)
  if (isZeroFirst5 && h[5] === 0 && (h[6] !== 0 || h[7] > 1)) {
    return hextetsToIpv4(h[6], h[7]);
  }
  // NAT64 well-known prefix 64:ff9b::/96 or local-use 64:ff9b:1::/48
  if (
    h[0] === 0x0064 &&
    h[1] === 0xff9b &&
    ((h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) || h[2] === 1)
  ) {
    return hextetsToIpv4(h[6], h[7]);
  }
  // 6to4 2002::/16 -> embeds IPv4 in h[1], h[2]
  if (h[0] === 0x2002) {
    return hextetsToIpv4(h[1], h[2]);
  }

  return null;
}

/**
 * Kiểm tra IP (hỗ trợ cả IPv6 transition/embedded) có trỏ tới loopback, unspecified,
 * link-local / cloud metadata (169.254.0.0/16, fe80::/10, fd00:ec2::254) hay không.
 * Lưu ý: Vẫn cho phép LAN private IPv4 (192.168.x.x, 10.x.x.x, 172.16.x.x) cho IP camera nội bộ.
 */
export function isCloudMetadataOrLoopbackIp(ip: string): boolean {
  if (!ip || typeof ip !== "string") return true;

  let trimmed = ip.trim().toLowerCase();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    trimmed = trimmed.slice(1, -1);
  }
  trimmed = trimmed.split("%")[0];

  const embeddedIpv4 = extractEmbeddedIpv4(trimmed);
  if (embeddedIpv4) {
    return isCloudMetadataOrLoopbackIp(embeddedIpv4);
  }

  const ipv4Parts = trimmed.split(".");
  if (ipv4Parts.length === 4 && ipv4Parts.every((p) => /^\d+$/.test(p))) {
    const [a, b, c, d] = ipv4Parts.map(Number);
    if ([a, b, c, d].some((n) => n < 0 || n > 255 || isNaN(n))) {
      return true;
    }
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 cloud metadata / link-local
    return false;
  }

  if (trimmed.includes(":")) {
    const h = parseIpv6Hextets(trimmed);
    if (!h) return true;
    const allZeroExceptLast =
      h[0] === 0 &&
      h[1] === 0 &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0 &&
      h[6] === 0;
    if (allZeroExceptLast && (h[7] === 0 || h[7] === 1)) return true; // :: / ::1
    if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local / cloud metadata
    if ((h[0] & 0xff00) === 0xff00) return true; // multicast
    // fd00:ec2::254 (AWS IPv6 metadata)
    if (
      h[0] === 0xfd00 &&
      h[1] === 0x0ec2 &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0 &&
      h[6] === 0 &&
      h[7] === 0x0254
    ) {
      return true;
    }
    return false;
  }

  return true;
}

/**
 * Kiểm tra xem hostname có trỏ tới địa chỉ cloud metadata (169.254.x.x, metadata.google.internal),
 * internal service hostname đơn (vd: `redis`, `ppe-postgres`), hoặc loopback/IPv6 bypass hay không.
 */
export function isCloudMetadataOrLoopbackHost(hostname: string): boolean {
  if (!hostname || typeof hostname !== "string") return true;
  let host = hostname.toLowerCase().trim().replace(/\.+$/, "");
  if (!host) return true;

  const unbracketed =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;

  if (
    unbracketed === "localhost" ||
    unbracketed.endsWith(".localhost") ||
    unbracketed === "metadata.google.internal" ||
    unbracketed.endsWith(".internal") ||
    unbracketed.endsWith(".local")
  ) {
    return true;
  }

  // Bare single-label hostname (vd: "redis", "ppe-postgres", "identity-service") -> chặn quét dịch vụ Docker nội bộ
  if (!unbracketed.includes(".") && !unbracketed.includes(":")) {
    return true;
  }

  // IP literal (IPv4 or IPv6 including transition forms like [::ffff:127.0.0.1] or 64:ff9b::169.254.169.254)
  const isIp =
    /^\d+\.\d+\.\d+\.\d+$/.test(unbracketed) || unbracketed.includes(":");
  if (isIp) {
    return isCloudMetadataOrLoopbackIp(unbracketed);
  }

  return false;
}

/**
 * Phân giải DNS cho streamUrl và ghim địa chỉ IP an toàn trước khi mở TCP socket (chống DNS Rebinding & SSRF).
 */
export async function resolveAndPinStreamHost(
  hostname: string,
  dnsLookup?: (
    host: string,
    options: { all: boolean },
  ) => Promise<Array<{ address: string; family?: number }>>,
): Promise<string> {
  if (!hostname || isCloudMetadataOrLoopbackHost(hostname)) {
    throw new Error("BLOCKED_STREAM_HOST");
  }

  const unbracketed =
    hostname.startsWith("[") && hostname.endsWith("]")
      ? hostname.slice(1, -1).trim()
      : hostname.trim();

  const isIp =
    /^\d+\.\d+\.\d+\.\d+$/.test(unbracketed) || unbracketed.includes(":");
  if (isIp) {
    if (isCloudMetadataOrLoopbackIp(unbracketed)) {
      throw new Error("BLOCKED_STREAM_IP");
    }
    return unbracketed;
  }

  const lookupFn =
    dnsLookup ?? ((host, opts) => dns.promises.lookup(host, opts));
  const rawRecords = await lookupFn(unbracketed, { all: true });
  const records = Array.isArray(rawRecords) ? rawRecords : [];

  if (records.length === 0) {
    throw new Error("UNRESOLVED_STREAM_HOST");
  }

  for (const record of records) {
    if (!record?.address || isCloudMetadataOrLoopbackIp(record.address)) {
      throw new Error("BLOCKED_STREAM_RESOLVED_IP");
    }
  }

  return records[0].address;
}
