import { v2 as cloudinary } from 'cloudinary';
import { CloudinaryStorage } from 'multer-storage-cloudinary';
import multer from 'multer';
import { Request, Response, NextFunction } from 'express';
import { AppError } from '../utils/AppError';

// Configure Cloudinary
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

// Extend the Params type to include 'folder'
interface ExtendedParams {
  folder: string;
  allowed_formats?: string[];
}

/** Only these image types may be uploaded. Checked locally by MIME before anything is streamed
 * out, so a disallowed or disguised file never reaches Cloudinary. */
const ALLOWED_MIME: Record<string, true> = { 'image/jpeg': true, 'image/jpg': true, 'image/png': true };

/** Hard ceiling for an uploaded image, to bound memory, bandwidth and storage. */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const storage = new CloudinaryStorage({
  cloudinary,
  params: {
    folder: 'uploads',
    allowed_formats: ['jpg', 'png', 'jpeg'],
    // 'image', not 'raw': the upload is handled as a managed image (validated and normalised by
    // Cloudinary), never stored and served back as arbitrary raw bytes.
    resource_type: 'image',
  } as ExtendedParams,
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME[file.mimetype]) {
      cb(null, true);
    } else {
      cb(new AppError(400, 'Only JPEG and PNG images are allowed') as unknown as null, false);
    }
  },
});

/**
 * Accepts one image on `field`, turning every upload failure into a clean 400 instead of a 500 or
 * an unhandled crash: a rejected type, a file over the size limit, or a malformed multipart body.
 */
export const uploadSingleImage = (field: string) =>
  (req: Request, res: Response, next: NextFunction): void => {
    upload.single(field)(req, res, (err: unknown) => {
      if (!err) return next();
      if (err instanceof AppError) return next(err);
      if (err instanceof multer.MulterError) {
        const message = err.code === 'LIMIT_FILE_SIZE'
          ? 'The image must be 5 MB or smaller'
          : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE'
            ? 'Only a single image may be uploaded'
            : 'Invalid file upload';
        return next(new AppError(400, message));
      }
      // A malformed multipart body (bad boundary, truncated stream) or a storage error.
      return next(new AppError(400, 'The file could not be read'));
    });
  };

export default upload;
