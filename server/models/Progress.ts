import mongoose, { Schema, Document, Types } from 'mongoose';

export interface IProgress extends Document {
  courseId: Types.ObjectId;
  studentId: Types.ObjectId;
  completedLessons: Types.ObjectId[];
  completionDate?: Date;
  isCompleted: boolean;
  progressPercentage: number;
}

const ProgressSchema = new Schema<IProgress>({
  courseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', required: true },
  studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  completedLessons: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Lesson' }],
  completionDate: { type: Date },
  isCompleted: { type: Boolean, default: false },
  progressPercentage: { type: Number, default: 0 },
});

// One progress document per student per course, so concurrent completion requests converge on a
// single row (with $addToSet) instead of racing to create duplicates.
ProgressSchema.index({ courseId: 1, studentId: 1 }, { unique: true });

const Progress = mongoose.model<IProgress>('Progress', ProgressSchema);
export default Progress;
