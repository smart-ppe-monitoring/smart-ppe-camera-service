import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

/**
 * URL & SSRF Helper
 *
 * Cung cấp các tiện ích kiểm tra URL, phát hiện Private IP / Loopback / Cloud Metadata,
 * phân giải DNS kiểm tra IP thật sự đằng sau domain (chống DNS Rebinding),
 * và kiểm tra chuỗi chuyển hướng HTTP redirect (chống SSRF qua redirect chaining).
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
 * Kiểm tra xem một địa chỉ IP (IPv4 hoặc IPv6) có thuộc dải private, loopback,
 * link-local, multicast, cloud metadata hoặc reserved hay không.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  if (!ip || typeof ip !== "string") return true;

  let trimmed = ip.trim().toLowerCase();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    trimmed = trimmed.slice(1, -1);
  }

  // ── Xử lý IPv4-mapped / SIIT / NAT64 / 6to4 / IPv4-compatible ──
  const embeddedIpv4 = extractEmbeddedIpv4(trimmed);
  if (embeddedIpv4) {
    return isPrivateOrReservedIp(embeddedIpv4);
  }

  // ── IPv4 Check ──
  const ipv4Parts = trimmed.split(".");
  if (ipv4Parts.length === 4 && ipv4Parts.every((p) => /^\d+$/.test(p))) {
    const [a, b, c, d] = ipv4Parts.map(Number);
    if (
      [a, b, c, d].some((octet) => octet < 0 || octet > 255 || isNaN(octet))
    ) {
      return true;
    }

    if (a === 0) return true;
    if (a === 10) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0 && c === 0) return true;
    if (a === 192 && b === 0 && c === 2) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    if (a >= 224 && a <= 239) return true;
    if (a >= 240) return true;

    return false;
  }

  // ── IPv6 Check ──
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
    if (allZeroExceptLast && (h[7] === 0 || h[7] === 1)) return true; // :: and ::1
    if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 Link-local
    if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 Multicast
    if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // 2001:db8::/32 Documentation

    return false;
  }

  return true;
}

/**
 * Kiểm tra xem hostname có thuộc dải private / loopback / reserved hay không.
 */
export function isPrivateOrReservedHost(hostname: string): boolean {
  if (!hostname) return true;

  const host = hostname.toLowerCase().trim();

  // Loopback and well-known local names
  if (host === "localhost" || host === "0.0.0.0") return true;

  // Bare hostname with no dot = intranet (e.g. "intranet", "myserver", "backend")
  if (!host.includes(".") && !host.startsWith("[")) return true;

  // .local / .internal / .localhost / .lan TLD
  if (/\.(local|internal|localhost|lan)$/.test(host)) return true;

  // Nếu hostname là IP trực tiếp (IPv4 hoặc IPv6)
  const isIp =
    /^\d+\.\d+\.\d+\.\d+$/.test(host) ||
    host.includes(":") ||
    (host.startsWith("[") && host.endsWith("]"));
  if (isIp) {
    return isPrivateOrReservedIp(host);
  }

  return false;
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

export interface IsPublicHttpUrlOptions {
  /**
   * Nếu `true`, bỏ qua kiểm tra private IP / loopback.
   * Mặc định: `process.env.NODE_ENV !== 'production'`
   * (tức là tự động cho phép private URL trong môi trường dev/test).
   */
  allowPrivate?: boolean;
}

/**
 * Kiểm tra URL có phải là public HTTP/HTTPS URL hợp lệ (Static Syntax Check).
 */
export function isPublicHttpUrl(
  urlString: string,
  options: IsPublicHttpUrlOptions = {},
): boolean {
  if (!urlString || typeof urlString !== "string") return false;
  try {
    const parsed = new URL(urlString);
    if (!["http:", "https:"].includes(parsed.protocol)) return false;

    const allowPrivate =
      options.allowPrivate ?? process.env.NODE_ENV !== "production";
    if (allowPrivate) return true;

    return !isPrivateOrReservedHost(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Kiểm tra URL có scheme http/https hợp lệ (backward-compatible, không chặn private IP).
 */
export function isValidHttpUrl(urlString: string): boolean {
  try {
    const parsed = new URL(urlString);
    return ["http:", "https:"].includes(parsed.protocol);
  } catch {
    return false;
  }
}

/**
 * Trích xuất hostname từ URL. Trả về chuỗi rỗng nếu URL không hợp lệ.
 */
export function extractDomain(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname;
  } catch {
    return "";
  }
}

export interface DnsValidationOptions {
  /**
   * Cho phép IP private (dùng cho môi trường development / unit test)
   */
  allowPrivate?: boolean;
  /**
   * Mock resolver phục vụ kiểm thử unit test độc lập
   */
  dnsLookup?: (
    hostname: string,
    options: { all: boolean },
  ) => Promise<Array<{ address: string; family: number }>>;
}

export interface DnsValidationResult {
  isValid: boolean;
  ips: string[];
  reason?: string;
}

/**
 * Phân giải toàn bộ bản ghi DNS (IPv4 & IPv6) của domain và xác minh không có IP nào trỏ về Private/Loopback/Metadata IP.
 * Chống kỹ thuật tấn công DNS Rebinding / Public domain trỏ về IP nội bộ.
 */
export async function resolveAndValidateDns(
  hostname: string,
  options: DnsValidationOptions = {},
): Promise<DnsValidationResult> {
  const allowPrivate = options.allowPrivate ?? false;
  const cleanHost = hostname.trim().replace(/^\[|\]$/g, "");

  // 1. Nếu hostname là cú pháp IP thô hoặc localhost
  if (isPrivateOrReservedHost(hostname)) {
    if (!allowPrivate) {
      return {
        isValid: false,
        ips: [hostname],
        reason: `Hostname '${hostname}' is a private, loopback, or reserved address`,
      };
    }
    // IP thô trả luôn; hostname chữ (localhost) vẫn phải phân giải sang IP số
    if (net.isIP(cleanHost) !== 0) {
      return { isValid: true, ips: [cleanHost] };
    }
  }

  // 2. Thực hiện DNS resolution lấy tất cả A và AAAA records
  try {
    const lookupFn =
      options.dnsLookup ?? ((host, opts) => dns.promises.lookup(host, opts));
    const rawRecords = await lookupFn(hostname, { all: true });
    const records: Array<{ address: string; family?: number }> = Array.isArray(
      rawRecords,
    )
      ? rawRecords
      : rawRecords
        ? [rawRecords]
        : [];

    if (records.length === 0) {
      return {
        isValid: false,
        ips: [],
        reason: `No DNS records found for host '${hostname}'`,
      };
    }

    const ips = records.map(
      (r: { address: string; family?: number }) => r.address,
    );

    // 3. Kiểm tra từng IP đã phân giải được
    for (const ip of ips) {
      if (isPrivateOrReservedIp(ip)) {
        if (!allowPrivate) {
          return {
            isValid: false,
            ips,
            reason: `Host '${hostname}' resolved to private/reserved IP: ${ip}`,
          };
        }
      }
    }

    return { isValid: true, ips };
  } catch (error: any) {
    return {
      isValid: false,
      ips: [],
      reason: `DNS resolution failed for '${hostname}': ${error?.message || "Lookup error"}`,
    };
  }
}

export interface SafeRedirectOptions extends DnsValidationOptions {
  /**
   * Số lần chuyển hướng (redirect) tối đa được phép. Mặc định: 5
   */
  maxRedirects?: number;
  /**
   * Thời gian chờ tối đa (ms). Mặc định: 5000ms
   */
  timeoutMs?: number;
  /**
   * Custom HTTP fetcher phục vụ kiểm thử unit test giả lập HTTP redirect
   */
  httpFetcher?: (url: string) => Promise<{
    status: number;
    headers: Record<string, string | string[] | undefined>;
  }>;
}

export interface SafeRedirectResult {
  isValid: boolean;
  initialUrl: string;
  finalUrl: string;
  redirectCount: number;
  redirectChain: string[];
  ips: string[];
  reason?: string;
}

/**
 * HEAD request pin socket vào các IP đã validate (chống DNS Rebinding giữa bước check và bước connect).
 */
async function sendPinnedHeadRequest(
  targetUrl: URL,
  pinnedIps: string[],
  timeoutMs: number,
): Promise<{ status: number; locationHeader?: string }> {
  const isHttps = targetUrl.protocol === "https:";
  const transport = isHttps ? https : http;
  const pinnedAddresses = pinnedIps
    .map((ip) => ip.trim().replace(/^\[|\]$/g, ""))
    .map((ip) => ({ address: ip, family: net.isIP(ip) }))
    .filter(
      (entry): entry is { address: string; family: 4 | 6 } =>
        entry.family === 4 || entry.family === 6,
    );
  if (pinnedAddresses.length === 0) {
    throw new Error(`No valid numeric IP resolved for '${targetUrl.hostname}'`);
  }
  pinnedAddresses.sort((a, b) => a.family - b.family);

  const pinnedLookup = (_hostname: string, opts: any, cb?: any) => {
    const callback = typeof opts === "function" ? opts : cb;
    if (!callback) return;
    if (opts && typeof opts === "object" && opts.all) {
      callback(null, pinnedAddresses);
      return;
    }
    const reqFamily = opts && typeof opts === "object" ? opts.family : 0;
    const chosen =
      (reqFamily === 4 || reqFamily === 6
        ? pinnedAddresses.find((entry) => entry.family === reqFamily)
        : undefined) ?? pinnedAddresses[0];
    callback(null, chosen.address, chosen.family);
  };

  return new Promise((resolve, reject) => {
    const req = transport.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname.replace(/^\[|\]$/g, ""),
        port: targetUrl.port || (isHttps ? 443 : 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: "HEAD",
        ...(pinnedAddresses.length > 1
          ? ({ autoSelectFamily: true } as Record<string, unknown>)
          : {}),
        lookup: pinnedLookup as any,
        ...(isHttps ? { servername: targetUrl.hostname } : {}),
      },
      (res) => {
        res.resume();
        const loc = res.headers.location;
        resolve({
          status: res.statusCode ?? 0,
          locationHeader: Array.isArray(loc) ? loc[0] : loc,
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on("error", (err) => reject(err));
    req.end();
  });
}

/**
 * Kiểm tra an toàn toàn diện chuỗi URL và các bước chuyển hướng HTTP Redirect.
 *
 * Quy trình:
 * 1. Validate cú pháp URL ban đầu và resolve DNS
 * 2. Theo dõi các HTTP 301/302/303/307/308 redirect từng bước
 * 3. Tại MỖI bước redirect:
 *    - Xác thực scheme phải là http: hoặc https: (chặn redirect sang file:, ftp:, gopher:, javascript:, data:)
 *    - Kiểm tra hostname đích
 *    - Phân giải DNS của hostname đích và kiểm tra tất cả IP
 *    - Phát hiện redirect vòng lặp vô tận (cycle detection)
 * 4. Trả về kết quả an toàn và URL cuối cùng
 */
export async function resolveSafeRedirectChain(
  urlString: string,
  options: SafeRedirectOptions = {},
): Promise<SafeRedirectResult> {
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 5000;
  const redirectChain: string[] = [urlString];
  let currentUrl = urlString;
  let redirectCount = 0;
  let allIps: string[] = [];

  const visitedUrls = new Set<string>();

  while (redirectCount <= maxRedirects) {
    // A. Parse URL
    let parsed: URL;
    try {
      parsed = new URL(currentUrl);
    } catch {
      return {
        isValid: false,
        initialUrl: urlString,
        finalUrl: currentUrl,
        redirectCount,
        redirectChain,
        ips: allIps,
        reason: `Invalid URL format: '${currentUrl}'`,
      };
    }

    // B. Kiểm tra Protocol
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return {
        isValid: false,
        initialUrl: urlString,
        finalUrl: currentUrl,
        redirectCount,
        redirectChain,
        ips: allIps,
        reason: `Disallowed protocol '${parsed.protocol}'. Only http: and https: are permitted.`,
      };
    }

    // C. Chống Redirect Loop
    if (visitedUrls.has(currentUrl)) {
      return {
        isValid: false,
        initialUrl: urlString,
        finalUrl: currentUrl,
        redirectCount,
        redirectChain,
        ips: allIps,
        reason: `Circular redirect loop detected at '${currentUrl}'`,
      };
    }
    visitedUrls.add(currentUrl);

    // D. Phân giải DNS & kiểm tra Private IP ở bước hiện tại
    const dnsResult = await resolveAndValidateDns(parsed.hostname, options);
    allIps = Array.from(new Set([...allIps, ...dnsResult.ips]));

    if (!dnsResult.isValid) {
      return {
        isValid: false,
        initialUrl: urlString,
        finalUrl: currentUrl,
        redirectCount,
        redirectChain,
        ips: allIps,
        reason: dnsResult.reason,
      };
    }

    // E. Thực hiện request HEAD / GET không follow redirect tự động
    let status: number;
    let locationHeader: string | undefined;

    try {
      if (options.httpFetcher) {
        const res = await options.httpFetcher(currentUrl);
        status = res.status;
        const loc = res.headers["location"] || res.headers["Location"];
        locationHeader = Array.isArray(loc) ? loc[0] : loc;
      } else {
        const res = await sendPinnedHeadRequest(parsed, dnsResult.ips, timeoutMs);
        status = res.status;
        locationHeader = res.locationHeader;
      }
    } catch (err: any) {
      return {
        isValid: false,
        initialUrl: urlString,
        finalUrl: currentUrl,
        redirectCount,
        redirectChain,
        ips: allIps,
        reason: `Network fetch failed at '${currentUrl}': ${err?.message || "Request error"}`,
      };
    }

    // F. Kiểm tra xem có Redirect không
    const isRedirect = [301, 302, 303, 307, 308].includes(status);

    if (!isRedirect || !locationHeader) {
      // Đã tới URL cuối cùng hợp lệ
      return {
        isValid: true,
        initialUrl: urlString,
        finalUrl: currentUrl,
        redirectCount,
        redirectChain,
        ips: allIps,
      };
    }

    // G. Chuyển sang URL chuyển hướng mới
    redirectCount++;
    if (redirectCount > maxRedirects) {
      return {
        isValid: false,
        initialUrl: urlString,
        finalUrl: currentUrl,
        redirectCount,
        redirectChain,
        ips: allIps,
        reason: `Maximum redirect limit (${maxRedirects}) exceeded`,
      };
    }

    try {
      // Hỗ trợ cả absolute URL và relative URL (e.g. "/path/to/target")
      const resolvedLocation = new URL(locationHeader, currentUrl).toString();
      redirectChain.push(resolvedLocation);
      currentUrl = resolvedLocation;
    } catch {
      return {
        isValid: false,
        initialUrl: urlString,
        finalUrl: currentUrl,
        redirectCount,
        redirectChain,
        ips: allIps,
        reason: `Invalid redirect Location header '${locationHeader}'`,
      };
    }
  }

  return {
    isValid: false,
    initialUrl: urlString,
    finalUrl: currentUrl,
    redirectCount,
    redirectChain,
    ips: allIps,
    reason: `Maximum redirect limit (${maxRedirects}) exceeded`,
  };
}
