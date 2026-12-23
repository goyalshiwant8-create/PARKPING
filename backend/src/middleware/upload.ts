import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { MAX_PHOTO_BYTES } from '../utils/image.js';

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
