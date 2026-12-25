import { Schema, model } from 'mongoose';

const ratingSchema = new Schema({
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true }, 
    instructorId: { type: Schema.Types.ObjectId, ref: 'Instructor', required: true }, 
    rating: { type: Number, required: true, min: 1, max: 5 }, 
    comment: { type: String }, 
    createdAt: { type: Date, default: Date.now },
});

// One rating per (student, instructor). Enforced at the database so concurrent submissions cannot
// each insert a row and inflate the average (M-2); the service's pre-check handles the common case.
ratingSchema.index({ userId: 1, instructorId: 1 }, { unique: true });

export default model('Rating', ratingSchema);
