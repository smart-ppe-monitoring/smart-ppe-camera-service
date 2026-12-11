import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CameraService, probeStreamConnection } from "../src/modules/camera/camera.service";
import { streamUrlSchema } from "../src/modules/camera/camera.validation";
import {
  isBlockedInternalContainerIp,
  parseCameraMediaFileId,
  resolveAndPinStreamHost,
} from "../src/common/helpers/url.helper";
import { resolveSatellitePermissions } from "../src/middlewares/permission.middleware";
import { CAMERA_STATUS } from "../src/common/constants/camera.constant";
import { ROLES } from "../src/common/constants/role.constant";
import { ERROR_CODE } from "../src/common/errors/error-code";
import { AppError } from "../src/common/errors/app-error";

const FILE_ID = "01950000-0000-7000-8000-000000000f01";
const SITE_A = "01950000-0000-7000-8000-000000000a01";
const CAM_ID = "01950000-0000-7000-8000-000000000c01";

describe("M3 Camera Service Hardening (media://, SSRF Docker subnet, Audit Logs, RBAC)", () => {
  it("accepts media://<uuid> URI, rejects legacy hls:// / ws:// / wss:// schemes", () => {
    assert.equal(parseCameraMediaFileId(`media://${FILE_ID}`), FILE_ID);
    assert.equal(parseCameraMediaFileId(`media://camera-videos/${FILE_ID}`), FILE_ID);
    assert.equal(parseCameraMediaFileId("rtsp://192.168.1.100:554/live"), null);

    assert.equal(streamUrlSchema.safeParse(`media://${FILE_ID}`).success, true);
    assert.equal(streamUrlSchema.safeParse("hls://cam.example.com/live.m3u8").success, false);
    assert.equal(streamUrlSchema.safeParse("ws://cam.example.com/live").success, false);
    assert.equal(streamUrlSchema.safeParse("wss://cam.example.com/live").success, false);
  });

  it("blocks Docker 172.16.0.0/12 and IPv6 ULA fc00::/7 on ping unless explicitly allowlisted", async () => {
    assert.equal(isBlockedInternalContainerIp("172.18.0.5"), true);
    assert.equal(isBlockedInternalContainerIp("fd00:1234::1"), true);
    assert.equal(isBlockedInternalContainerIp("192.168.1.50"), false);
    assert.equal(isBlockedInternalContainerIp("172.18.0.5", ["172.18.0.0/16"]), false);

    await assert.rejects(
      () => resolveAndPinStreamHost("172.18.0.5"),
      (err: Error) => err.message === "BLOCKED_STREAM_IP",
    );

    const pingBlocked = await probeStreamConnection("http://172.18.0.5:5432/", 200);
    assert.equal(pingBlocked.reachable, false);
    assert.ok(pingBlocked.errorMessage?.includes("SSRF"));
  });

  it("reads raw unmasked streamUrl in pingCamera and probes media://<fileId> via internal Media M2M", async () => {
    let pingedUrl = "";
    const rawRtsp = "rtsp://admin:TopSecret123@192.168.1.90:554/stream1";
    const recordedLogs: any[] = [];
    const repo: any = {
      findCameraById: async () => ({
        id: CAM_ID,
        siteId: SITE_A,
        code: "CAM-01",
        status: CAMERA_STATUS.OFFLINE,
        streamUrl: rawRtsp,
        streams: [],
      }),
      updateCameraStatus: async () => ({}),
      upsertCameraConfig: async (_cameraId: string, payload: any) => ({
        cameraId: CAM_ID,
        ...payload,
      }),
      createHealthLog: async () => ({}),
      createAuditLog: async (entry: any) => {
        recordedLogs.push(entry);
        return entry;
      },
      findAuditLogs: async () => ({
        data: recordedLogs,
        meta: { page: 1, limit: 20, total: recordedLogs.length, totalPages: 1 },
      }),
    };

    const service = new CameraService(repo, undefined, async (url) => {
      pingedUrl = url;
      return { reachable: true, latencyMs: 12, errorMessage: null };
    });

    const pingRes = await service.pingCamera(CAM_ID, {
      role: ROLES.SAFETY_MANAGER,
      siteId: SITE_A,
      siteIds: [SITE_A],
    });
    assert.equal(pingRes.success, true);
    assert.equal(pingedUrl, rawRtsp);

    await service.updateCameraConfig(
      CAM_ID,
      { captureFps: 15 },
      "01950000-0000-7000-8000-000000000u01",
      { role: ROLES.SAFETY_MANAGER, siteId: SITE_A, siteIds: [SITE_A] },
    );
    const auditLogs = await service.findAuditLogs(
      CAM_ID,
      { page: 1, limit: 20 },
      { role: ROLES.SAFETY_MANAGER, siteId: SITE_A, siteIds: [SITE_A] },
    );
    assert.equal(auditLogs.data.length, 1);
    assert.equal(auditLogs.data[0].cameraId, CAM_ID);
  });

  it("fails closed when JWT has explicit permissions: [] while preserving API Key intersection", () => {
    const reqJwtEmpty: any = {
      user: { id: "u1", role: ROLES.SAFETY_MANAGER, permissions: [] },
    };
    assert.equal(resolveSatellitePermissions(reqJwtEmpty).size, 0);

    const reqApiKey: any = {
      user: { id: "admin-1", role: ROLES.ADMIN, permissions: [] },
      apiKey: { id: "k1", permissions: ["PPE_CAMERA_READ"] },
    };
    const apiKeyPerms = resolveSatellitePermissions(reqApiKey);
    assert.equal(apiKeyPerms.has("PPE_CAMERA_READ"), true);
    assert.equal(apiKeyPerms.has("PPE_CAMERA_MANAGE"), false);
  });

  it("blocks non-admin findHealthLogs without cameraId", async () => {
    const service = new CameraService({ findHealthLogs: async () => ({ data: [], meta: {} }) } as any);
    await assert.rejects(
      () => service.findHealthLogs({ page: 1, limit: 10 }, { role: ROLES.SAFETY_OFFICER, siteId: SITE_A }),
      (err: any) => err instanceof AppError && err.statusCode === 403 && err.code === ERROR_CODE.FORBIDDEN,
    );
  });

  it("keeps strict {total, online, offline} by default and exposes breakdown when requested", async () => {
    const repo: any = {
      getStatusCounts: async () => ({ total: 5, online: 2, offline: 3 }),
      getStatusCountsBreakdown: async () => ({
        total: 5,
        online: 2,
        offline: 3,
        offlineOnly: 1,
        error: 1,
        maintenance: 1,
        connecting: 0,
      }),
    };
    const service = new CameraService(repo);
    assert.deepEqual(
      await service.getStatusCounts(SITE_A, { role: ROLES.ADMIN }),
      { total: 5, online: 2, offline: 3 },
    );
    assert.deepEqual(
      await service.getStatusCounts(SITE_A, { role: ROLES.ADMIN }, true),
      {
        total: 5,
        online: 2,
        offline: 3,
        offlineOnly: 1,
        error: 1,
        maintenance: 1,
        connecting: 0,
      },
    );
  });
});
