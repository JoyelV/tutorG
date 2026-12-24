import mongoose, { Schema } from 'mongoose';
import { randomBytes } from 'crypto';

/**
 * A certificate issued once a student has completed every lesson of a course they bought. The
 * name, course title and instructor are snapshotted at issuance, so a later edit to the course or
 * the student's profile cannot change a certificate that was already earned.
 *
 * `certificateId` is the public, unguessable handle used for verification. It is random, never
 * derived from the student, course or a sequence, so one certificate's id reveals nothing about
 * any other and cannot be guessed.
 */
export interface ICertificate {
  _id: mongoose.Types.ObjectId;
  certificateId: string;
  courseId: mongoose.Types.ObjectId;
  studentId: mongoose.Types.ObjectId;
  studentName: string;
  courseName: string;
  instructorName: string;
  issuedAt: Date;
}

const certificateSchema = new Schema<ICertificate>({
  certificateId: { type: String, required: true, unique: true },
  courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true },
  studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  studentName: { type: String, required: true },
  courseName: { type: String, required: true },
  instructorName: { type: String, required: true },
  issuedAt: { type: Date, default: Date.now },
});

// Exactly one certificate per student per course: issuance is idempotent and cannot be duplicated.
certificateSchema.index({ courseId: 1, studentId: 1 }, { unique: true });

/** A fresh, unpredictable public id. 16 random bytes = 128 bits, far beyond guessing. */
export const newCertificateId = (): string => randomBytes(16).toString('hex');

export default mongoose.model<ICertificate>('Certificate', certificateSchema);
