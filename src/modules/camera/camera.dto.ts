import {
  CameraStatus,
  CameraSourceType,
  StreamProtocol,
  StreamStatus,
} from "../../common/constants/camera.constant";

import {
  PaginationMeta,
  PaginatedResult,
} from "../../common/types/pagination.type";

export type { PaginationMeta };
export type PaginatedResultDto<T> = PaginatedResult<T>;

// ── Camera DTOs ──────────────────────────────────────────────────────────────
export interface CreateCameraDto {
  siteId: string;
  zoneId?: string | null;
  name: string;
  code: string;
  sourceType?: CameraSourceType;
  streamUrl: string;
  status?: CameraStatus;
  location?: string;
  description?: string;
}

export interface UpdateCameraDto {
  zoneId?: string | null;
  name?: string;
  code?: string;
  sourceType?: CameraSourceType;
  streamUrl?: string;
  status?: CameraStatus;
  location?: string | null;
  description?: string | null;
}

export interface CameraQueryDto {
  page?: number;
  limit?: number;
  search?: string;
  siteId?: string;
  zoneId?: string;
  status?: CameraStatus;
  sourceType?: CameraSourceType;
  sortBy?: "name" | "code" | "createdAt" | "status";
  sortOrder?: "asc" | "desc";
}

// ── Camera Stream DTOs ───────────────────────────────────────────────────────
export interface CreateCameraStreamDto {
  cameraId: string;
  protocol?: StreamProtocol;
  streamUrl: string;
  resolution?: string;
  fps?: number;
  status?: StreamStatus;
}

export interface UpdateCameraStreamDto {
  protocol?: StreamProtocol;
  streamUrl?: string;
  resolution?: string;
  fps?: number;
  status?: StreamStatus;
}

// ── Camera Config DTOs ───────────────────────────────────────────────────────
export interface RoiPointDto {
  x: number;
  y: number;
}

export interface RoiPolygonItemDto {
  id?: string;
  name?: string;
  restrictedAreaId?: string | null;
  points: RoiPointDto[];
}

export interface UpdateCameraConfigDto {
  enabled?: boolean;
  captureFps?: number;
  resolution?: string;
  processingEnabled?: boolean;
  roiPolygon?: RoiPointDto[] | null;
  roiPolygons?: RoiPolygonItemDto[] | null;
  motionSensitivity?: number;
}

// ── Camera Health & Ping DTOs ────────────────────────────────────────────────
export interface CreateCameraHealthLogDto {
  cameraId: string;
  status: CameraStatus;
  latencyMs?: number | null;
  errorMessage?: string | null;
}

export interface CameraHealthLogQueryDto {
  page?: number;
  limit?: number;
  cameraId?: string;
  status?: CameraStatus;
  sortBy?: "checkedAt";
  sortOrder?: "asc" | "desc";
}

export interface CameraAuditLogQueryDto {
  page?: number;
  limit?: number;
}

export interface PingCameraResultDto {
  cameraId: string;
  status: CameraStatus;
  latencyMs: number | null;
  success: boolean;
  errorMessage?: string | null;
  checkedAt: string | Date;
}

export interface CameraCountsBySiteQueryDto {
  siteIds?: string[];
}

export interface CameraSiteCountDto {
  siteId: string;
  total: number;
  online: number;
  offline: number;
  error: number;
}

// ── Internal Machine-to-Machine Stream DTOs ─────────────────────────────────
export interface InternalActiveStreamsQueryDto {
  siteId?: string;
  status?: CameraStatus;
  includeDisabled?: boolean;
}

export interface InternalCameraLookupQueryDto {
  id?: string;
  code?: string;
}

export interface InternalCameraIdsQueryDto {
  siteId?: string;
  siteIds?: string[];
}

export interface InternalSiteCameraItemDto {
  id: string;
  siteId: string;
}

export interface InternalCameraStatusCountsQueryDto {
  siteId?: string;
  siteIds?: string[];
}

export interface InternalCameraConfigDto {
  enabled: boolean;
  captureFps: number;
  resolution: string;
  processingEnabled: boolean;
  roiPolygon: RoiPointDto[] | null;
  roiPolygons: RoiPolygonItemDto[] | null;
  motionSensitivity: number;
}

export interface InternalActiveCameraStreamDto {
  id: string;
  siteId: string;
  zoneId: string | null;
  name: string;
  code: string;
  sourceType: CameraSourceType | string;
  streamUrl: string;
  status: CameraStatus | string;
  config: InternalCameraConfigDto;
}
