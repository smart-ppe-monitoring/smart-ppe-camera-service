import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import cameraApp from "../src/camera.app";
import { envConfig, envSchema } from "../src/config/env.config";
import { cameraService } from "../src/modules/camera/camera.service";
import { GATEWAY_HEADERS } from "../src/common/constants/gateway.constant";

describe("GRP-P0-01 & GRP-P0-04: Camera production env & M2M deletion events", () => {
  it("validates satellite production env without JWT_PRIVATE_KEY or OAuth secrets", () => {
    const parsed = envSchema.safeParse({
      NODE_ENV: "production",
      CAMERA_DATABASE_URL:
        "postgresql://ppe_camera_user:pass@ppe-postgres:5432/ppe_camera_db",
      CORS_ALLOWED_ORIGINS: "https://fe-ppe.vercel.app",
      AUTH_JWKS_URL: "http://identity-service:9999/.well-known/jwks.json",
      GATEWAY_INTERNAL_SECRET: "g".repeat(32),
      INTERNAL_SERVICE_TOKEN: "i".repeat(32),
    });

    assert.equal(parsed.success, true);
    if (parsed.success) {
      assert.equal(parsed.data.REDIS_PORT, 6379);
    }
  });

  it("enforces M2M auth, Zod UUID validation, and dispatches site-deleted & zone-deleted handlers", async () => {
    const origInternalToken = envConfig.internalService.token;
    const origGatewaySecret = envConfig.gateway.internalSecret;
    const origHandleSiteDeleted = cameraService.handleSiteDeleted.bind(cameraService);
    const origHandleZoneDeleted = cameraService.handleZoneDeleted.bind(cameraService);

    const siteCalls: any[] = [];
    const zoneCalls: any[] = [];

    const server = cameraApp.listen(0);
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      (envConfig.internalService as any).token = "camera_m2m_secret_token_32chars_ok";
      (envConfig.gateway as any).internalSecret = "";
      (cameraService as any).handleSiteDeleted = async (payload: any, actorId: string) => {
        siteCalls.push({ payload, actorId });
        return { affectedCount: 2 };
      };
      (cameraService as any).handleZoneDeleted = async (payload: any, actorId: string) => {
        zoneCalls.push({ payload, actorId });
        return { affectedCount: 1 };
      };

      // 1. Missing token -> 401
      const unauthRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/events/site-deleted`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            siteId: "018f28a3-9b81-7000-8000-111111111111",
          }),
        },
      );
      assert.equal(unauthRes.status, 401);

      // 2. Invalid UUID -> 400
      const badPayloadRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/events/site-deleted`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]:
              "camera_m2m_secret_token_32chars_ok",
          },
          body: JSON.stringify({ siteId: "not-a-uuid" }),
        },
      );
      assert.equal(badPayloadRes.status, 422);

      // 3. Valid site-deleted event -> 200
      const siteOkRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/events/site-deleted`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]:
              "camera_m2m_secret_token_32chars_ok",
          },
          body: JSON.stringify({
            siteId: "018f28a3-9b81-7000-8000-111111111111",
            reason: "SITE_FORCE_DELETED",
          }),
        },
      );
      assert.equal(siteOkRes.status, 200);
      const siteJson = (await siteOkRes.json()) as any;
      assert.equal(siteJson.data.affectedCount, 2);
      assert.equal(siteCalls.length, 1);
      assert.equal(siteCalls[0].actorId, "SITE_SERVICE_M2M");

      // 4. Valid zone-deleted event -> 200
      const zoneOkRes = await fetch(
        `${baseUrl}/api/v1/cameras/internal/events/zone-deleted`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]:
              "camera_m2m_secret_token_32chars_ok",
          },
          body: JSON.stringify({
            zoneId: "018f28a3-9b81-7000-8000-222222222222",
            siteId: "018f28a3-9b81-7000-8000-111111111111",
          }),
        },
      );
      assert.equal(zoneOkRes.status, 200);
      const zoneJson = (await zoneOkRes.json()) as any;
      assert.equal(zoneJson.data.affectedCount, 1);
      assert.equal(zoneCalls.length, 1);
      assert.equal(zoneCalls[0].actorId, "SITE_SERVICE_M2M");
    } finally {
      (envConfig.internalService as any).token = origInternalToken;
      (envConfig.gateway as any).internalSecret = origGatewaySecret;
      (cameraService as any).handleSiteDeleted = origHandleSiteDeleted;
      (cameraService as any).handleZoneDeleted = origHandleZoneDeleted;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
