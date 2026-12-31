import express from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import {
  errorMiddleware,
  notFoundMiddleware,
} from "./middlewares/error.middleware";
import {
  cameraRouter,
  cameraInternalRouter,
  cameraStreamRouter,
} from "./modules/camera/camera.route";
import {
  rateLimitMiddleware,
  internalRateLimitMiddleware,
  isRateLimitRedisConnected,
} from "./middlewares/rate-limit.middleware";
import {
  requestIdMiddleware,
  requireGatewayOrigin,
} from "./middlewares/request-id.middleware";
import { envConfig } from "./config/env.config";
import { serviceLogger, serviceMetrics } from "./common/observability";
import { cameraPrisma } from "./database/camera.client";
import { buildOpenApiSpec } from "./config/openapi/openapi.registry";
import { registerCameraOpenApi } from "./modules/camera/camera.openapi";
import { defaultCameraEventConsumer } from "./modules/camera/camera.consumer";

// Khởi tạo các định nghĩa OpenAPI
registerCameraOpenApi();

/**
 * Express Application cho Camera Management Microservice (:8892)
 *
 * Đảm nhiệm:
 * - REST API cho Camera domain (/api/v1/cameras/*)
 * - REST API cho Camera Streams (/api/v1/camera-streams/*)
 * - Quản lý cấu hình AI Camera (/api/v1/cameras/:id/config)
 * - Kiểm tra kết nối Camera Ping Probe (/api/v1/cameras/:id/ping)
 * - Health check cho Traefik Reverse Proxy load balancer
 */
const cameraApp = express();

cameraApp.set("trust proxy", envConfig.trustProxy);

// 1. Distributed Tracing & Security Headers
cameraApp.use(requestIdMiddleware);
cameraApp.use(serviceMetrics.middleware);
cameraApp.get("/metrics", serviceMetrics.metricsHandler);
cameraApp.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        scriptSrc: ["'none'"],
        styleSrc: ["'none'"],
        imgSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
  }),
);

// 2. CORS Handling
const corsOptions: cors.CorsOptions = {
  origin: (origin, callback) => {
    const allowed = envConfig.cors.allowedOrigins.map((o) =>
      o.replace(/\/+$/, ""),
    );
    if (!origin) {
      callback(null, true);
      return;
    }
    const cleanOrigin = origin.replace(/\/+$/, "");
    if (allowed.includes("*")) {
      if (envConfig.nodeEnv !== "production") {
        callback(null, true);
        return;
      }
      console.error(
        "[CORS] CORS_ALLOWED_ORIGINS=* is not permitted in production.",
      );
      callback(null, false);
      return;
    }
    if (allowed.includes(cleanOrigin)) {
      callback(null, true);
    } else {
      callback(null, false);
    }
  },
  credentials: true,
};
cameraApp.use(cors(corsOptions));
cameraApp.use((req, res, next) => {
  const startNs = process.hrtime.bigint();
  res.on("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    serviceLogger.httpAccess({
      method: req.method,
      url: req.originalUrl || req.url || "/",
      statusCode: res.statusCode,
      durationMs,
      contentLength: res.getHeader("content-length") as string | number | undefined,
      ip: req.ip,
      userAgent: req.headers["user-agent"],
    });
  });
  next();
});
cameraApp.use(express.json({ limit: "2mb" }));
cameraApp.use(express.urlencoded({ extended: true, limit: "2mb" }));
cameraApp.use(cookieParser());

// 3. Health check endpoints cho Traefik Gateway & Monitoring
// SEC-11: Cache database health check result for 5 seconds to prevent DB connection pool starvation
let lastDbCheckTime = 0;
let cachedDbHealthy = false;
export const DB_HEALTH_CACHE_TTL_MS = 5000;

export async function checkDatabaseHealth(force = false): Promise<boolean> {
  const now = Date.now();
  if (!force && now - lastDbCheckTime < DB_HEALTH_CACHE_TTL_MS) {
    return cachedDbHealthy;
  }
  try {
    await cameraPrisma.$queryRaw`SELECT 1`;
    cachedDbHealthy = true;
  } catch {
    cachedDbHealthy = false;
  }
  lastDbCheckTime = now;
  return cachedDbHealthy;
}

const healthHandler = async (_req: express.Request, res: express.Response) => {
  const isHealthy = await checkDatabaseHealth();
  const dbStatus = isHealthy ? "up" : "down";
  const redisStatus = envConfig.redis.enabled
    ? isRateLimitRedisConnected()
      ? "up"
      : "disconnected"
    : "disabled";

  res.status(isHealthy ? 200 : 503).json({
    status: isHealthy ? "ok" : "degraded",
    service: "camera-service",
    checks: {
      database: dbStatus,
      redis: redisStatus,
    },
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
};

cameraApp.get("/health", healthHandler);
cameraApp.get("/health/live", (_req, res) => res.status(200).json({ status: "ok" }));
cameraApp.get("/api/v1/cameras/health", healthHandler);
cameraApp.get("/cameras/health", healthHandler);

// 3.1 OpenAPI Specification Endpoint (Chỉ mở trên dev/staging, ẩn trên production)
if (envConfig.nodeEnv !== "production") {
  cameraApp.get("/openapi.json", (_req, res) => res.status(200).json(buildOpenApiSpec()));
  cameraApp.get("/api/v1/cameras/openapi.json", (_req, res) => res.status(200).json(buildOpenApiSpec()));
}

// 4. Mount Camera & Stream Routes
// Internal M2M routes bypass requireGatewayOrigin (fail-closed via requireInternalServiceToken + Traefik block)
cameraApp.use(
  "/api/v1/cameras/internal",
  internalRateLimitMiddleware,
  cameraInternalRouter,
);
cameraApp.use(
  "/cameras/internal",
  internalRateLimitMiddleware,
  cameraInternalRouter,
);

// Hỗ trợ dual-mount cả prefix /api/v1/cameras và /cameras khi qua Gateway hoặc gọi trực tiếp
// SEC-10: Mount requireGatewayOrigin để ngăn chặn truy cập trực tiếp bypass API Gateway
cameraApp.use(
  "/api/v1/cameras",
  requireGatewayOrigin,
  rateLimitMiddleware,
  cameraRouter,
);
cameraApp.use(
  "/cameras",
  requireGatewayOrigin,
  rateLimitMiddleware,
  cameraRouter,
);

cameraApp.use(
  "/api/v1/camera-streams",
  requireGatewayOrigin,
  rateLimitMiddleware,
  cameraStreamRouter,
);
cameraApp.use(
  "/camera-streams",
  requireGatewayOrigin,
  rateLimitMiddleware,
  cameraStreamRouter,
);

// 5. Error & 404 Handlers
cameraApp.use(notFoundMiddleware);
cameraApp.use(errorMiddleware);

// SEC-24: Đăng ký Kafka Event Consumer vào app locals cho distributed lifecycle management
cameraApp.locals.cameraEventConsumer = defaultCameraEventConsumer;

export { defaultCameraEventConsumer };
export default cameraApp;
