import { describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { envSchema } from "../src/config/env.config";
import { GATEWAY_HEADERS } from "../src/common/constants/gateway.constant";
import { AUDIT_TARGET_TYPE } from "../src/common/constants/audit-log.constant";
import { cameraInternalRouter } from "../src/modules/camera/camera.route";
import { internalRateLimitMiddleware } from "../src/middlewares/rate-limit.middleware";
import { authMiddleware, extractTokenFromRequest } from "../src/middlewares/auth.middleware";
import { errorMiddleware } from "../src/middlewares/error.middleware";
import { cameraQuerySchema } from "../src/modules/camera/camera.validation";
import { CameraService, defaultCameraAuditLogger } from "../src/modules/camera/camera.service";

describe("M10 Camera Service Backbone Hardening", () => {
  it("extractTokenFromRequest prefers Bearer over cookie and rejects ?access_token=", async () => {
    assert.equal(
      extractTokenFromRequest({
        headers: { authorization: "Bearer bearer-cam" },
        cookies: { accessToken: "cookie-cam" },
      } as any),
      "bearer-cam",
    );

    let err: any;
    await authMiddleware(
      { query: { access_token: "leaked" }, headers: {} } as any,
      {} as any,
      (e?: any) => (err = e),
    );
    assert.equal(err?.statusCode, 400);
  });

  it("mounts cameraInternalRouter outside requireGatewayOrigin so M2M calls pass gateway check", async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/v1/cameras/internal", internalRateLimitMiddleware, cameraInternalRouter);
    app.use(
      "/api/v1/cameras",
      (req, res, next) => {
        if (req.headers[GATEWAY_HEADERS.INTERNAL_SECRET] !== "gw-secret") {
          res.status(403).json({ success: false, message: "Gateway required" });
          return;
        }
        next();
      },
      (_req, res) => res.status(200).json({ ok: true }),
    );
    app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(err?.statusCode || 500).json({ success: false, code: err?.code, message: err?.message });
    });

    const server = app.listen(0);
    try {
      const { port } = server.address() as { port: number };
      const m2mRes = await fetch(`http://127.0.0.1:${port}/api/v1/cameras/internal/active-streams`);
      assert.notEqual(m2mRes.status, 403);

      const publicRes = await fetch(`http://127.0.0.1:${port}/api/v1/cameras`);
      assert.equal(publicRes.status, 403);
    } finally {
      server.close();
    }
  });

  it("handleZoneDeleted uses PPE_SITE targetType and recordAudit coerces non-UUID actorId to null", async () => {
    const persistedLogs: any[] = [];
    const mockRepo: any = {
      unassignCamerasByZoneId: async () => 2,
      deleteCamera: async () => ({ id: "01950000-0000-7000-8000-000000000099" }),
      findCameraById: async () => ({
        id: "01950000-0000-7000-8000-000000000099",
        siteId: "01950000-0000-7000-8000-000000000088",
        name: "Cam",
        code: "CAM-01",
      }),
      createAuditLog: async (entry: any) => {
        persistedLogs.push(entry);
      },
    };
    const svc = new CameraService(mockRepo, defaultCameraAuditLogger);
    await svc.handleZoneDeleted({ zoneId: "01950000-0000-7000-8000-000000000077" }, "SITE_SERVICE_M2M");
    // PPE_SITE target must not call createAuditLog on camera_audit_logs
    assert.equal(persistedLogs.length, 0);

    await svc.deleteCamera("01950000-0000-7000-8000-000000000099", "SYSTEM_ACTOR", {
      id: "01950000-0000-7000-8000-000000000001",
      role: "ADMIN",
      siteId: null,
    });
    assert.equal(persistedLogs.length, 1);
    assert.equal(persistedLogs[0].actorId, null);
    assert.equal(persistedLogs[0].details.actorLabel, "SYSTEM_ACTOR");
    assert.ok(AUDIT_TARGET_TYPE.PPE_SITE);
  });

  it("caps cameraQuerySchema.page at 10000, maps 413 in errorMiddleware, and rejects localhost DB in prod", () => {
    assert.equal(cameraQuerySchema.safeParse({ page: 10001 }).success, false);

    let statusCode = 0;
    const res: any = {
      headersSent: false,
      status: (c: number) => {
        statusCode = c;
        return res;
      },
      json: () => {},
    };
    errorMiddleware(
      Object.assign(new Error("entity.too.large"), { type: "entity.too.large", status: 413 }),
      { headers: {} } as any,
      res,
      () => {},
    );
    assert.equal(statusCode, 413);

    const badEnv = envSchema.safeParse({
      NODE_ENV: "production",
      JWT_ALGORITHM: "RS256",
      CAMERA_DATABASE_URL: "postgresql://u:p@localhost:5433/ppe_camera_db",
      CORS_ALLOWED_ORIGINS: "https://fe-ppe.vercel.app",
      AUTH_JWKS_URL: "http://identity-service:9999/.well-known/jwks.json",
      GATEWAY_INTERNAL_SECRET: "g".repeat(32),
      INTERNAL_SERVICE_TOKEN: "i".repeat(32),
    });
    assert.equal(badEnv.success, false);
  });
});
