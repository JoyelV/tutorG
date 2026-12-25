import { v2 as cloudinary, UploadApiResponse } from 'cloudinary';
import multer from 'multer';
import { Request, Response, NextFunction } from 'express';
import { AppError } from '../utils/AppError';

// Configure Cloudinary
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

/** Only these image types may be uploaded. The client-supplied MIME is a cheap first gate only;
 * it is spoofable, so the real decision is made from the file's bytes (see {@link imageKind}). */
const ALLOWED_MIME: Record<string, true> = { 'image/jpeg': true, 'image/jpg': true, 'image/png': true };

/** Hard ceiling for an uploaded image, to bound memory, bandwidth and storage. */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * Buffer the upload in memory rather than streaming it straight to Cloudinary. Nothing touches the
 * disk, so a rejected or failed upload leaves no temporary file to clean up, and the bytes can be
 * inspected before we decide to store them. `files: 1` and the size limit bound the buffer.
 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME[file.mimetype]) {
      cb(null, true);
    } else {
      cb(new AppError(400, 'Only JPEG and PNG images are allowed') as unknown as null, false);
    }
  },
});

type ImageKind = 'jpeg' | 'png';

const startsWith = (buffer: Buffer, signature: number[]): boolean =>
  buffer.length >= signature.length && signature.every((byte, i) => buffer[i] === byte);

const endsWith = (buffer: Buffer, signature: number[]): boolean => {
  if (buffer.length < signature.length) return false;
  const offset = buffer.length - signature.length;
  return signature.every((byte, i) => buffer[offset + i] === byte);
};

// PNG: 8-byte signature and the mandatory IEND chunk that closes every valid PNG.
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_IEND = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
// JPEG: SOI marker at the start and EOI marker at the end.
const JPEG_SOI = [0xff, 0xd8, 0xff];
const JPEG_EOI = [0xff, 0xd9];

/**
 * Identify an image from its actual bytes, never the client-supplied MIME type or filename
 * extension (both of which the client controls and can spoof). A result is returned only when the
 * file carries both a valid header and a valid end-of-file marker, which rejects:
 *  - an executable, PDF or other non-image disguised with an image MIME/extension (no header);
 *  - a truncated or corrupt image whose trailing bytes are missing (no end marker).
 */
export const imageKind = (buffer: Buffer): ImageKind | null => {
  if (startsWith(buffer, PNG_SIGNATURE) && endsWith(buffer, PNG_IEND)) return 'png';
  if (startsWith(buffer, JPEG_SOI) && endsWith(buffer, JPEG_EOI)) return 'jpeg';
  return null;
};

/** Store the validated bytes in Cloudinary as a managed image. Rejects (never resolves) on any
 * Cloudinary error, so the caller can fail the request without persisting anything. */
const uploadBufferToCloudinary = (buffer: Buffer): Promise<UploadApiResponse> =>
  new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: 'uploads',
        // 'image', not 'raw': handled as a managed image, never served back as arbitrary bytes.
        resource_type: 'image',
        allowed_formats: ['jpg', 'png', 'jpeg'],
      },
      (error, result) => {
        if (error || !result) return reject(error ?? new AppError(400, 'The image could not be processed'));
        resolve(result);
      },
    );
    stream.on('error', reject);
    stream.end(buffer);
  });

/**
 * Accepts one image on `field`. Runs only after the route's own authentication and authorization
 * middleware, so the expensive multipart parse and Cloudinary upload are never reached by an
 * unauthenticated or unauthorized caller. Every failure becomes a clean 400 instead of a 500 or an
 * unhandled crash: a rejected or spoofed type, a truncated or corrupt image, a file over the size
 * limit, an unexpected field, a malformed multipart body, or a Cloudinary failure. Because the file
 * is held in memory and is uploaded only after it validates, a rejected or failed upload persists
 * nothing — no temporary file and no database record (the controller writes the user only after
 * this middleware sets `req.file.path`).
 */
export const uploadSingleImage = (field: string) =>
  (req: Request, res: Response, next: NextFunction): void => {
    upload.single(field)(req, res, (err: unknown) => {
      if (err) {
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
      }

      const file = req.file;
      if (!file || !file.buffer) {
        // No file was attached; let the controller return its own "No file uploaded" response.
        return next();
      }

      if (!imageKind(file.buffer)) {
        return next(new AppError(400, 'The file is not a valid JPEG or PNG image'));
      }

      uploadBufferToCloudinary(file.buffer)
        .then((result) => {
          // Mirror multer-storage-cloudinary: expose the hosted URL on req.file.path for the
          // controller, then drop the in-memory bytes.
          (req.file as unknown as { path: string }).path = result.secure_url ?? result.url;
          delete (req.file as unknown as { buffer?: Buffer }).buffer;
          next();
        })
        .catch(() => next(new AppError(400, 'The image could not be processed')));
    });
  };

export default upload;
