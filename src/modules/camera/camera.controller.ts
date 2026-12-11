import { Request, Response, NextFunction } from "express";
import { CameraService, cameraService } from "./camera.service";
import {
  CreateCameraDto,
  UpdateCameraDto,
  CameraQueryDto,
  CreateCameraStreamDto,
  UpdateCameraStreamDto,
  UpdateCameraConfigDto,
  CameraHealthLogQueryDto,
  CameraAuditLogQueryDto,
  CameraCountsBySiteQueryDto,
  InternalActiveStreamsQueryDto,
  InternalCameraLookupQueryDto,
  InternalCameraIdsQueryDto,
  InternalCameraStatusCountsQueryDto,
} from "./camera.dto";
import { CAMERA_INTERNAL_ACTORS } from "../../common/constants/camera.constant";

export class CameraController {
  private readonly service: CameraService;

  constructor(service?: CameraService) {
    this.service = service || cameraService;
  }

  // ── Camera Endpoints ───────────────────────────────────────────────────────
  createCamera = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body as CreateCameraDto;
      const result = await this.service.createCamera(body, req.user?.id, req.user);
      res.status(201).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  findCameraById = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const result = await this.service.findCameraById(id, req.user);
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  findAllCameras = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const query = req.query as unknown as CameraQueryDto;
      const result = await this.service.findAllCameras(query, req.user);
      res.json({
        success: true,
        data: result.data,
        meta: result.meta,
      });
    } catch (error) {
      next(error);
    }
  };

  updateCamera = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const body = req.body as UpdateCameraDto;
      const result = await this.service.updateCamera(id, body, req.user?.id, req.user);
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  deleteCamera = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const result = await this.service.deleteCamera(id, req.user?.id, req.user);
      res.json({
        success: true,
        message: "Xóa camera thành công",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  // ── Camera Config Endpoints ────────────────────────────────────────────────
  getCameraConfig = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const result = await this.service.getCameraConfig(id, req.user);
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  updateCameraConfig = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const { id } = req.params;
      const body = req.body as UpdateCameraConfigDto;
      const result = await this.service.updateCameraConfig(id, body, req.user?.id, req.user);
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  clearCameraConfig = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const { id } = req.params;
      const result = await this.service.clearCameraConfig(id, req.user?.id, req.user);
      res.json({
        success: true,
        message: "Đã xóa cấu hình riêng của camera",
        data: {
          cameraId: result.cameraId,
          deleted: result.deleted,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * SEC-32: Reset cấu hình camera về mặc định (POST /:id/config/reset)
   */
  resetCameraConfig = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const { id } = req.params;
      const result = await this.service.resetCameraConfig(id, req.user?.id, req.user);
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  // ── Camera Stream Endpoints ────────────────────────────────────────────────
  getCameraStreams = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const { id } = req.params;
      const result = await this.service.findStreamsByCameraId(id, req.user);
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  createCameraStream = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const { id } = req.params;
      const body = req.body as Omit<CreateCameraStreamDto, "cameraId">;
      const result = await this.service.createCameraStream(
        id,
        body,
        req.user?.id,
        req.user,
      );
      res.status(201).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  createCameraStreamDirect = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const body = req.body as CreateCameraStreamDto;
      const result = await this.service.createCameraStream(
        body.cameraId,
        body,
        req.user?.id,
        req.user,
      );
      res.status(201).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  findCameraStreamById = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const { id } = req.params;
      const result = await this.service.findCameraStreamById(id, req.user);
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  updateCameraStream = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const { id } = req.params;
      const body = req.body as UpdateCameraStreamDto;
      const result = await this.service.updateCameraStream(
        id,
        body,
        req.user?.id,
        req.user,
      );
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  deleteCameraStream = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const { id } = req.params;
      const result = await this.service.deleteCameraStream(
        id,
        req.user?.id,
        req.user,
      );
      res.json({
        success: true,
        message: "Xóa luồng stream camera thành công",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  // ── Health Probe & Ping Endpoints ──────────────────────────────────────────
  pingCamera = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const result = await this.service.pingCamera(id, req.user);
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  getCameraHealthLogs = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const { id } = req.params;
      const query = req.query as unknown as CameraHealthLogQueryDto;
      const result = await this.service.findHealthLogs(
        {
          ...query,
          cameraId: id,
        },
        req.user,
      );
      res.json({
        success: true,
        data: result.data,
        meta: result.meta,
      });
    } catch (error) {
      next(error);
    }
  };

  getCameraAuditLogs = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const { id } = req.params;
      const query = req.query as unknown as CameraAuditLogQueryDto;
      const result = await this.service.findAuditLogs(id, query, req.user);
      res.json({
        success: true,
        data: result.data,
        meta: result.meta,
      });
    } catch (error) {
      next(error);
    }
  };

  getStatusCounts = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const siteId = req.query.siteId as string | undefined;
      const includeBreakdown =
        (req.query.includeBreakdown as unknown) === true ||
        req.query.includeBreakdown === "true";
      const result = await this.service.getStatusCounts(
        siteId,
        req.user,
        includeBreakdown,
      );
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  getCountsBySite = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const query = req.query as unknown as CameraCountsBySiteQueryDto;
      const result = await this.service.getCountsBySite(
        query.siteIds,
        req.user,
      );
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  // ── Internal Machine-to-Machine Endpoints ──────────────────────────────────
  getInternalActiveStreams = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const query = req.query as unknown as InternalActiveStreamsQueryDto;
      const result = await this.service.findInternalActiveStreams(query);
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  lookupInternalCamera = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const query = req.query as unknown as InternalCameraLookupQueryDto;
      const result = await this.service.lookupInternalCamera(query);
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  getInternalCameraIds = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const query = req.query as unknown as InternalCameraIdsQueryDto;
      const result = await this.service.findInternalCameraIds(query);
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  getInternalStatusCounts = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const query = req.query as unknown as InternalCameraStatusCountsQueryDto;
      const result = await this.service.getInternalStatusCounts(query);
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  handleInternalSiteDeleted = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const result = await this.service.handleSiteDeleted(
        req.body,
        CAMERA_INTERNAL_ACTORS.SITE_SERVICE_M2M,
      );
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };

  handleInternalZoneDeleted = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const result = await this.service.handleZoneDeleted(
        req.body,
        CAMERA_INTERNAL_ACTORS.SITE_SERVICE_M2M,
      );
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  };
}

export const cameraController = new CameraController();
