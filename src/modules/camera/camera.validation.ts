import { z } from "zod";
import {
  CAMERA_STATUS,
  CAMERA_SOURCE_TYPE,
  STREAM_PROTOCOL,
  STREAM_STATUS,
  CAMERA_ROI_LIMITS,
} from "../../common/constants/camera.constant";
import {
  isCloudMetadataOrLoopbackHost,
  parseCameraMediaFileId,
} from "../../common/helpers/url.helper";
import { envConfig } from "../../config/env.config";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const uuidSchema = z
  .string()
  .trim()
  .regex(UUID_REGEX, "ID phải là định dạng UUID hợp lệ");

export const cameraIdParamSchema = z.object({
  id: uuidSchema,
});

export const streamIdParamSchema = z.object({
  id: uuidSchema,
});

const CODE_REGEX = /^[A-Z0-9_-]+$/i;
const STREAM_URL_REGEX = /^(rtsp|rtsps|http|https):\/\/.+|^media:\/\/(?:camera-videos\/)?[0-9a-f-]{36}$/i;

export const streamUrlSchema = z
  .string({ required_error: "Đường dẫn stream là bắt buộc" })
  .trim()
  .min(3, "Đường dẫn stream phải có ít nhất 3 ký tự")
  .max(1000, "Đường dẫn stream không được vượt quá 1000 ký tự")
  .regex(
    STREAM_URL_REGEX,
    "Đường dẫn stream phải bắt đầu bằng giao thức hợp lệ (rtsp, rtsps, http, https) hoặc URI video riêng tư (media://<uuid>)",
  )
  .refine((url) => {
    if (parseCameraMediaFileId(url)) {
      return true;
    }
    try {
      const parsed = new URL(url);
      if (
        envConfig.camera.allowedStreamOrigins.length > 0 &&
        envConfig.camera.allowedStreamOrigins.includes(parsed.origin)
      ) {
        return true;
      }
      return !isCloudMetadataOrLoopbackHost(parsed.hostname);
    } catch {
      return false;
    }
  }, "Đường dẫn stream không được trỏ đến địa chỉ cloud metadata hoặc loopback");

// ── Camera Schemas ───────────────────────────────────────────────────────────
export const createCameraSchema = z.object({
  siteId: uuidSchema,
  zoneId: uuidSchema.nullable().optional(),
  name: z
    .string({ required_error: "Tên camera là bắt buộc" })
    .trim()
    .min(2, "Tên camera phải có ít nhất 2 ký tự")
    .max(150, "Tên camera không được vượt quá 150 ký tự"),
  code: z
    .string({ required_error: "Mã camera là bắt buộc" })
    .trim()
    .min(2, "Mã camera phải có ít nhất 2 ký tự")
    .max(50, "Mã camera không được vượt quá 50 ký tự")
    .regex(CODE_REGEX, "Mã camera chỉ gồm chữ cái, số, gạch dưới và gạch ngang"),
  sourceType: z
    .enum(
      [
        CAMERA_SOURCE_TYPE.RTSP,
        CAMERA_SOURCE_TYPE.HLS,
        CAMERA_SOURCE_TYPE.HTTP,
        CAMERA_SOURCE_TYPE.FILE,
      ],
      { errorMap: () => ({ message: "Loại nguồn stream không hợp lệ" }) },
    )
    .optional(),
  streamUrl: streamUrlSchema,
  status: z
    .enum(
      [
        CAMERA_STATUS.ONLINE,
        CAMERA_STATUS.OFFLINE,
        CAMERA_STATUS.CONNECTING,
        CAMERA_STATUS.ERROR,
        CAMERA_STATUS.MAINTENANCE,
      ],
      { errorMap: () => ({ message: "Trạng thái camera không hợp lệ" }) },
    )
    .optional(),
  location: z.string().trim().max(1000).nullable().optional(),
  description: z.string().trim().max(1000).nullable().optional(),
});

export const updateCameraSchema = createCameraSchema
  .omit({ siteId: true })
  .partial()
  .refine(
    (data) => Object.keys(data).length > 0,
    "Cần cung cấp ít nhất một trường để cập nhật",
  );

export const cameraQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  siteId: uuidSchema.optional(),
  zoneId: uuidSchema.optional(),
  status: z
    .enum([
      CAMERA_STATUS.ONLINE,
      CAMERA_STATUS.OFFLINE,
      CAMERA_STATUS.CONNECTING,
      CAMERA_STATUS.ERROR,
      CAMERA_STATUS.MAINTENANCE,
    ])
    .optional(),
  sourceType: z
    .enum([
      CAMERA_SOURCE_TYPE.RTSP,
      CAMERA_SOURCE_TYPE.HLS,
      CAMERA_SOURCE_TYPE.HTTP,
      CAMERA_SOURCE_TYPE.FILE,
    ])
    .optional(),
  sortBy: z.enum(["name", "code", "createdAt", "status"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
});

// ── Camera Stream Schemas ────────────────────────────────────────────────────
export const createCameraStreamSchema = z.object({
  cameraId: uuidSchema.optional(),
  protocol: z
    .enum([STREAM_PROTOCOL.RTSP, STREAM_PROTOCOL.HLS, STREAM_PROTOCOL.WEBRTC], {
      errorMap: () => ({ message: "Giao thức stream không hợp lệ" }),
    })
    .optional(),
  streamUrl: streamUrlSchema,
  resolution: z
    .string()
    .trim()
    .regex(/^\d+x\d+$/, "Độ phân giải phải theo định dạng WxH (vd: 1920x1080)")
    .optional(),
  fps: z.coerce.number().int().min(1).max(60).optional(),
  status: z
    .enum([STREAM_STATUS.ACTIVE, STREAM_STATUS.INACTIVE], {
      errorMap: () => ({ message: "Trạng thái stream không hợp lệ" }),
    })
    .optional(),
});

export const createCameraStreamDirectSchema = createCameraStreamSchema.extend({
  cameraId: uuidSchema,
});

export const updateCameraStreamSchema = createCameraStreamSchema
  .omit({ cameraId: true })
  .partial()
  .refine(
    (data) => Object.keys(data).length > 0,
    "Cần cung cấp ít nhất một trường để cập nhật",
  );

// ── Camera Config Schemas ────────────────────────────────────────────────────
export const roiPointSchema = z.object({
  x: z
    .number({ required_error: "Tọa độ X là bắt buộc" })
    .finite("Tọa độ X phải là số hữu hạn")
    .min(CAMERA_ROI_LIMITS.MIN_COORD, "Tọa độ X không được âm")
    .max(
      CAMERA_ROI_LIMITS.MAX_COORD,
      `Tọa độ X không được vượt quá ${CAMERA_ROI_LIMITS.MAX_COORD}`,
    ),
  y: z
    .number({ required_error: "Tọa độ Y là bắt buộc" })
    .finite("Tọa độ Y phải là số hữu hạn")
    .min(CAMERA_ROI_LIMITS.MIN_COORD, "Tọa độ Y không được âm")
    .max(
      CAMERA_ROI_LIMITS.MAX_COORD,
      `Tọa độ Y không được vượt quá ${CAMERA_ROI_LIMITS.MAX_COORD}`,
    ),
});

export const roiPolygonSchema = z
  .union([
    z
      .array(roiPointSchema)
      .min(
        CAMERA_ROI_LIMITS.MIN_POINTS,
        `Đa giác ROI cần ít nhất ${CAMERA_ROI_LIMITS.MIN_POINTS} điểm tọa độ (x, y)`,
      )
      .max(
        CAMERA_ROI_LIMITS.MAX_POINTS,
        `Đa giác ROI không được vượt quá ${CAMERA_ROI_LIMITS.MAX_POINTS} điểm tọa độ`,
      ),
    z.array(roiPointSchema).length(0),
  ])
  .nullable()
  .optional();

export const roiPolygonItemSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1, "ID đa giác ROI không được rỗng")
    .max(100)
    .optional(),
  name: z
    .string()
    .trim()
    .min(1, "Tên vùng ROI không được rỗng")
    .max(150)
    .optional(),
  restrictedAreaId: uuidSchema.nullable().optional(),
  points: z
    .array(roiPointSchema)
    .min(
      CAMERA_ROI_LIMITS.MIN_POINTS,
      `Mỗi đa giác ROI cần ít nhất ${CAMERA_ROI_LIMITS.MIN_POINTS} điểm tọa độ (x, y)`,
    )
    .max(
      CAMERA_ROI_LIMITS.MAX_POINTS,
      `Mỗi đa giác ROI không được vượt quá ${CAMERA_ROI_LIMITS.MAX_POINTS} điểm tọa độ`,
    ),
});

export const roiPolygonsSchema = z
  .array(roiPolygonItemSchema)
  .max(
    CAMERA_ROI_LIMITS.MAX_POLYGONS,
    `Tối đa ${CAMERA_ROI_LIMITS.MAX_POLYGONS} đa giác ROI trên mỗi camera`,
  )
  .superRefine((items, ctx) => {
    const seenAreaIds = new Set<string>();
    items.forEach((item, index) => {
      if (!item.restrictedAreaId) return;
      if (seenAreaIds.has(item.restrictedAreaId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, "restrictedAreaId"],
          message:
            "Không được trùng lặp restrictedAreaId trong danh sách đa giác ROI của cùng một camera",
        });
      }
      seenAreaIds.add(item.restrictedAreaId);
    });
  })
  .nullable()
  .optional();

export const updateCameraConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    captureFps: z.coerce
      .number()
      .int()
      .min(1, "Capture FPS tối thiểu là 1")
      .max(30, "Capture FPS tối đa là 30")
      .optional(),
    resolution: z
      .string()
      .trim()
      .regex(/^\d+x\d+$/, "Độ phân giải phải theo định dạng WxH (vd: 1920x1080)")
      .optional(),
    processingEnabled: z.boolean().optional(),
    roiPolygon: roiPolygonSchema,
    roiPolygons: roiPolygonsSchema,
    motionSensitivity: z.coerce
      .number()
      .int("Độ nhạy chuyển động phải là số nguyên")
      .min(1, "Độ nhạy chuyển động tối thiểu là 1")
      .max(100, "Độ nhạy chuyển động tối đa là 100")
      .optional(),
  })
  .superRefine((data, ctx) => {
    const hasSingleRoi =
      Array.isArray(data.roiPolygon) &&
      data.roiPolygon.length >= CAMERA_ROI_LIMITS.MIN_POINTS;
    const isMultiCleared =
      data.roiPolygons === null ||
      (Array.isArray(data.roiPolygons) && data.roiPolygons.length === 0);

    if (hasSingleRoi && data.roiPolygons !== undefined && isMultiCleared) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["roiPolygons"],
        message:
          "Không thể đồng thời truyền roiPolygon có dữ liệu và roiPolygons rỗng/null",
      });
    }
  })
  .refine(
    (data) => Object.keys(data).length > 0,
    "Cần cung cấp ít nhất một trường để cập nhật",
  );

// ── Camera Health & Audit Log Schemas ────────────────────────────────────────
export const cameraHealthLogQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z
    .enum([
      CAMERA_STATUS.ONLINE,
      CAMERA_STATUS.OFFLINE,
      CAMERA_STATUS.CONNECTING,
      CAMERA_STATUS.ERROR,
      CAMERA_STATUS.MAINTENANCE,
    ])
    .optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
});

export const cameraAuditLogQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const cameraStatusCountsQuerySchema = z.object({
  siteId: uuidSchema.optional(),
  includeBreakdown: z
    .enum(["true", "false"])
    .transform((val) => val === "true")
    .optional(),
});

const MAX_SITE_IDS_FILTER = 100;

const optionalSiteIdsQuerySchema = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((val, ctx): string[] | undefined => {
    if (val === undefined) return undefined;
    const rawItems = Array.isArray(val)
      ? val.flatMap((v) => v.split(","))
      : val.split(",");
    const trimmed = rawItems
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (trimmed.length === 0) return undefined;
    if (trimmed.length > MAX_SITE_IDS_FILTER) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Tối đa ${MAX_SITE_IDS_FILTER} siteIds trong một yêu cầu`,
      });
      return z.NEVER;
    }
    for (const item of trimmed) {
      if (!UUID_REGEX.test(item)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Mỗi siteId trong siteIds phải là định dạng UUID hợp lệ",
        });
        return z.NEVER;
      }
    }
    return Array.from(new Set(trimmed));
  });

export const cameraCountsBySiteQuerySchema = z.object({
  siteIds: optionalSiteIdsQuerySchema.describe(
    "Danh sách siteId cần thống kê (UUID, phân tách bằng dấu phẩy hoặc lặp lại query param)",
  ),
});

// ── Internal Machine-to-Machine Schemas ──────────────────────────────────────
export const internalActiveStreamsQuerySchema = z.object({
  siteId: uuidSchema.optional(),
  status: z
    .enum([
      CAMERA_STATUS.ONLINE,
      CAMERA_STATUS.OFFLINE,
      CAMERA_STATUS.CONNECTING,
      CAMERA_STATUS.ERROR,
      CAMERA_STATUS.MAINTENANCE,
    ])
    .optional()
    .default(CAMERA_STATUS.ONLINE),
  includeDisabled: z
    .enum(["true", "false"])
    .transform((val) => val === "true")
    .optional()
    .default("false"),
});

export const internalCameraLookupQuerySchema = z
  .object({
    id: uuidSchema.optional(),
    code: z.string().trim().min(1).max(50).optional(),
  })
  .refine((data) => Boolean(data.id || data.code), {
    message: "Cần cung cấp id hoặc code của camera để tra cứu nội bộ",
  });

export const internalCameraIdsQuerySchema = z
  .object({
    siteId: uuidSchema.optional(),
    siteIds: optionalSiteIdsQuerySchema,
  })
  .refine(
    (data) => Boolean(data.siteId || (data.siteIds && data.siteIds.length > 0)),
    {
      message:
        "Cần cung cấp siteId hoặc siteIds để tra cứu danh sách camera nội bộ",
    },
  );

export const internalCameraStatusCountsQuerySchema = z.object({
  siteId: uuidSchema.optional(),
  siteIds: optionalSiteIdsQuerySchema,
});

export const internalSiteDeletedEventSchema = z.object({
  siteId: uuidSchema,
  deletedAt: z.string().optional(),
  reason: z.string().trim().max(500).optional(),
});

export const internalZoneDeletedEventSchema = z.object({
  zoneId: uuidSchema,
  siteId: uuidSchema.optional(),
  deletedAt: z.string().optional(),
});
