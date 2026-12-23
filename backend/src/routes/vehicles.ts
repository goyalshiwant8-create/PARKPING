import crypto from 'node:crypto';
import type { Response } from 'express';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import QRCode from 'qrcode';
import type { AppConfig } from '../config.js';
import { toOwnerVehicle, type VehicleRow } from '../db.js';
import {
  createAuthMiddleware,
  type AuthenticatedRequest,
} from '../middleware/auth.js';
import { handleSinglePhotoUpload } from '../middleware/upload.js';
import {
  generateOpaqueToken,
  generatePublicTag,
  normalizePlate,
} from '../utils/crypto.js';
import {
  deleteVehiclePhotoFile,
  InvalidImageError,
  sanitizeAndSaveVehiclePhoto,
} from '../utils/image.js';
import {
  createVehicleSchema,
  parseFormBoolean,
  updateVehicleSchema,
} from '../utils/validate.js';
import { asyncHandler } from '../utils/asyncHandler.js';

export function insertVehicleRecord(
  db: DatabaseSync,
  input: {
    userId: string;
    plateNumber: string;
    vehicleType: VehicleRow['vehicle_type'];
    vehicleLabel: string;
    photoFilename: string | null;
    showOwnerFirstName: boolean;
    showFullPlate: boolean;
  }
): VehicleRow {
  const id = crypto.randomUUID();
  const qrToken = generateOpaqueToken(12);
  const publicTag = generatePublicTag();
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO vehicles (
      id, user_id, public_tag, qr_token, plate_number, vehicle_type,
      vehicle_label, photo_filename, show_owner_first_name, show_full_plate,
      is_active, paused_message, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)`
  ).run(
    id,
    input.userId,
    publicTag,
    qrToken,
    normalizePlate(input.plateNumber),
    input.vehicleType,
    input.vehicleLabel.trim(),
    input.photoFilename,
    input.showOwnerFirstName ? 1 : 0,
    input.showFullPlate ? 1 : 0,
    now,
    now
  );

  return db
    .prepare('SELECT * FROM vehicles WHERE id = ?')
    .get(id) as unknown as VehicleRow;
}

function getOwnedVehicle(
  db: DatabaseSync,
  vehicleId: string,
  userId: string
): VehicleRow | null {
  const row = db
    .prepare('SELECT * FROM vehicles WHERE id = ? AND user_id = ?')
    .get(vehicleId, userId) as VehicleRow | undefined;
  return row ?? null;
}

function resolveOrigin(rawOrigin: unknown, fallbackOrigin: string): string {
  if (typeof rawOrigin === 'string' && rawOrigin.trim()) {
    try {
      const url = new URL(rawOrigin.trim());
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        return url.origin;
      }
    } catch {
      // fall through to configured frontend origin
    }
  }
  return fallbackOrigin.replace(/\/$/, '');
}

export function createVehiclesRouter(db: DatabaseSync, config: AppConfig): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(db, config);

  router.use(requireAuth);

  router.get('/', (req: AuthenticatedRequest, res: Response) => {
    const rows = db
      .prepare('SELECT * FROM vehicles WHERE user_id = ? ORDER BY created_at DESC')
      .all(req.authUser!.id) as unknown as VehicleRow[];
    res.status(200).json({ vehicles: rows.map(toOwnerVehicle) });
  });

  router.post(
    '/',
    handleSinglePhotoUpload,
    asyncHandler<AuthenticatedRequest>(async (req, res) => {
      const body = req.body as Record<string, unknown>;
      const parsed = createVehicleSchema.safeParse({
        plateNumber: body.plateNumber,
        vehicleType: body.vehicleType || 'car',
        vehicleLabel: body.vehicleLabel,
        showOwnerFirstName: parseFormBoolean(body.showOwnerFirstName, false),
        showFullPlate: parseFormBoolean(body.showFullPlate, false),
      });

      if (!parsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Invalid vehicle details',
            details: parsed.error.flatten(),
          },
        });
        return;
      }

      let savedPhotoFilename: string | null = null;
      if (req.file?.buffer) {
        try {
          const saved = await sanitizeAndSaveVehiclePhoto(
            req.file.buffer,
            config.uploadDir
          );
          savedPhotoFilename = saved.filename;
        } catch (err) {
          if (err instanceof InvalidImageError) {
            res.status(400).json({
              error: { code: 'INVALID_IMAGE', message: err.message },
            });
            return;
          }
          throw err;
        }
      }

      try {
        const vehicleRow = insertVehicleRecord(db, {
          userId: req.authUser!.id,
          plateNumber: parsed.data.plateNumber,
          vehicleType: parsed.data.vehicleType,
          vehicleLabel: parsed.data.vehicleLabel,
          photoFilename: savedPhotoFilename,
          showOwnerFirstName: parsed.data.showOwnerFirstName,
          showFullPlate: parsed.data.showFullPlate,
        });
        res.status(201).json({ vehicle: toOwnerVehicle(vehicleRow) });
      } catch (err) {
        await deleteVehiclePhotoFile(config.uploadDir, savedPhotoFilename);
        throw err;
      }
    })
  );

  router.get('/:id', (req: AuthenticatedRequest, res: Response) => {
    const vehicle = getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
    if (!vehicle) {
      res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Vehicle not found' },
      });
      return;
    }
    res.status(200).json({ vehicle: toOwnerVehicle(vehicle) });
  });

  router.patch('/:id', (req: AuthenticatedRequest, res: Response) => {
    const existing = getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
    if (!existing) {
      res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Vehicle not found' },
      });
      return;
    }

    const parsed = updateVehicleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid vehicle update',
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    const d = parsed.data;
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE vehicles SET
        plate_number = ?, vehicle_type = ?, vehicle_label = ?,
        show_owner_first_name = ?, show_full_plate = ?,
        is_active = ?, paused_message = ?, updated_at = ?
      WHERE id = ? AND user_id = ?`
    ).run(
      d.plateNumber ? normalizePlate(d.plateNumber) : existing.plate_number,
      d.vehicleType ?? existing.vehicle_type,
      d.vehicleLabel?.trim() ?? existing.vehicle_label,
      d.showOwnerFirstName !== undefined
        ? d.showOwnerFirstName
          ? 1
          : 0
        : existing.show_owner_first_name,
      d.showFullPlate !== undefined
        ? d.showFullPlate
          ? 1
          : 0
        : existing.show_full_plate,
      d.isActive !== undefined ? (d.isActive ? 1 : 0) : existing.is_active,
      d.pausedMessage !== undefined ? d.pausedMessage : existing.paused_message,
      now,
      existing.id,
      req.authUser!.id
    );

    const updated = getOwnedVehicle(db, existing.id, req.authUser!.id)!;
    res.status(200).json({ vehicle: toOwnerVehicle(updated) });
  });

  router.post(
    '/:id/photo',
    handleSinglePhotoUpload,
    asyncHandler<AuthenticatedRequest>(async (req, res) => {
      const existing = getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
      if (!existing) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Vehicle not found' },
        });
        return;
      }

      if (!req.file?.buffer) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Photo file is required under form field "photo"',
          },
        });
        return;
      }

      let savedFilename: string;
      try {
        const saved = await sanitizeAndSaveVehiclePhoto(
          req.file.buffer,
          config.uploadDir
        );
        savedFilename = saved.filename;
      } catch (err) {
        if (err instanceof InvalidImageError) {
          res.status(400).json({
            error: { code: 'INVALID_IMAGE', message: err.message },
          });
          return;
        }
        throw err;
      }

      const now = new Date().toISOString();
      db.prepare(
        'UPDATE vehicles SET photo_filename = ?, updated_at = ? WHERE id = ? AND user_id = ?'
      ).run(savedFilename, now, existing.id, req.authUser!.id);

      await deleteVehiclePhotoFile(config.uploadDir, existing.photo_filename);
      const updated = getOwnedVehicle(db, existing.id, req.authUser!.id)!;
      res.status(200).json({ vehicle: toOwnerVehicle(updated) });
    })
  );

  router.delete(
    '/:id/photo',
    asyncHandler<AuthenticatedRequest>(async (req, res) => {
      const existing = getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
      if (!existing) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Vehicle not found' },
        });
        return;
      }

      const now = new Date().toISOString();
      db.prepare(
        'UPDATE vehicles SET photo_filename = NULL, updated_at = ? WHERE id = ? AND user_id = ?'
      ).run(now, existing.id, req.authUser!.id);
      await deleteVehiclePhotoFile(config.uploadDir, existing.photo_filename);

      const updated = getOwnedVehicle(db, existing.id, req.authUser!.id)!;
      res.status(200).json({ vehicle: toOwnerVehicle(updated) });
    })
  );

  router.post('/:id/regenerate-qr', (req: AuthenticatedRequest, res: Response) => {
    const existing = getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
    if (!existing) {
      res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Vehicle not found' },
      });
      return;
    }

    const newQrToken = generateOpaqueToken(12);
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE vehicles SET qr_token = ?, updated_at = ? WHERE id = ? AND user_id = ?'
    ).run(newQrToken, now, existing.id, req.authUser!.id);

    const updated = getOwnedVehicle(db, existing.id, req.authUser!.id)!;
    res.status(200).json({ vehicle: toOwnerVehicle(updated) });
  });

  router.delete(
    '/:id',
    asyncHandler<AuthenticatedRequest>(async (req, res) => {
      const existing = getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
      if (!existing) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Vehicle not found' },
        });
        return;
      }

      db.prepare('DELETE FROM vehicles WHERE id = ? AND user_id = ?').run(
        existing.id,
        req.authUser!.id
      );
      await deleteVehiclePhotoFile(config.uploadDir, existing.photo_filename);
      res.status(200).json({ ok: true });
    })
  );

  router.get(
    '/:id/qr',
    asyncHandler<AuthenticatedRequest>(async (req, res) => {
      const existing = getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
      if (!existing) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Vehicle not found' },
        });
        return;
      }

      const scanPath = `/v/${existing.qr_token}`;
      const origin = resolveOrigin(req.query.origin, config.frontendOrigin);
      const scanUrl = `${origin}${scanPath}`;

      const qrSvg = await QRCode.toString(scanUrl, {
        type: 'svg',
        margin: 2,
        errorCorrectionLevel: 'M',
      });

      if (req.query.format === 'svg') {
        res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
        res.status(200).send(qrSvg);
        return;
      }

      const qrDataUrl = await QRCode.toDataURL(scanUrl, {
        width: 512,
        margin: 2,
        errorCorrectionLevel: 'M',
      });

      res.status(200).json({
        scanUrl,
        scanPath,
        qrSvg,
        qrDataUrl,
      });
    })
  );

  return router;
}
