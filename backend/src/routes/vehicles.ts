import crypto from 'node:crypto';
import type { Response } from 'express';
import { Router } from 'express';
import QRCode from 'qrcode';
import type { AppConfig } from '../config.js';
import { toOwnerVehicle, type Database, type VehicleRow } from '../db.js';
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
  sanitizeVehiclePhoto,
} from '../utils/image.js';
import {
  createVehicleSchema,
  parseFormBoolean,
  saveParkingSpotSchema,
  updateVehicleSchema,
} from '../utils/validate.js';
import { asyncHandler } from '../utils/asyncHandler.js';

export async function insertVehicleRecord(
  db: Database,
  input: {
    userId: string;
    plateNumber: string;
    vehicleType: VehicleRow['vehicle_type'];
    vehicleLabel: string;
    photoFilename: string | null;
    photoDataUrl: string | null;
    showOwnerFirstName: boolean;
    showFullPlate: boolean;
  }
): Promise<VehicleRow> {
  const id = crypto.randomUUID();
  const qrToken = generateOpaqueToken(12);
  const publicTag = generatePublicTag();
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO vehicles (
      id, user_id, public_tag, qr_token, plate_number, vehicle_type,
      vehicle_label, photo_filename, photo_data_url, show_owner_first_name, show_full_plate,
      is_active, paused_message, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)`,
    id,
    input.userId,
    publicTag,
    qrToken,
    normalizePlate(input.plateNumber),
    input.vehicleType,
    input.vehicleLabel.trim(),
    input.photoFilename,
    input.photoDataUrl,
    input.showOwnerFirstName ? 1 : 0,
    input.showFullPlate ? 1 : 0,
    now,
    now
  );

  const row = await db.get<VehicleRow>('SELECT * FROM vehicles WHERE id = ?', id);
  if (!row) throw new Error('Could not load created vehicle');
  return row;
}

async function getOwnedVehicle(
  db: Database,
  vehicleId: string,
  userId: string
): Promise<VehicleRow | null> {
  const row = await db.get<VehicleRow>(
    'SELECT * FROM vehicles WHERE id = ? AND user_id = ?',
    vehicleId,
    userId
  );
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

export function createVehiclesRouter(db: Database, config: AppConfig): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(db, config);

  router.use(requireAuth);

  router.get(
    '/',
    asyncHandler<AuthenticatedRequest>(async (req, res: Response) => {
      const rows = await db.all<VehicleRow>(
        'SELECT * FROM vehicles WHERE user_id = ? ORDER BY created_at DESC',
        req.authUser!.id
      );
      res.status(200).json({ vehicles: rows.map(toOwnerVehicle) });
    })
  );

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
      let savedPhotoDataUrl: string | null = null;
      if (req.file?.buffer) {
        try {
          const photo = await sanitizeVehiclePhoto(req.file.buffer);
          savedPhotoFilename = photo.filename;
          savedPhotoDataUrl = photo.dataUrl;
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
        const vehicleRow = await insertVehicleRecord(db, {
          userId: req.authUser!.id,
          plateNumber: parsed.data.plateNumber,
          vehicleType: parsed.data.vehicleType,
          vehicleLabel: parsed.data.vehicleLabel,
          photoFilename: savedPhotoFilename,
          photoDataUrl: savedPhotoDataUrl,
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

  router.get(
    '/:id',
    asyncHandler<AuthenticatedRequest>(async (req, res) => {
      const vehicle = await getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
      if (!vehicle) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Vehicle not found' },
        });
        return;
      }
      res.status(200).json({ vehicle: toOwnerVehicle(vehicle) });
    })
  );

  router.patch(
    '/:id',
    asyncHandler<AuthenticatedRequest>(async (req, res) => {
      const existing = await getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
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
      await db.run(
        `UPDATE vehicles SET
          plate_number = ?, vehicle_type = ?, vehicle_label = ?,
          show_owner_first_name = ?, show_full_plate = ?,
          is_active = ?, paused_message = ?, updated_at = ?
        WHERE id = ? AND user_id = ?`,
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

      const updated = await getOwnedVehicle(db, existing.id, req.authUser!.id);
      if (!updated) throw new Error('Could not load updated vehicle');
      res.status(200).json({ vehicle: toOwnerVehicle(updated) });
    })
  );

  router.post(
    '/:id/photo',
    handleSinglePhotoUpload,
    asyncHandler<AuthenticatedRequest>(async (req, res) => {
      const existing = await getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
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
      let savedDataUrl: string;
      try {
        const photo = await sanitizeVehiclePhoto(req.file.buffer);
        savedFilename = photo.filename;
        savedDataUrl = photo.dataUrl;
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
      await db.run(
        'UPDATE vehicles SET photo_filename = ?, photo_data_url = ?, updated_at = ? WHERE id = ? AND user_id = ?',
        savedFilename,
        savedDataUrl,
        now,
        existing.id,
        req.authUser!.id
      );

      await deleteVehiclePhotoFile(config.uploadDir, existing.photo_filename);
      const updated = await getOwnedVehicle(db, existing.id, req.authUser!.id);
      if (!updated) throw new Error('Could not load updated vehicle');
      res.status(200).json({ vehicle: toOwnerVehicle(updated) });
    })
  );

  router.delete(
    '/:id/photo',
    asyncHandler<AuthenticatedRequest>(async (req, res) => {
      const existing = await getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
      if (!existing) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Vehicle not found' },
        });
        return;
      }

      const now = new Date().toISOString();
      await db.run(
        'UPDATE vehicles SET photo_filename = NULL, photo_data_url = NULL, updated_at = ? WHERE id = ? AND user_id = ?',
        now,
        existing.id,
        req.authUser!.id
      );
      await deleteVehiclePhotoFile(config.uploadDir, existing.photo_filename);

      const updated = await getOwnedVehicle(db, existing.id, req.authUser!.id);
      if (!updated) throw new Error('Could not load updated vehicle');
      res.status(200).json({ vehicle: toOwnerVehicle(updated) });
    })
  );

  router.post(
    '/:id/parking-spot',
    asyncHandler<AuthenticatedRequest>(async (req, res) => {
      const existing = await getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
      if (!existing) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Vehicle not found' },
        });
        return;
      }

      const parsed = saveParkingSpotSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Invalid parking spot',
            details: parsed.error.flatten(),
          },
        });
        return;
      }

      const note =
        typeof parsed.data.note === 'string' && parsed.data.note.length > 0
          ? parsed.data.note
          : null;
      const now = new Date().toISOString();
      await db.run(
        `UPDATE vehicles SET
          parked_lat = ?, parked_lng = ?, parked_note = ?, parked_at = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
        parsed.data.lat,
        parsed.data.lng,
        note,
        now,
        now,
        existing.id,
        req.authUser!.id
      );

      const updated = await getOwnedVehicle(db, existing.id, req.authUser!.id);
      if (!updated) throw new Error('Could not load updated vehicle');
      res.status(200).json({ vehicle: toOwnerVehicle(updated) });
    })
  );

  router.delete(
    '/:id/parking-spot',
    asyncHandler<AuthenticatedRequest>(async (req, res) => {
      const existing = await getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
      if (!existing) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Vehicle not found' },
        });
        return;
      }

      const now = new Date().toISOString();
      await db.run(
        `UPDATE vehicles SET
          parked_lat = NULL, parked_lng = NULL, parked_note = NULL, parked_at = NULL,
          updated_at = ?
         WHERE id = ? AND user_id = ?`,
        now,
        existing.id,
        req.authUser!.id
      );

      const updated = await getOwnedVehicle(db, existing.id, req.authUser!.id);
      if (!updated) throw new Error('Could not load updated vehicle');
      res.status(200).json({ vehicle: toOwnerVehicle(updated) });
    })
  );

  router.post(
    '/:id/regenerate-qr',
    asyncHandler<AuthenticatedRequest>(async (req, res) => {
      const existing = await getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
      if (!existing) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Vehicle not found' },
        });
        return;
      }

      const newQrToken = generateOpaqueToken(12);
      const now = new Date().toISOString();
      await db.run(
        'UPDATE vehicles SET qr_token = ?, updated_at = ? WHERE id = ? AND user_id = ?',
        newQrToken,
        now,
        existing.id,
        req.authUser!.id
      );

      const updated = await getOwnedVehicle(db, existing.id, req.authUser!.id);
      if (!updated) throw new Error('Could not load updated vehicle');
      res.status(200).json({ vehicle: toOwnerVehicle(updated) });
    })
  );

  router.delete(
    '/:id',
    asyncHandler<AuthenticatedRequest>(async (req, res) => {
      const existing = await getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
      if (!existing) {
        res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Vehicle not found' },
        });
        return;
      }

      await db.run(
        'DELETE FROM vehicles WHERE id = ? AND user_id = ?',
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
      const existing = await getOwnedVehicle(db, String(req.params.id), req.authUser!.id);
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
