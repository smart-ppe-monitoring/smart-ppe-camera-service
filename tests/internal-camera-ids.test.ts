import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import cameraApp from "../src/camera.app";
import { envConfig } from "../src/config/env.config";
import { cameraService } from "../src/modules/camera/camera.service";
import { CameraRepository } from "../src/modules/camera/camera.repository";
import { GATEWAY_HEADERS } from "../src/common/constants/gateway.constant";

describe("M2M Internal Camera IDs Endpoint (GET /api/v1/cameras/internal/camera-ids)", () => {
  const siteA = "018f28a3-9b81-7000-8000-111111111111";
  const siteB = "018f28a3-9b81-7000-8000-222222222222";

  it("enforces M2M auth (401/403), validates siteId/siteIds (422), returns >100 cameras across all statuses without credentials", async () => {
    const origInternalToken = envConfig.internalService.token;
    const origGatewaySecret = envConfig.gateway.internalSecret;
    const origRepo = (cameraService as any).repository;

    const generated120 = Array.from({ length: 120 }, (_, i) => ({
      id: `018f28a3-9b81-7000-8100-${String(i + 1).padStart(12, "0")}`,
      siteId: i < 105 ? siteA : siteB,
    }));

    const capturedFindManyArgs: any[] = [];
    const mockDb: any = {
      camera: {
        findMany: async (args: any) => {
          capturedFindManyArgs.push(args);
          const siteFilter = args.where?.siteId;
          const allowedSites =
            typeof siteFilter === "string"
              ? [siteFilter]
              : Array.isArray(siteFilter?.in)
                ? siteFilter.in
                : [];
          return generated120.filter((c) => allowedSites.includes(c.siteId));
        },
      },
    };
    const mockRepo = new CameraRepository(mockDb);

    const server = cameraApp.listen(0);
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const validToken = "camera_m2m_secret_token_32chars_ok";

    try {
      (envConfig.internalService as any).token = validToken;
      (envConfig.gateway as any).internalSecret = "";
      (cameraService as any).repository = mockRepo;

      // 1. Missing internal token -> 401
      const noTokenRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/camera-ids?siteId=${siteA}`,
      );
      assert.equal(noTokenRes.status, 401);

      // 2. Wrong internal token -> 403
      const badTokenRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/camera-ids?siteId=${siteA}`,
        {
          headers: {
            [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]: "wrong-m2m-token",
          },
        },
      );
      assert.equal(badTokenRes.status, 403);

      // 3. Missing both siteId and siteIds -> 422
      const missingParamRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/camera-ids`,
        {
          headers: {
            [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]: validToken,
          },
        },
      );
      assert.equal(missingParamRes.status, 422);

      // 4. Invalid UUID -> 422
      const invalidUuidRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/camera-ids?siteId=not-a-uuid`,
        {
          headers: {
            [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]: validToken,
          },
        },
      );
      assert.equal(invalidUuidRes.status, 422);

      // 5. Valid single siteId returning >100 cameras (105 cameras)
      const singleSiteRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/camera-ids?siteId=${siteA}`,
        {
          headers: {
            [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]: validToken,
          },
        },
      );
      assert.equal(singleSiteRes.status, 200);
      const singleBody = (await singleSiteRes.json()) as any;
      assert.equal(singleBody.success, true);
      assert.equal(singleBody.data.length, 105);
      assert.equal("streamUrl" in singleBody.data[0], false);

      // Verify repository query excludes soft-deleted cameras, has no status filter, no take limit, and selects only id & siteId
      assert.equal(capturedFindManyArgs[0].where.deletedAt, null);
      assert.equal(capturedFindManyArgs[0].where.status, undefined);
      assert.equal(capturedFindManyArgs[0].take, undefined);
      assert.deepEqual(capturedFindManyArgs[0].select, { id: true, siteId: true });

      // 6. Valid multi-site siteIds returning 120 cameras across siteA & siteB
      const multiSiteRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/camera-ids?siteIds=${siteA},${siteB}`,
        {
          headers: {
            [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]: validToken,
          },
        },
      );
      assert.equal(multiSiteRes.status, 200);
      const multiBody = (await multiSiteRes.json()) as any;
      assert.equal(multiBody.success, true);
      assert.equal(multiBody.data.length, 120);
      assert.deepEqual(Object.keys(multiBody.data[0]).sort(), ["id", "siteId"]);
    } finally {
      (envConfig.internalService as any).token = origInternalToken;
      (envConfig.gateway as any).internalSecret = origGatewaySecret;
      (cameraService as any).repository = origRepo;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("M2M Internal Camera Status Counts Endpoint (GET /api/v1/cameras/internal/status-counts)", () => {
  const siteA = "018f28a3-9b81-7000-8000-111111111111";
  const siteB = "018f28a3-9b81-7000-8000-222222222222";

  it("enforces M2M auth (401/403), validates siteId/siteIds (422), and aggregates global, single-site, and multi-site counts in one groupBy query", async () => {
    const origInternalToken = envConfig.internalService.token;
    const origGatewaySecret = envConfig.gateway.internalSecret;
    const origRepo = (cameraService as any).repository;

    const capturedGroupByArgs: any[] = [];
    const mockDb: any = {
      camera: {
        groupBy: async (args: any) => {
          capturedGroupByArgs.push(args);
          const siteFilter = args.where?.siteId;
          if (!siteFilter) {
            return [
              { status: "ONLINE", _count: { _all: 8 } },
              { status: "OFFLINE", _count: { _all: 3 } },
              { status: "MAINTENANCE", _count: { _all: 2 } },
            ];
          }
          if (typeof siteFilter === "string" && siteFilter === siteA) {
            return [
              { status: "ONLINE", _count: { _all: 5 } },
              { status: "OFFLINE", _count: { _all: 1 } },
            ];
          }
          if (Array.isArray(siteFilter?.in)) {
            return [
              { status: "ONLINE", _count: { _all: 6 } },
              { status: "OFFLINE", _count: { _all: 2 } },
              { status: "ERROR", _count: { _all: 1 } },
            ];
          }
          return [];
        },
      },
    };
    const mockRepo = new CameraRepository(mockDb);

    const server = cameraApp.listen(0);
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const validToken = "camera_m2m_secret_token_32chars_ok";

    try {
      (envConfig.internalService as any).token = validToken;
      (envConfig.gateway as any).internalSecret = "";
      (cameraService as any).repository = mockRepo;

      // 1. Missing token -> 401
      const noTokenRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/status-counts`,
      );
      assert.equal(noTokenRes.status, 401);

      // 2. Wrong token -> 403
      const badTokenRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/status-counts`,
        {
          headers: {
            [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]: "wrong-token",
          },
        },
      );
      assert.equal(badTokenRes.status, 403);

      // 3. Invalid UUID -> 422
      const invalidSiteRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/status-counts?siteId=bad-uuid`,
        {
          headers: {
            [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]: validToken,
          },
        },
      );
      assert.equal(invalidSiteRes.status, 422);

      // 4. Global (Admin) without params -> 200
      const globalRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/status-counts`,
        {
          headers: {
            [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]: validToken,
          },
        },
      );
      assert.equal(globalRes.status, 200);
      const globalBody = (await globalRes.json()) as any;
      assert.deepEqual(globalBody.data, { total: 13, online: 8, offline: 5 });

      // 5. Single siteId -> 200
      const singleRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/status-counts?siteId=${siteA}`,
        {
          headers: {
            [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]: validToken,
          },
        },
      );
      assert.equal(singleRes.status, 200);
      const singleBody = (await singleRes.json()) as any;
      assert.deepEqual(singleBody.data, { total: 6, online: 5, offline: 1 });

      // 6. Multi-site siteIds -> 200 in 1 groupBy query
      const multiRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/status-counts?siteIds=${siteA},${siteB}`,
        {
          headers: {
            [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]: validToken,
          },
        },
      );
      assert.equal(multiRes.status, 200);
      const multiBody = (await multiRes.json()) as any;
      assert.deepEqual(multiBody.data, { total: 9, online: 6, offline: 3 });
      assert.equal(capturedGroupByArgs.length, 3);
      assert.deepEqual(capturedGroupByArgs[2].where.siteId, {
        in: [siteA, siteB],
      });
    } finally {
      (envConfig.internalService as any).token = origInternalToken;
      (envConfig.gateway as any).internalSecret = origGatewaySecret;
      (cameraService as any).repository = origRepo;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
