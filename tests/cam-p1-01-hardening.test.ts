import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CameraService, probeStreamConnection } from "../src/modules/camera/camera.service";
import { CameraRepository } from "../src/modules/camera/camera.repository";
import { streamUrlSchema } from "../src/modules/camera/camera.validation";
import { isCloudMetadataOrLoopbackHost } from "../src/common/helpers/url.helper";
import { AppError } from "../src/common/errors/app-error";
import { ERROR_CODE } from "../src/common/errors/error-code";

describe("CAM-P1-01: Delete RTSP sanitization, Ping SSRF/IP pinning & soft-deleted isolation", () => {
  it("masks RTSP credentials in deleteCamera and deleteCameraStream responses", async () => {
    const mockRepo: any = {
      findCameraById: async (id: string) => ({
        id,
        siteId: "site-1",
        code: "CAM-DEL",
        name: "Del Cam",
        streamUrl: "rtsp://admin:SuperSecret99@192.168.1.50:554/live",
        streams: [],
      }),
      deleteCamera: async (id: string) => ({
        id,
        siteId: "site-1",
        code: "CAM-DEL",
        name: "Del Cam",
        streamUrl: "rtsp://admin:SuperSecret99@192.168.1.50:554/live",
        deletedAt: new Date(),
      }),
      findCameraStreamById: async (id: string) => ({
        id,
        cameraId: "cam-1",
        protocol: "RTSP",
        streamUrl: "rtsp://op:SubSecret77@192.168.1.50:554/sub",
        camera: { id: "cam-1", siteId: "site-1", deletedAt: null },
      }),
      findStreamsByCameraId: async () => [{ id: "st-1" }, { id: "st-2" }],
      deleteCameraStream: async (id: string) => ({
        id,
        cameraId: "cam-1",
        protocol: "RTSP",
        streamUrl: "rtsp://op:SubSecret77@192.168.1.50:554/sub",
      }),
    };

    const svc = new CameraService(mockRepo, { recordLog: async () => {} });
    const deletedCam = await svc.deleteCamera("cam-1", "actor-1");
    assert.equal(deletedCam.streamUrl, "rtsp://admin:***@192.168.1.50:554/live");

    const deletedStream = await svc.deleteCameraStream("st-2", "actor-1");
    assert.equal(deletedStream.streamUrl, "rtsp://op:***@192.168.1.50:554/sub");
  });

  it("blocks IPv6 transition/loopback, internal Docker bare hostnames, and DNS rebinding in probeStreamConnection", async () => {
    for (const blockedUrl of [
      "rtsp://[::ffff:127.0.0.1]:554/live",
      "http://[64:ff9b::169.254.169.254]/latest/meta-data",
      "http://[fe80::1]/status",
      "http://[::]/live",
      "rtsp://redis:6379/0",
      "rtsp://ppe-postgres:5432/db",
    ]) {
      assert.equal(
        streamUrlSchema.safeParse(blockedUrl).success,
        false,
        `Expected blocked URL: ${blockedUrl}`,
      );
      const pingRes = await probeStreamConnection(blockedUrl, 500);
      assert.equal(pingRes.reachable, false);
      assert.ok(pingRes.errorMessage?.includes("SSRF"));
    }

    assert.equal(isCloudMetadataOrLoopbackHost("192.168.1.100"), false);
    assert.equal(
      streamUrlSchema.safeParse("rtsp://admin:pass@192.168.1.100:554/live")
        .success,
      true,
    );

    // DNS rebinding domain resolving to 127.0.0.1 must be blocked without socket connect
    const rebindRes = await probeStreamConnection(
      "rtsp://rebind.attacker.example:554/live",
      500,
      async () => [{ address: "127.0.0.1", family: 4 }],
    );
    assert.equal(rebindRes.reachable, false);
    assert.ok(rebindRes.errorMessage?.includes("SSRF"));
  });

  it("rejects soft-deleted camera stream access and enforces deletedAt: null + partial unique index", async () => {
    const svc = new CameraService(
      {
        findCameraStreamById: async (id: string) => ({
          id,
          cameraId: "cam-deleted",
          streamUrl: "rtsp://192.168.1.10:554/live",
          camera: { id: "cam-deleted", siteId: "s-1", deletedAt: new Date() },
        }),
      } as any,
      { recordLog: async () => {} },
    );

    await assert.rejects(
      () => svc.findCameraStreamById("st-orphan"),
      (err: any) => err instanceof AppError && err.statusCode === 404 && err.code === ERROR_CODE.NOT_FOUND,
    );

    let capturedFindArgs: any = null;
    const repo = new CameraRepository({
      cameraStream: {
        findFirst: async (args: any) => {
          capturedFindArgs = args;
          return null;
        },
      },
    });
    await repo.findCameraStreamById("st-1");
    assert.deepEqual(capturedFindArgs.where, {
      id: "st-1",
      camera: { deletedAt: null },
    });

    const migrationSql = fs.readFileSync(
      path.resolve(
        __dirname,
        "../prisma/migrations/20261202210000_partial_unique_camera_code/migration.sql",
      ),
      "utf-8",
    );
    assert.match(migrationSql, /DROP INDEX IF EXISTS "cameras_code_key"/);
    assert.match(
      migrationSql,
      /CREATE UNIQUE INDEX "cameras_code_active_key" ON "cameras" \("code"\) WHERE "deleted_at" IS NULL/,
    );
  });
});
