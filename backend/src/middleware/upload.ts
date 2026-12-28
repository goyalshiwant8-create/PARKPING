import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { MAX_CALL_RECORDING_BYTES } from '../utils/audio.js';
import { MAX_PHOTO_BYTES, MAX_PROOF_BYTES } from '../utils/image.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PHOTO_BYTES,
    files: 1,
  },
});

export function handleSinglePhotoUpload(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const contentType = req.headers['content-type'] ?? '';
  if (!contentType.includes('multipart/form-data')) {
    next();
    return;
  }

  upload.single('photo')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: {
            code: 'FILE_TOO_LARGE',
            message: 'Photo exceeds maximum allowed size of 5 MB',
          },
        });
        return;
      }
      res.status(400).json({
        error: {
          code: 'UPLOAD_ERROR',
          message: err.message,
        },
      });
      return;
    }

    res.status(400).json({
      error: {
        code: 'UPLOAD_ERROR',
        message: 'Failed to process uploaded file',
      },
    });
  });
}

const scanProofUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PROOF_BYTES,
    files: 1,
  },
});

/**
 * Parses optional `multipart/form-data` scan alert payloads with a `proof` image
 * field, alongside plain text fields. JSON requests pass through untouched.
 */
export function handleScanProofUpload(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const contentType = req.headers['content-type'] ?? '';
  if (!contentType.includes('multipart/form-data')) {
    next();
    return;
  }

  scanProofUpload.single('proof')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: {
            code: 'FILE_TOO_LARGE',
            message: 'Proof photo exceeds maximum allowed size of 500 KB',
          },
        });
        return;
      }
      res.status(400).json({
        error: {
          code: 'UPLOAD_ERROR',
          message: 'Could not read the attached proof photo',
        },
      });
      return;
    }

    res.status(400).json({
      error: {
        code: 'UPLOAD_ERROR',
        message: 'Could not read the attached proof photo',
      },
    });
  });
}

const callRecordingUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_CALL_RECORDING_BYTES,
    files: 1,
  },
});

/**
 * Parses `multipart/form-data` call recordings under the `recording` field.
 */
export function handleCallRecordingUpload(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const contentType = req.headers['content-type'] ?? '';
  if (!contentType.includes('multipart/form-data')) {
    next();
    return;
  }

  callRecordingUpload.single('recording')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: {
            code: 'FILE_TOO_LARGE',
            message: 'Call recording exceeds maximum allowed size of 2 MB',
          },
        });
        return;
      }
      res.status(400).json({
        error: {
          code: 'UPLOAD_ERROR',
          message: 'Could not read the uploaded call recording',
        },
      });
      return;
    }

    res.status(400).json({
      error: {
        code: 'UPLOAD_ERROR',
        message: 'Could not read the uploaded call recording',
      },
    });
  });
}
