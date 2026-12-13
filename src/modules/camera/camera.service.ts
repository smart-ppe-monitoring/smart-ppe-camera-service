import * as net from "net";
import { CameraRepository, cameraRepository } from "./camera.repository";
import { AppError } from "../../common/errors/app-error";
import { ERROR_CODE } from "../../common/errors/error-code";
import {
  CreateCameraDto,
  UpdateCameraDto,
  CameraQueryDto,
  CreateCameraStreamDto,
  UpdateCameraStreamDto,
  UpdateCameraConfigDto,
  CameraHealthLogQueryDto,
  CameraAuditLogQueryDto,
  PingCameraResultDto,
  CameraSiteCountDto,
  InternalActiveStreamsQueryDto,
  InternalCameraLookupQueryDto,
  InternalActiveCameraStreamDto,
  InternalCameraIdsQueryDto,
  InternalSiteCameraItemDto,
  InternalCameraStatusCountsQueryDto,
  RoiPointDto,
  RoiPolygonItemDto,
} from "./camera.dto";
import {
  CAMERA_STATUS,
  CameraStatus,
  DEFAULT_CAMERA_CONFIG,
  STREAM_STATUS,
  CAMERA_ROI_LIMITS,
  MASKED_STREAM_PASSWORD,
  CAMERA_INTERNAL_ACTORS,
} from "../../common/constants/camera.constant";
import { ROLES } from "../../common/constants/role.constant";
import { GATEWAY_HEADERS } from "../../common/constants/gateway.constant";
import {
  AUDIT_ACTION,
  AUDIT_TARGET_TYPE,
} from "../../common/constants/audit-log.constant";
import {
  parseCameraMediaFileId,
  resolveAndPinStreamHost,
} from "../../common/helpers/url.helper";
import { formatPaginationMeta } from "../../common/helpers/pagination.helper";
import { envConfig } from "../../config/env.config";

export interface UserContext {
  id?: string;
  role?: string;
  siteId?: string;
  siteIds?: string[];
}

/**
 * Che giấu thông tin mật khẩu nhúng trong RTSP/HTTP stream URL (vd: rtsp://user:pass@host -> rtsp://user:***@host)
 */
export function maskStreamCredentials(url: string | null | undefined): string {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    if (parsed.password) {
      parsed.password = MASKED_STREAM_PASSWORD;
      return parsed.toString();
    }
  } catch {}
  return url.replace(
    /:\/\/([^:\s\/]+):(.*)@([^:\/\s]+)/g,
    `://$1:${MASKED_STREAM_PASSWORD}@$3`,
  );
}

/**
 * Kiểm tra xem streamUrl có chứa mật khẩu che giấu dạng `:***` hay không.
 */
export function hasMaskedStreamCredentials(
  url: string | null | undefined,
): boolean {
  if (!url) return false;
  if (url.includes(`:${MASKED_STREAM_PASSWORD}@`)) {
    return true;
  }
  try {
    const parsed = new URL(url);
    if (
      parsed.password === MASKED_STREAM_PASSWORD ||
      decodeURIComponent(parsed.password) === MASKED_STREAM_PASSWORD
    ) {
      return true;
    }
  } catch {}
  return false;
}

/**
 * Xử lý trường streamUrl khi cập nhật camera/stream:
 * - Nếu chứa masked credentials khớp với URL hiện tại (sau khi mask) -> bỏ qua không ghi đè DB.
 * - Nếu chứa `***` nhưng không khớp (user sửa host/user hoặc nhập `***` mới) -> trả 400 VALIDATION_ERROR.
 */
export function resolveStreamUrlUpdate(
  incomingStreamUrl: string | undefined,
  existingMaskedStreamUrl: string | null | undefined,
): { shouldUpdate: boolean; streamUrl?: string } {
  if (incomingStreamUrl === undefined) {
    return { shouldUpdate: false };
  }

  const trimmed = incomingStreamUrl.trim();
  if (hasMaskedStreamCredentials(trimmed)) {
    const normalizedIncoming = maskStreamCredentials(trimmed);
    const normalizedExisting = existingMaskedStreamUrl
      ? maskStreamCredentials(existingMaskedStreamUrl.trim())
      : "";

    if (normalizedExisting && normalizedIncoming === normalizedExisting) {
      return { shouldUpdate: false };
    }

    throw new AppError(
      "Đường dẫn stream chứa mật khẩu che giấu ('***') không khớp với cấu hình hiện tại. Vui lòng nhập mật khẩu thực tế khi thay đổi streamUrl.",
      400,
      ERROR_CODE.VALIDATION_ERROR,
    );
  }

  return { shouldUpdate: true, streamUrl: trimmed };
}

function normalizeCameraConfigUpdate(
  data: UpdateCameraConfigDto,
): UpdateCameraConfigDto {
  const normalized: UpdateCameraConfigDto = { ...data };

  if (data.roiPolygons !== undefined) {
    const polygons =
      Array.isArray(data.roiPolygons) && data.roiPolygons.length > 0
        ? data.roiPolygons
        : null;
    normalized.roiPolygons = polygons;
    normalized.roiPolygon = polygons ? polygons[0].points : null;
  } else if (data.roiPolygon !== undefined) {
    const single =
      Array.isArray(data.roiPolygon) &&
      data.roiPolygon.length >= CAMERA_ROI_LIMITS.MIN_POINTS
        ? data.roiPolygon
        : null;
    normalized.roiPolygon = single;
    normalized.roiPolygons = single ? [{ points: single }] : null;
  }

  return normalized;
}

function extractNormalizedRoi(cfg: any): {
  roiPolygon: RoiPointDto[] | null;
  roiPolygons: RoiPolygonItemDto[] | null;
} {
  const rawMulti =
    Array.isArray(cfg?.roiPolygons) && cfg.roiPolygons.length > 0
      ? (cfg.roiPolygons as RoiPolygonItemDto[])
      : null;
  const rawSingle =
    Array.isArray(cfg?.roiPolygon) &&
    cfg.roiPolygon.length >= CAMERA_ROI_LIMITS.MIN_POINTS
      ? (cfg.roiPolygon as RoiPointDto[])
      : null;

  const roiPolygons = rawMulti ?? (rawSingle ? [{ points: rawSingle }] : null);
  const roiPolygon =
    rawSingle ??
    (rawMulti && Array.isArray(rawMulti[0]?.points)
      ? rawMulti[0].points
      : null);

  return { roiPolygon, roiPolygons };
}

function sanitizeCameraEntity<T extends { streamUrl?: string | null; streams?: Array<{ streamUrl?: string | null }> }>(camera: T): T {
  if (!camera) return camera;
  return {
    ...camera,
    streamUrl: maskStreamCredentials(camera.streamUrl),
    streams: camera.streams?.map((s) => ({
      ...s,
      streamUrl: maskStreamCredentials(s.streamUrl),
    })),
  };
}

function sanitizeStreamEntity<T extends { streamUrl?: string | null }>(stream: T): T {
  if (!stream) return stream;
  return {
    ...stream,
    streamUrl: maskStreamCredentials(stream.streamUrl),
  };
}

export interface CameraAuditLogger {
  recordLog(data: {
    actorId?: string;
    action: string;
    targetType: string;
    targetId: string;
    details?: any;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<any>;
}

/**
 * SEC-13: Default Camera Audit Logger thực hiện ghi nhật ký kiểm toán có cấu trúc (JSON Structured Logging)
 * ngăn chặn tình trạng thất thoát audit logs khi camera service vận hành độc lập.
 */
export class DefaultCameraAuditLogger implements CameraAuditLogger {
  async recordLog(data: {
    actorId?: string;
    action: string;
    targetType: string;
    targetId: string;
    details?: any;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<any> {
    const logEntry = {
      timestamp: new Date().toISOString(),
      service: "camera-service",
      actorId: data.actorId || "SYSTEM",
      action: data.action,
      targetType: data.targetType,
      targetId: data.targetId,
      details: data.details || {},
      ipAddress: data.ipAddress || null,
      userAgent: data.userAgent || null,
    };

    console.log(`[AUDIT] ${JSON.stringify(logEntry)}`);
    return logEntry;
  }
}

export const defaultCameraAuditLogger = new DefaultCameraAuditLogger();

export class PrismaCameraAuditLogger implements CameraAuditLogger {
  constructor(private readonly repository: CameraRepository = cameraRepository) {}

  async recordLog(data: {
    actorId?: string;
    action: string;
    targetType: string;
    targetId: string;
    details?: any;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<any> {
    const logEntry = await defaultCameraAuditLogger.recordLog(data);
    const isUuidTarget =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        data.targetId || "",
      );
    if (
      data.targetType === AUDIT_TARGET_TYPE.PPE_CAMERA &&
      isUuidTarget &&
      typeof (this.repository as any).createAuditLog === "function"
    ) {
      try {
        await (this.repository as any).createAuditLog({
          cameraId: data.targetId,
          actorId: data.actorId,
          action: data.action,
          details: data.details,
          ipAddress: data.ipAddress,
          userAgent: data.userAgent,
        });
      } catch (err: any) {
        console.warn(
          "[CameraService] Unable to persist camera audit log:",
          err?.message || err,
        );
      }
    }
    return logEntry;
  }
}

export interface StreamPingResult {
  reachable: boolean;
  latencyMs: number | null;
  errorMessage?: string | null;
}

export type StreamPinger = (
  streamUrl: string,
  timeoutMs?: number,
) => Promise<StreamPingResult>;

function sanitizePingSocketError(err: any): string {
  const code = typeof err?.code === "string" ? err.code : "";
  switch (code) {
    case "ECONNREFUSED":
      return "Camera stream từ chối kết nối";
    case "ETIMEDOUT":
      return "Kết nối tới camera stream quá thời gian chờ";
    case "EHOSTUNREACH":
    case "ENETUNREACH":
      return "Không thể định tuyến tới máy chủ camera stream";
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return "Không thể phân giải tên miền camera stream";
    default:
      return "Không thể kết nối tới stream camera";
  }
}

/**
 * SEC-25 & CAM-P1-01: Kiểm tra kết nối TCP socket thực tế tới camera stream endpoint (host:port)
 * kèm SSRF DNS pinning chống DNS rebinding và che lỗi hệ điều hành thô.
 */
export async function probeStreamConnection(
  streamUrl: string,
  timeoutMs = 2000,
  dnsLookup?: (
    host: string,
    options: { all: boolean },
  ) => Promise<Array<{ address: string; family?: number }>>,
): Promise<StreamPingResult> {
  const startTime = Date.now();
  try {
    const parsed = new URL(streamUrl);
    let port = parsed.port ? parseInt(parsed.port, 10) : undefined;
    if (!port || Number.isNaN(port)) {
      if (parsed.protocol === "http:" || parsed.protocol === "ws:") {
        port = 80;
      } else if (parsed.protocol === "https:" || parsed.protocol === "wss:") {
        port = 443;
      } else {
        port = 554;
      }
    }

    const pinnedIp = await resolveAndPinStreamHost(
      parsed.hostname,
      dnsLookup,
      envConfig.camera.pingAllowedCidrs,
    );

    return await new Promise<StreamPingResult>((resolve) => {
      const socket = new net.Socket();
      let settled = false;

      const finish = (result: StreamPingResult) => {
        if (!settled) {
          settled = true;
          socket.removeAllListeners();
          socket.destroy();
          resolve(result);
        }
      };

      socket.setTimeout(timeoutMs);

      socket.once("connect", () => {
        const latencyMs = Math.max(1, Date.now() - startTime);
        finish({ reachable: true, latencyMs, errorMessage: null });
      });

      socket.once("timeout", () => {
        finish({
          reachable: false,
          latencyMs: null,
          errorMessage: `Kết nối tới camera stream quá thời gian chờ (${timeoutMs}ms)`,
        });
      });

      socket.once("error", (err) => {
        finish({
          reachable: false,
          latencyMs: null,
          errorMessage: sanitizePingSocketError(err),
        });
      });

      socket.connect({ port, host: pinnedIp });
    });
  } catch (err: any) {
    const code = err?.message || "";
    const isBlockedSsrf =
      code === "BLOCKED_STREAM_HOST" ||
      code === "BLOCKED_STREAM_IP" ||
      code === "BLOCKED_STREAM_RESOLVED_IP";
    return {
      reachable: false,
      latencyMs: null,
      errorMessage: isBlockedSsrf
        ? "Địa chỉ stream bị chặn bởi chính sách bảo mật (SSRF)"
        : "Lỗi kiểm tra kết nối stream camera",
    };
  }
}

export class CameraService {
  private readonly repository: CameraRepository;
  private readonly audit?: CameraAuditLogger;
  private readonly pinger: StreamPinger;

  constructor(
    repository?: CameraRepository,
    audit?: CameraAuditLogger,
    pinger?: StreamPinger,
  ) {
    this.repository = repository || cameraRepository;
    this.audit = audit !== undefined ? audit : defaultCameraAuditLogger;
    this.pinger = pinger || probeStreamConnection;
  }

  private async recordAudit(data: Parameters<CameraAuditLogger["recordLog"]>[0]) {
    await this.audit?.recordLog(data);
    if (this.audit !== defaultCameraAuditLogger) {
      return;
    }
    const isUuidTarget =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        data.targetId || "",
      );
    if (
      data.targetType === AUDIT_TARGET_TYPE.PPE_CAMERA &&
      isUuidTarget &&
      typeof (this.repository as any).createAuditLog === "function"
    ) {
      try {
        await (this.repository as any).createAuditLog({
          cameraId: data.targetId,
          actorId: data.actorId,
          action: data.action,
          details: data.details,
          ipAddress: data.ipAddress,
          userAgent: data.userAgent,
        });
      } catch (err: any) {
        console.warn(
          "[CameraService] Unable to persist camera audit log:",
          err?.message || err,
        );
      }
    }
  }

  // ── Site Scoping & Tenant Isolation (SEC-08) ──────────────────────────────
  private getAllowedSiteIds(user?: UserContext): string[] | null {
    if (!user) return null; // Unrestricted if no user context supplied (e.g. internal calls)
    if (user.role === ROLES.ADMIN) return null; // Admin unrestricted
    return [
      ...(user.siteId ? [user.siteId] : []),
      ...(Array.isArray(user.siteIds) ? user.siteIds : []),
    ];
  }

  private assertSiteAccess(siteId?: string | null, user?: UserContext) {
    const allowed = this.getAllowedSiteIds(user);
    if (allowed === null) return;
    // Fail-closed: non-admin không được đi qua khi thiếu siteId đích hoặc siteId ngoài phạm vi
    if (!siteId || !allowed.includes(siteId)) {
      throw new AppError(
        "Bạn không có quyền truy cập hoặc quản lý camera thuộc công trường này",
        403,
        ERROR_CODE.FORBIDDEN,
      );
    }
  }

  // ── Camera Operations ──────────────────────────────────────────────────────
  async createCamera(
    data: CreateCameraDto,
    actorId?: string,
    userContext?: UserContext,
  ) {
    this.assertSiteAccess(data.siteId, userContext);

    if (hasMaskedStreamCredentials(data.streamUrl)) {
      throw new AppError(
        "Đường dẫn stream không được chứa mật khẩu che giấu ('***'). Vui lòng nhập mật khẩu thực tế.",
        400,
        ERROR_CODE.VALIDATION_ERROR,
      );
    }

    const existing = await this.repository.findCameraByCode(data.code);
    if (existing) {
      throw new AppError(
        `Camera với mã '${data.code.toUpperCase()}' đã tồn tại trong hệ thống`,
        409,
        ERROR_CODE.DUPLICATE_ENTRY,
      );
    }

    const created = await this.repository.createCamera(data);

    // Ghi AuditLog đăng ký camera
    await this.recordAudit({
      actorId,
      action: AUDIT_ACTION.REGISTER_PPE_CAMERA,
      targetType: AUDIT_TARGET_TYPE.PPE_CAMERA,
      targetId: created.id,
      details: {
        code: created.code,
        name: created.name,
        siteId: created.siteId,
      },
    });

    return sanitizeCameraEntity(created);
  }

  async findCameraById(id: string, userContext?: UserContext) {
    const camera = await this.repository.findCameraById(id);
    if (!camera) {
      throw new AppError(
        "Không tìm thấy camera",
        404,
        ERROR_CODE.NOT_FOUND,
      );
    }
    this.assertSiteAccess(camera.siteId, userContext);
    return sanitizeCameraEntity(camera);
  }

  async findAllCameras(query: CameraQueryDto, userContext?: UserContext) {
    const scopedQuery = { ...query };
    const allowedSiteIds = this.getAllowedSiteIds(userContext);

    if (allowedSiteIds !== null) {
      if (scopedQuery.siteId) {
        if (!allowedSiteIds.includes(scopedQuery.siteId)) {
          throw new AppError(
            "Bạn không có quyền truy cập camera thuộc công trường này",
            403,
            ERROR_CODE.FORBIDDEN,
          );
        }
      } else if (allowedSiteIds.length === 1) {
        scopedQuery.siteId = allowedSiteIds[0];
      } else if (allowedSiteIds.length > 1) {
        (scopedQuery as any).siteIds = allowedSiteIds;
      } else {
        // Chưa được gán công trường -> trả trang rỗng (đồng bộ getStatusCounts & site-service GET /sites)
        return {
          data: [],
          meta: formatPaginationMeta(Number(query.page) || 1, Number(query.limit) || 20, 0),
        };
      }
    }

    const result = await this.repository.findAllCameras(scopedQuery);
    return {
      ...result,
      data: result.data.map((c: any) => sanitizeCameraEntity(c)),
    };
  }

  async updateCamera(
    id: string,
    data: UpdateCameraDto,
    actorId?: string,
    userContext?: UserContext,
  ) {
    const existingCamera = await this.findCameraById(id, userContext);
    const streamResolution = resolveStreamUrlUpdate(
      data.streamUrl,
      existingCamera.streamUrl,
    );

    const updatePayload: UpdateCameraDto = { ...data };
    if (!streamResolution.shouldUpdate) {
      delete updatePayload.streamUrl;
    } else if (streamResolution.streamUrl !== undefined) {
      updatePayload.streamUrl = streamResolution.streamUrl;
    }

    if (Object.keys(updatePayload).length === 0) {
      return existingCamera;
    }

    if (updatePayload.code) {
      const existing = await this.repository.findCameraByCode(
        updatePayload.code,
      );
      if (existing && existing.id !== id) {
        throw new AppError(
          `Camera với mã '${updatePayload.code.toUpperCase()}' đã tồn tại trong hệ thống`,
          409,
          ERROR_CODE.DUPLICATE_ENTRY,
        );
      }
    }

    const updated = await this.repository.updateCamera(id, updatePayload);

    // Ghi AuditLog cập nhật camera (chỉ ghi những trường thực sự được cập nhật và che mật khẩu stream URL nếu có)
    const sanitizedDetails = { ...updatePayload } as Record<string, unknown>;
    if (typeof sanitizedDetails.streamUrl === "string") {
      sanitizedDetails.streamUrl = maskStreamCredentials(
        sanitizedDetails.streamUrl,
      );
    }

    await this.recordAudit({
      actorId,
      action: AUDIT_ACTION.UPDATE_PPE_CAMERA,
      targetType: AUDIT_TARGET_TYPE.PPE_CAMERA,
      targetId: id,
      details: sanitizedDetails,
    });

    return sanitizeCameraEntity(updated);
  }

  async deleteCamera(id: string, actorId?: string, userContext?: UserContext) {
    const camera = await this.findCameraById(id, userContext);
    const deleted = await this.repository.deleteCamera(id);

    // Ghi AuditLog xóa camera
    await this.recordAudit({
      actorId,
      action: AUDIT_ACTION.DELETE_PPE_CAMERA,
      targetType: AUDIT_TARGET_TYPE.PPE_CAMERA,
      targetId: id,
      details: {
        code: camera.code,
        name: camera.name,
      },
    });

    return sanitizeCameraEntity(deleted);
  }

  /**
   * SEC-24: Xử lý sự kiện SITE_DELETED từ smart-ppe-site-service qua Kafka / EventBus.
   * Tự động cascade soft-delete toàn bộ camera gắn với công trường này để tránh orphaned records.
   */
  async handleSiteDeleted(
    payload: { siteId: string; reason?: string },
    actorId: string = CAMERA_INTERNAL_ACTORS.SYSTEM,
  ): Promise<{ affectedCount: number; affectedCameraIds?: string[] }> {
    if (!payload?.siteId) {
      throw new AppError(
        "Thiếu tham số siteId khi xử lý sự kiện xóa công trường",
        400,
        ERROR_CODE.VALIDATION_ERROR,
      );
    }

    const affectedCameraIds =
      typeof (this.repository as any).findActiveCameraIdsBySiteId === "function"
        ? await (this.repository as any).findActiveCameraIdsBySiteId(payload.siteId)
        : undefined;

    const affectedCount = await this.repository.softDeleteCamerasBySiteId(
      payload.siteId,
    );

    await this.recordAudit({
      actorId,
      action: AUDIT_ACTION.DELETE_PPE_CAMERA,
      targetType: AUDIT_TARGET_TYPE.PPE_SITE,
      targetId: payload.siteId,
      details: {
        event: "SITE_DELETED_CASCADE_CLEANUP",
        affectedCamerasCount: affectedCount,
        reason: payload.reason,
      },
    });

    return {
      affectedCount,
      ...(Array.isArray(affectedCameraIds) ? { affectedCameraIds } : {}),
    };
  }

  /**
   * SEC-24: Xử lý sự kiện ZONE_DELETED từ smart-ppe-site-service qua Kafka / EventBus.
   * Gỡ bỏ zoneId (unassign) khỏi toàn bộ camera trong khu vực bị xóa.
   */
  async handleZoneDeleted(
    payload: { zoneId: string },
    actorId: string = CAMERA_INTERNAL_ACTORS.SYSTEM,
  ): Promise<{ affectedCount: number }> {
    if (!payload?.zoneId) {
      throw new AppError(
        "Thiếu tham số zoneId khi xử lý sự kiện xóa khu vực",
        400,
        ERROR_CODE.VALIDATION_ERROR,
      );
    }

    const affectedCount = await this.repository.unassignCamerasByZoneId(
      payload.zoneId,
    );

    await this.recordAudit({
      actorId,
      action: AUDIT_ACTION.UPDATE_PPE_CAMERA,
      targetType: AUDIT_TARGET_TYPE.PPE_CAMERA,
      targetId: payload.zoneId,
      details: {
        event: "ZONE_DELETED_UNASSIGN_CAMERAS",
        unassignedCamerasCount: affectedCount,
      },
    });

    return { affectedCount };
  }

  // ── Camera Config Operations ───────────────────────────────────────────────
  async getCameraConfig(cameraId: string, userContext?: UserContext) {
    await this.findCameraById(cameraId, userContext);

    const config = await this.repository.findCameraConfig(cameraId);
    if (!config) {
      const defaultConfig = {
        id: null,
        cameraId,
        enabled: DEFAULT_CAMERA_CONFIG.enabled,
        captureFps: DEFAULT_CAMERA_CONFIG.captureFps,
        resolution: DEFAULT_CAMERA_CONFIG.resolution,
        processingEnabled: DEFAULT_CAMERA_CONFIG.processingEnabled,
        roiPolygon: null,
        roiPolygons: null,
        motionSensitivity: DEFAULT_CAMERA_CONFIG.motionSensitivity,
        isDefault: true,
      };
      return {
        ...defaultConfig,
        ...extractNormalizedRoi(defaultConfig),
      };
    }

    return {
      ...config,
      ...extractNormalizedRoi(config),
    };
  }

  async updateCameraConfig(
    cameraId: string,
    data: UpdateCameraConfigDto,
    actorId?: string,
    userContext?: UserContext,
  ) {
    await this.findCameraById(cameraId, userContext);
    const normalizedData = normalizeCameraConfigUpdate(data);
    const updated = await this.repository.upsertCameraConfig(
      cameraId,
      normalizedData,
    );

    // SEC-21: Ghi AuditLog bắt buộc khi thay đổi cấu hình AI an toàn lao động
    await this.recordAudit({
      actorId,
      action: AUDIT_ACTION.UPDATE_PPE_CAMERA_SAFETY_CONFIG,
      targetType: AUDIT_TARGET_TYPE.PPE_CAMERA,
      targetId: cameraId,
      details: normalizedData,
    });

    return {
      ...updated,
      ...extractNormalizedRoi(updated),
    };
  }

  /**
   * SEC-32: Thực hiện xóa thực sự bản ghi cấu hình camera thay vì silent upsert các giá trị mặc định.
   */
  async clearCameraConfig(
    cameraId: string,
    actorId?: string,
    userContext?: UserContext,
  ) {
    const camera = await this.findCameraById(cameraId, userContext);
    const existingConfig =
      typeof (this.repository as any).findCameraConfig === "function"
        ? await (this.repository as any).findCameraConfig(cameraId)
        : null;

    if (typeof (this.repository as any).deleteCameraConfig === "function") {
      await (this.repository as any).deleteCameraConfig(cameraId);
    }

    await this.recordAudit({
      actorId,
      action: AUDIT_ACTION.DELETE_PPE_CAMERA_SAFETY_CONFIG,
      targetType: AUDIT_TARGET_TYPE.PPE_CAMERA,
      targetId: cameraId,
      details: {
        cameraCode: camera.code,
        previousConfig: existingConfig
          ? {
              enabled: existingConfig.enabled,
              captureFps: existingConfig.captureFps,
              resolution: existingConfig.resolution,
              processingEnabled: existingConfig.processingEnabled,
              roiPolygon: existingConfig.roiPolygon,
              roiPolygons: existingConfig.roiPolygons ?? null,
              motionSensitivity: existingConfig.motionSensitivity,
            }
          : null,
      },
    });

    return {
      success: true,
      cameraId,
      deleted: true,
    };
  }

  /**
   * SEC-32: Đặt lại cấu hình camera về giá trị mặc định theo đúng REST semantics với đầy đủ audit log.
   */
  async resetCameraConfig(
    cameraId: string,
    actorId?: string,
    userContext?: UserContext,
  ) {
    await this.findCameraById(cameraId, userContext);
    const updated = await this.repository.upsertCameraConfig(cameraId, {
      enabled: DEFAULT_CAMERA_CONFIG.enabled,
      captureFps: DEFAULT_CAMERA_CONFIG.captureFps,
      resolution: DEFAULT_CAMERA_CONFIG.resolution,
      processingEnabled: DEFAULT_CAMERA_CONFIG.processingEnabled,
      roiPolygon: null,
      roiPolygons: null,
      motionSensitivity: DEFAULT_CAMERA_CONFIG.motionSensitivity,
    });

    await this.recordAudit({
      actorId,
      action: AUDIT_ACTION.UPDATE_PPE_CAMERA_SAFETY_CONFIG,
      targetType: AUDIT_TARGET_TYPE.PPE_CAMERA,
      targetId: cameraId,
      details: { resetToDefault: true },
    });

    return {
      ...updated,
      ...extractNormalizedRoi(updated),
    };
  }

  // ── Camera Stream Operations ───────────────────────────────────────────────
  async createCameraStream(
    cameraId: string,
    data: Omit<CreateCameraStreamDto, "cameraId">,
    actorIdOrContext?: string | UserContext,
    userContext?: UserContext,
  ) {
    let actorId: string | undefined;
    let actualUserContext = userContext;

    if (typeof actorIdOrContext === "object") {
      actualUserContext = actorIdOrContext;
      actorId = actualUserContext?.id;
    } else {
      actorId = actorIdOrContext;
    }

    await this.findCameraById(cameraId, actualUserContext);

    if (hasMaskedStreamCredentials(data.streamUrl)) {
      throw new AppError(
        "Đường dẫn stream không được chứa mật khẩu che giấu ('***'). Vui lòng nhập mật khẩu thực tế.",
        400,
        ERROR_CODE.VALIDATION_ERROR,
      );
    }

    const createdStream = await this.repository.createCameraStream({
      ...data,
      cameraId,
    });

    // SEC-26: Bổ sung audit log bắt buộc khi tạo mới camera stream
    await this.recordAudit({
      actorId,
      action: AUDIT_ACTION.CREATE_PPE_CAMERA_STREAM,
      targetType: AUDIT_TARGET_TYPE.PPE_CAMERA_STREAM,
      targetId: createdStream.id,
      details: {
        cameraId,
        protocol: createdStream.protocol,
        streamUrl: maskStreamCredentials(createdStream.streamUrl),
        resolution: createdStream.resolution,
        fps: createdStream.fps,
      },
    });

    return sanitizeStreamEntity(createdStream);
  }

  async findStreamsByCameraId(cameraId: string, userContext?: UserContext) {
    await this.findCameraById(cameraId, userContext);
    const streams = await this.repository.findStreamsByCameraId(cameraId);
    return streams.map((s: any) => sanitizeStreamEntity(s));
  }

  async findCameraStreamById(id: string, userContext?: UserContext) {
    const stream = await this.repository.findCameraStreamById(id);
    if (!stream || stream.camera?.deletedAt) {
      throw new AppError(
        "Không tìm thấy luồng stream của camera",
        404,
        ERROR_CODE.NOT_FOUND,
      );
    }
    // SEC-27: Kiểm tra phân quyền theo siteId bảo vệ BOLA trên endpoint trực tiếp camera-streams (fail-closed)
    let siteId = stream.camera?.siteId;
    if (!siteId && stream.cameraId) {
      siteId = (await this.repository.findCameraById(stream.cameraId))?.siteId;
    }
    this.assertSiteAccess(siteId, userContext);
    return sanitizeStreamEntity(stream);
  }

  async updateCameraStream(
    id: string,
    data: UpdateCameraStreamDto,
    actorId?: string,
    userContext?: UserContext,
  ) {
    const existing = await this.findCameraStreamById(id, userContext);
    const streamResolution = resolveStreamUrlUpdate(
      data.streamUrl,
      existing.streamUrl,
    );

    const updatePayload: UpdateCameraStreamDto = { ...data };
    if (!streamResolution.shouldUpdate) {
      delete updatePayload.streamUrl;
    } else if (streamResolution.streamUrl !== undefined) {
      updatePayload.streamUrl = streamResolution.streamUrl;
    }

    if (Object.keys(updatePayload).length === 0) {
      return existing;
    }

    const updated = await this.repository.updateCameraStream(id, updatePayload);

    // SEC-26: Bổ sung audit log bắt buộc khi cập nhật cấu hình stream
    const maskedDetails: Record<string, any> = { ...updatePayload };
    if (maskedDetails.streamUrl) {
      maskedDetails.streamUrl = maskStreamCredentials(maskedDetails.streamUrl);
    }

    await this.recordAudit({
      actorId,
      action: AUDIT_ACTION.UPDATE_PPE_CAMERA_STREAM,
      targetType: AUDIT_TARGET_TYPE.PPE_CAMERA_STREAM,
      targetId: id,
      details: {
        cameraId: existing.cameraId || existing.camera?.id,
        ...maskedDetails,
      },
    });

    return sanitizeStreamEntity(updated);
  }

  async deleteCameraStream(
    id: string,
    actorId?: string,
    userContext?: UserContext,
  ) {
    const stream = await this.findCameraStreamById(id, userContext);

    const cameraId = stream.cameraId || stream.camera?.id;

    // SEC-22 / GRP-P2-02: Khóa nguyên tử trong transaction để chống TOCTOU khi xóa stream đồng thời
    let deleted: any;
    if (typeof (this.repository as any).deleteCameraStreamAtomic === "function") {
      deleted = await (this.repository as any).deleteCameraStreamAtomic(id, cameraId);
    } else {
      const existingStreams = await this.repository.findStreamsByCameraId(cameraId);
      if (!existingStreams || existingStreams.length <= 1) {
        throw new AppError(
          "Không thể xóa luồng stream duy nhất của camera. Camera phải có ít nhất một luồng stream hoạt động.",
          400,
          ERROR_CODE.BAD_REQUEST,
        );
      }
      deleted = await this.repository.deleteCameraStream(id);
    }

    // SEC-26: Bổ sung audit log bắt buộc khi xóa sub-stream
    await this.recordAudit({
      actorId,
      action: AUDIT_ACTION.DELETE_PPE_CAMERA_STREAM,
      targetType: AUDIT_TARGET_TYPE.PPE_CAMERA_STREAM,
      targetId: id,
      details: {
        cameraId: stream.cameraId || stream.camera?.id,
        protocol: stream.protocol,
        streamUrl: maskStreamCredentials(stream.streamUrl),
      },
    });

    return sanitizeStreamEntity(deleted);
  }

  // ── Health Probe & Ping Operations ─────────────────────────────────────────
  private async probePrivateMediaVideo(
    fileId: string,
    siteId?: string | null,
    timeoutMs = 3000,
  ): Promise<StreamPingResult> {
    const startTime = Date.now();
    const token = envConfig.internalService.token;
    if (!token) {
      return {
        reachable: false,
        latencyMs: null,
        errorMessage: "Chưa cấu hình token M2M để kiểm tra video nguồn camera",
      };
    }

    const baseUrl = envConfig.media.serviceUrl.replace(/\/+$/, "");
    const query = siteId ? `?siteId=${encodeURIComponent(siteId)}` : "";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(
        `${baseUrl}/api/v1/files/internal/camera-videos/${encodeURIComponent(fileId)}/presign${query}`,
        {
          method: "GET",
          headers: {
            [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]: token,
            ...(envConfig.gateway.internalSecret
              ? { [GATEWAY_HEADERS.INTERNAL_SECRET]: envConfig.gateway.internalSecret }
              : {}),
          },
          signal: controller.signal,
        },
      );
      if (resp.ok) {
        return {
          reachable: true,
          latencyMs: Math.max(1, Date.now() - startTime),
          errorMessage: null,
        };
      }
      return {
        reachable: false,
        latencyMs: null,
        errorMessage:
          resp.status === 404 || resp.status === 403
            ? "Không tìm thấy video nguồn camera hoặc video không thuộc công trường này"
            : `Dịch vụ Media phản hồi lỗi (${resp.status}) khi kiểm tra video nguồn`,
      };
    } catch {
      return {
        reachable: false,
        latencyMs: null,
        errorMessage: "Không thể kết nối tới dịch vụ Media để kiểm tra video nguồn",
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async pingCamera(
    id: string,
    userContext?: UserContext,
  ): Promise<PingCameraResultDto> {
    // Đọc thực thể gốc từ repository (không dùng URL đã mask `***`) và tự assert siteId
    const rawCamera = await this.repository.findCameraById(id);
    if (!rawCamera) {
      throw new AppError(
        "Không tìm thấy camera",
        404,
        ERROR_CODE.NOT_FOUND,
      );
    }
    this.assertSiteAccess(rawCamera.siteId, userContext);

    const checkedAt = new Date();
    const rawStreamUrl =
      typeof rawCamera.streamUrl === "string" ? rawCamera.streamUrl.trim() : "";

    // Kiểm tra định dạng cơ bản của streamUrl
    if (!rawStreamUrl) {
      const status: CameraStatus =
        rawCamera.status === CAMERA_STATUS.MAINTENANCE
          ? CAMERA_STATUS.MAINTENANCE
          : CAMERA_STATUS.ERROR;
      const latencyMs = null;
      const errorMessage = "Stream URL rỗng hoặc không hợp lệ";
      const success = false;

      await this.persistPingResult(id, status, latencyMs, errorMessage);

      return {
        cameraId: id,
        status,
        latencyMs,
        success,
        errorMessage,
        checkedAt,
      };
    }

    const mediaFileId = parseCameraMediaFileId(rawStreamUrl);
    // SEC-25: Nếu là URI media://<uuid> -> xác minh qua M2M Media Service; nếu là URL mạng -> TCP probe kèm SSRF pinning
    const probe = mediaFileId
      ? await this.probePrivateMediaVideo(mediaFileId, rawCamera.siteId)
      : await this.pinger(rawStreamUrl, 2000);

    let status: CameraStatus;
    if (rawCamera.status === CAMERA_STATUS.MAINTENANCE) {
      status = CAMERA_STATUS.MAINTENANCE;
    } else if (probe.reachable) {
      status = CAMERA_STATUS.ONLINE;
    } else {
      status = CAMERA_STATUS.OFFLINE;
    }

    const latencyMs = probe.reachable ? probe.latencyMs : null;
    const errorMessage = probe.reachable
      ? null
      : probe.errorMessage || "Không thể kết nối tới stream camera";
    const success = probe.reachable;

    await this.persistPingResult(id, status, latencyMs, errorMessage);

    return {
      cameraId: id,
      status,
      latencyMs,
      success,
      errorMessage,
      checkedAt,
    };
  }

  private async persistPingResult(
    id: string,
    status: CameraStatus,
    latencyMs: number | null,
    errorMessage?: string | null,
  ) {
    if (typeof (this.repository as any).recordPingResult === "function") {
      await (this.repository as any).recordPingResult(id, status, {
        cameraId: id,
        status,
        latencyMs,
        errorMessage,
      });
    } else {
      await Promise.all([
        this.repository.updateCameraStatus(id, status),
        this.repository.createHealthLog({
          cameraId: id,
          status,
          latencyMs,
          errorMessage,
        }),
      ]);
    }
  }

  async findHealthLogs(
    query: CameraHealthLogQueryDto,
    userContext?: UserContext,
  ) {
    if (query.cameraId) {
      await this.findCameraById(query.cameraId, userContext);
    } else if (this.getAllowedSiteIds(userContext) !== null) {
      throw new AppError(
        "Bạn phải chỉ định camera cụ thể khi tra cứu nhật ký kết nối",
        403,
        ERROR_CODE.FORBIDDEN,
      );
    }
    return this.repository.findHealthLogs(query);
  }

  async findAuditLogs(
    cameraId: string,
    query: CameraAuditLogQueryDto,
    userContext?: UserContext,
  ) {
    await this.findCameraById(cameraId, userContext);
    if (typeof (this.repository as any).findAuditLogs === "function") {
      return (this.repository as any).findAuditLogs(cameraId, query);
    }
    return {
      data: [],
      meta: formatPaginationMeta(query.page || 1, query.limit || 20, 0),
    };
  }

  async getStatusCounts(
    siteId?: string,
    userContext?: UserContext,
    includeBreakdown = false,
  ) {
    const allowedSiteIds = this.getAllowedSiteIds(userContext);
    const siteFilter: { siteId?: string; siteIds?: string[] } = {};

    if (allowedSiteIds !== null) {
      if (siteId) {
        if (!allowedSiteIds.includes(siteId)) {
          throw new AppError(
            "Bạn không có quyền truy cập camera thuộc công trường này",
            403,
            ERROR_CODE.FORBIDDEN,
          );
        }
        siteFilter.siteId = siteId;
      } else if (allowedSiteIds.length === 1) {
        siteFilter.siteId = allowedSiteIds[0];
      } else if (allowedSiteIds.length > 1) {
        siteFilter.siteIds = allowedSiteIds;
      } else {
        return includeBreakdown
          ? {
              total: 0,
              online: 0,
              offline: 0,
              offlineOnly: 0,
              error: 0,
              maintenance: 0,
              connecting: 0,
            }
          : { total: 0, online: 0, offline: 0 };
      }
    } else if (siteId) {
      siteFilter.siteId = siteId;
    }

    if (
      includeBreakdown &&
      typeof (this.repository as any).getStatusCountsBreakdown === "function"
    ) {
      return (this.repository as any).getStatusCountsBreakdown(siteFilter);
    }
    return this.repository.getStatusCounts(siteFilter);
  }

  async getCountsBySite(
    requestedSiteIds?: string[],
    userContext?: UserContext,
  ): Promise<CameraSiteCountDto[]> {
    const allowedSiteIds = this.getAllowedSiteIds(userContext);
    const normalizedRequested =
      Array.isArray(requestedSiteIds) && requestedSiteIds.length > 0
        ? Array.from(new Set(requestedSiteIds))
        : undefined;

    if (allowedSiteIds !== null) {
      const uniqueAllowed = Array.from(new Set(allowedSiteIds));
      if (normalizedRequested) {
        const allowedSet = new Set(uniqueAllowed);
        const hasUnauthorized = normalizedRequested.some(
          (id) => !allowedSet.has(id),
        );
        if (hasUnauthorized) {
          throw new AppError(
            "Bạn không có quyền truy cập camera thuộc công trường này",
            403,
            ERROR_CODE.FORBIDDEN,
          );
        }
        return this.repository.getCountsBySite({
          siteIds: normalizedRequested,
        });
      }

      if (uniqueAllowed.length === 0) {
        return [];
      }

      return this.repository.getCountsBySite({ siteIds: uniqueAllowed });
    }

    return this.repository.getCountsBySite(
      normalizedRequested ? { siteIds: normalizedRequested } : undefined,
    );
  }

  private toInternalStreamDto(camera: any): InternalActiveCameraStreamDto {
    const activeStream = Array.isArray(camera.streams)
      ? camera.streams.find((s: any) => s.status === STREAM_STATUS.ACTIVE) ||
        camera.streams[0]
      : null;

    const cfg = camera.config || {};
    const { roiPolygon, roiPolygons } = extractNormalizedRoi(cfg);
    return {
      id: camera.id,
      siteId: camera.siteId,
      zoneId: camera.zoneId ?? null,
      name: camera.name,
      code: camera.code,
      sourceType: camera.sourceType,
      streamUrl: camera.streamUrl || activeStream?.streamUrl || "",
      status: camera.status,
      config: {
        enabled: cfg.enabled ?? DEFAULT_CAMERA_CONFIG.enabled,
        captureFps: cfg.captureFps ?? DEFAULT_CAMERA_CONFIG.captureFps,
        resolution: cfg.resolution ?? DEFAULT_CAMERA_CONFIG.resolution,
        processingEnabled:
          cfg.processingEnabled ?? DEFAULT_CAMERA_CONFIG.processingEnabled,
        roiPolygon,
        roiPolygons,
        motionSensitivity:
          cfg.motionSensitivity ?? DEFAULT_CAMERA_CONFIG.motionSensitivity,
      },
    };
  }

  /**
   * Truy xuất danh sách stream camera đang hoạt động kèm URL gốc (KHÔNG che mật khẩu)
   * chỉ dành riêng cho AI Vision Engine qua M2M internal authentication.
   */
  async findInternalActiveStreams(
    query: InternalActiveStreamsQueryDto = {},
  ): Promise<InternalActiveCameraStreamDto[]> {
    const status = query.status || CAMERA_STATUS.ONLINE;
    const cameras = await this.repository.findInternalActiveStreams({
      siteId: query.siteId,
      status,
    });

    const mapped = cameras
      .map((cam: any) => this.toInternalStreamDto(cam))
      .filter((item: InternalActiveCameraStreamDto) => {
        if (!item.streamUrl) return false;
        if (query.includeDisabled) return true;
        return item.config.enabled && item.config.processingEnabled;
      });

    return mapped;
  }

  /**
   * Tra cứu thông tin camera nội bộ theo id hoặc code (kèm URL gốc & siteId)
   * phục vụ đồng bộ M2M giữa AI Engine / Incident Service / Camera Service.
   */
  async lookupInternalCamera(
    query: InternalCameraLookupQueryDto,
  ): Promise<InternalActiveCameraStreamDto> {
    const camera = await this.repository.findInternalCameraLookup(query);
    if (!camera) {
      throw new AppError(
        "Không tìm thấy camera theo thông tin tra cứu nội bộ",
        404,
        ERROR_CODE.CAMERA_NOT_FOUND,
      );
    }
    return this.toInternalStreamDto(camera);
  }

  /**
   * Trả về danh sách camera IDs thuộc các công trường qua M2M (mọi trạng thái, không giới hạn 100, không lộ streamUrl).
   */
  async findInternalCameraIds(
    query: InternalCameraIdsQueryDto,
  ): Promise<InternalSiteCameraItemDto[]> {
    const siteIds = Array.from(
      new Set(
        [query.siteId, ...(query.siteIds || [])].filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0,
        ),
      ),
    );
    return this.repository.findInternalCameraIdsBySites(siteIds);
  }

  /**
   * Trả về tổng hợp trạng thái camera (total, online, offline) qua M2M trong 1 truy vấn groupBy duy nhất.
   */
  async getInternalStatusCounts(
    query: InternalCameraStatusCountsQueryDto = {},
  ) {
    const siteIds = Array.from(
      new Set(
        [query.siteId, ...(query.siteIds || [])].filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0,
        ),
      ),
    );
    if (siteIds.length === 1) {
      return this.repository.getStatusCounts({ siteId: siteIds[0] });
    }
    if (siteIds.length > 1) {
      return this.repository.getStatusCounts({ siteIds });
    }
    return this.repository.getStatusCounts({});
  }
}

export const cameraService = new CameraService(
  cameraRepository,
  defaultCameraAuditLogger,
);
