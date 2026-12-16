import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { jwtConfig } from "../config/jwt.config";
import { AppError } from "../common/errors/app-error";
import { ERROR_CODE } from "../common/errors/error-code";
import { JWT_PURPOSE, JWT_ALGORITHM } from "../common/constants/jwt.constant";
import { defaultJwksResolver } from "../common/helpers/jwks.helper";
import {
  isTokenRevoked,
  registerRevocationRedisProvider,
} from "../common/helpers/token-revocation.helper";
import { getSharedRateLimitRedisClient } from "./rate-limit.middleware";

registerRevocationRedisProvider(getSharedRateLimitRedisClient);

export function extractTokenFromRequest(req: Request): string | undefined {
  const authHeader = req.headers?.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  return req.cookies?.accessToken;
}

export async function authMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  // SEC-14: Nghiêm cấm truyền token qua query string (?token=, ?ticket=, ?access_token=)
  if (req.query?.token || req.query?.ticket || req.query?.access_token) {
    next(
      new AppError(
        "Không được phép truyền token xác thực qua query string để tránh rò rỉ qua log và browser history",
        400,
        ERROR_CODE.VALIDATION_ERROR,
      ),
    );
    return;
  }

  const token = extractTokenFromRequest(req);

  if (!token) {
    next(new AppError("Chưa xác thực hoặc thiếu token truy cập", 401, ERROR_CODE.UNAUTHORIZED));
    return;
  }

  try {
    const decoded = jwt.decode(token, { complete: true });
    if (!decoded || typeof decoded !== "object" || !decoded.header) {
      next(new AppError("Token không hợp lệ", 401, ERROR_CODE.UNAUTHORIZED));
      return;
    }

    const { alg, kid } = decoded.header;
    let payload: any;

    if (alg !== JWT_ALGORITHM.RS256) {
      next(
        new AppError(
          `Thuật toán '${alg}' không được chấp nhận. Hệ thống chỉ hỗ trợ RS256.`,
          401,
          ERROR_CODE.UNAUTHORIZED,
        ),
      );
      return;
    }

    const jwksUri = (jwtConfig as any).authJwksUrl as string | undefined;
    if (!jwtConfig.publicKey && !jwksUri) {
      next(
        new AppError(
          "Cấu hình khóa công khai RS256 chưa sẵn sàng",
          500,
          ERROR_CODE.INTERNAL_SERVER_ERROR,
        ),
      );
      return;
    }

    const kidStr = typeof kid === "string" ? kid : undefined;
    if (jwtConfig.publicKey) {
      try {
        payload = jwt.verify(token, jwtConfig.publicKey, {
          algorithms: [JWT_ALGORITHM.RS256],
        });
      } catch (verifyErr) {
        const isTemporalError =
          verifyErr instanceof jwt.TokenExpiredError ||
          verifyErr instanceof jwt.NotBeforeError;
        if (!isTemporalError && kidStr && jwksUri) {
          const refreshedKey = await defaultJwksResolver.resolveKey(
            jwksUri,
            kidStr,
            true,
          );
          payload = jwt.verify(token, refreshedKey, {
            algorithms: [JWT_ALGORITHM.RS256],
          });
        } else {
          throw verifyErr;
        }
      }
    } else if (jwksUri) {
      const resolvedKey = await defaultJwksResolver.resolveKey(jwksUri, kidStr);
      payload = jwt.verify(token, resolvedKey, {
        algorithms: [JWT_ALGORITHM.RS256],
      });
    }

    if (!payload || typeof payload !== "object") {
      next(new AppError("Token không hợp lệ", 401, ERROR_CODE.UNAUTHORIZED));
      return;
    }

    // SEC-02: Isolate purpose claims - fail-closed when purpose missing or non-ACCESS
    if (
      payload.type === "TEMP" ||
      !payload.purpose ||
      payload.purpose !== JWT_PURPOSE.ACCESS
    ) {
      next(
        new AppError(
          "Token không có quyền truy cập API nghiệp vụ",
          401,
          ERROR_CODE.UNAUTHORIZED,
        ),
      );
      return;
    }

    // SEC-06: Chặn token có cờ mustChangePassword truy cập satellite services
    const jwtPayload = payload as any;
    if (
      jwtPayload.mustChangePassword === true ||
      jwtPayload.mustChangePassword === "true"
    ) {
      next(
        new AppError(
          "Bạn bắt buộc phải đổi mật khẩu trước khi thực hiện các thao tác khác trên hệ thống",
          403,
          ERROR_CODE.FORBIDDEN,
        ),
      );
      return;
    }

    // Immediate Redis revocation check (fail-open if Redis unavailable)
    const resolvedUserId = payload.id || payload.sub;
    if (
      await isTokenRevoked(
        {
          userId: resolvedUserId,
          roleId: payload.roleId,
          iat: payload.iat,
        },
        getSharedRateLimitRedisClient(),
      )
    ) {
      next(
        new AppError(
          "Phiên đăng nhập hoặc quyền hạn đã bị thu hồi",
          401,
          ERROR_CODE.TOKEN_REVOKED,
        ),
      );
      return;
    }

    req.user = {
      id: payload.id || payload.sub,
      email: payload.email,
      role: payload.role,
      roleId: payload.roleId,
      siteId: typeof jwtPayload.siteId === "string" ? jwtPayload.siteId : null,
      siteIds: Array.isArray(jwtPayload.siteIds)
        ? (jwtPayload.siteIds as unknown[])
            .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
            .map((s) => s.trim())
        : undefined,
      permissions: Array.isArray(payload.permissions) ? payload.permissions : undefined,
    };

    next();
  } catch (error) {
    next(new AppError("Token xác thực không hợp lệ hoặc đã hết hạn", 401, ERROR_CODE.UNAUTHORIZED));
  }
}
