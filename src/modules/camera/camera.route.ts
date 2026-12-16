import { Router } from "express";
import { cameraController } from "./camera.controller";
import { authMiddleware } from "../../middlewares/auth.middleware";
import { maintenanceGuard } from "../../middlewares/maintenance.middleware";
import { requireInternalServiceToken } from "../../middlewares/internal-auth.middleware";
import {
  requireAnyPermission,
  requirePermission,
} from "../../middlewares/permission.middleware";
import { validate } from "../../middlewares/validate.middleware";
import { pingRateLimitMiddleware } from "../../middlewares/rate-limit.middleware";
import { PERMISSIONS } from "../../common/constants/permission.constant";
import {
  cameraIdParamSchema,
  streamIdParamSchema,
  createCameraSchema,
  updateCameraSchema,
  cameraQuerySchema,
  createCameraStreamSchema,
  createCameraStreamDirectSchema,
  updateCameraStreamSchema,
  updateCameraConfigSchema,
  cameraHealthLogQuerySchema,
  cameraAuditLogQuerySchema,
  cameraStatusCountsQuerySchema,
  cameraCountsBySiteQuerySchema,
  internalActiveStreamsQuerySchema,
  internalCameraLookupQuerySchema,
  internalCameraIdsQuerySchema,
  internalCameraStatusCountsQuerySchema,
  internalSiteDeletedEventSchema,
  internalZoneDeletedEventSchema,
} from "./camera.validation";

// ── Internal M2M Camera Routes (/api/v1/cameras/internal) ─────────────────
export const cameraInternalRouter = Router();

cameraInternalRouter.get(
  "/active-streams",
  requireInternalServiceToken,
  validate(internalActiveStreamsQuerySchema, "query"),
  cameraController.getInternalActiveStreams,
);

cameraInternalRouter.get(
  "/lookup",
  requireInternalServiceToken,
  validate(internalCameraLookupQuerySchema, "query"),
  cameraController.lookupInternalCamera,
);

cameraInternalRouter.get(
  "/camera-ids",
  requireInternalServiceToken,
  validate(internalCameraIdsQuerySchema, "query"),
  cameraController.getInternalCameraIds,
);

cameraInternalRouter.get(
  "/status-counts",
  requireInternalServiceToken,
  validate(internalCameraStatusCountsQuerySchema, "query"),
  cameraController.getInternalStatusCounts,
);

cameraInternalRouter.post(
  "/events/site-deleted",
  requireInternalServiceToken,
  validate(internalSiteDeletedEventSchema),
  cameraController.handleInternalSiteDeleted,
);

cameraInternalRouter.post(
  "/events/zone-deleted",
  requireInternalServiceToken,
  validate(internalZoneDeletedEventSchema),
  cameraController.handleInternalZoneDeleted,
);

// ── Camera Routes (/api/v1/cameras) ──────────────────────────────────────────
export const cameraRouter = Router();

cameraRouter.get(
  "/",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_READ),
  validate(cameraQuerySchema, "query"),
  cameraController.findAllCameras,
);

cameraRouter.get(
  "/status-counts",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_READ),
  validate(cameraStatusCountsQuerySchema, "query"),
  cameraController.getStatusCounts,
);

cameraRouter.get(
  "/counts-by-site",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_READ),
  validate(cameraCountsBySiteQuerySchema, "query"),
  cameraController.getCountsBySite,
);

// Internal M2M endpoints (MUST stay before /:id param route)
cameraRouter.get(
  "/internal/active-streams",
  requireInternalServiceToken,
  validate(internalActiveStreamsQuerySchema, "query"),
  cameraController.getInternalActiveStreams,
);

cameraRouter.get(
  "/internal/lookup",
  requireInternalServiceToken,
  validate(internalCameraLookupQuerySchema, "query"),
  cameraController.lookupInternalCamera,
);

cameraRouter.get(
  "/internal/camera-ids",
  requireInternalServiceToken,
  validate(internalCameraIdsQuerySchema, "query"),
  cameraController.getInternalCameraIds,
);

cameraRouter.get(
  "/internal/status-counts",
  requireInternalServiceToken,
  validate(internalCameraStatusCountsQuerySchema, "query"),
  cameraController.getInternalStatusCounts,
);

cameraRouter.post(
  "/internal/events/site-deleted",
  requireInternalServiceToken,
  validate(internalSiteDeletedEventSchema),
  cameraController.handleInternalSiteDeleted,
);

cameraRouter.post(
  "/internal/events/zone-deleted",
  requireInternalServiceToken,
  validate(internalZoneDeletedEventSchema),
  cameraController.handleInternalZoneDeleted,
);

cameraRouter.post(
  "/",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_MANAGE),
  validate(createCameraSchema),
  cameraController.createCamera,
);

cameraRouter.get(
  "/:id",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_READ),
  validate(cameraIdParamSchema, "params"),
  cameraController.findCameraById,
);

cameraRouter.put(
  "/:id",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_MANAGE),
  validate(cameraIdParamSchema, "params"),
  validate(updateCameraSchema),
  cameraController.updateCamera,
);

cameraRouter.delete(
  "/:id",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_MANAGE),
  validate(cameraIdParamSchema, "params"),
  cameraController.deleteCamera,
);

// Camera Config
cameraRouter.get(
  "/:id/config",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_READ),
  validate(cameraIdParamSchema, "params"),
  cameraController.getCameraConfig,
);

cameraRouter.put(
  "/:id/config",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_MANAGE),
  validate(cameraIdParamSchema, "params"),
  validate(updateCameraConfigSchema),
  cameraController.updateCameraConfig,
);

cameraRouter.delete(
  "/:id/config",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_MANAGE),
  validate(cameraIdParamSchema, "params"),
  cameraController.clearCameraConfig,
);

// SEC-32: Tuyến API đặt lại cấu hình camera về mặc định
cameraRouter.post(
  "/:id/config/reset",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_MANAGE),
  validate(cameraIdParamSchema, "params"),
  cameraController.resetCameraConfig,
);

// Camera Streams (Nested)
cameraRouter.get(
  "/:id/streams",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_READ),
  validate(cameraIdParamSchema, "params"),
  cameraController.getCameraStreams,
);

cameraRouter.post(
  "/:id/streams",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_MANAGE),
  validate(cameraIdParamSchema, "params"),
  validate(createCameraStreamSchema.omit({ cameraId: true })),
  cameraController.createCameraStream,
);

// Camera Health, Audit Logs & Ping
cameraRouter.get(
  "/:id/health-logs",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_READ),
  validate(cameraIdParamSchema, "params"),
  validate(cameraHealthLogQuerySchema, "query"),
  cameraController.getCameraHealthLogs,
);

cameraRouter.get(
  "/:id/audit-logs",
  authMiddleware,
  maintenanceGuard(),
  requireAnyPermission(PERMISSIONS.AUDIT_LOG_READ, PERMISSIONS.PPE_CAMERA_READ),
  validate(cameraIdParamSchema, "params"),
  validate(cameraAuditLogQuerySchema, "query"),
  cameraController.getCameraAuditLogs,
);

cameraRouter.post(
  "/:id/ping",
  pingRateLimitMiddleware,
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_MANAGE),
  validate(cameraIdParamSchema, "params"),
  cameraController.pingCamera,
);

// ── Camera Stream Direct Routes (/api/v1/camera-streams) ─────────────────────
export const cameraStreamRouter = Router();

cameraStreamRouter.post(
  "/",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_MANAGE),
  validate(createCameraStreamDirectSchema),
  cameraController.createCameraStreamDirect,
);

cameraStreamRouter.get(
  "/:id",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_READ),
  validate(streamIdParamSchema, "params"),
  cameraController.findCameraStreamById,
);

cameraStreamRouter.put(
  "/:id",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_MANAGE),
  validate(streamIdParamSchema, "params"),
  validate(updateCameraStreamSchema),
  cameraController.updateCameraStream,
);

cameraStreamRouter.delete(
  "/:id",
  authMiddleware,
  maintenanceGuard(),
  requirePermission(PERMISSIONS.PPE_CAMERA_MANAGE),
  validate(streamIdParamSchema, "params"),
  cameraController.deleteCameraStream,
);
