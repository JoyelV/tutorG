import { Schema, model } from 'mongoose';
import { IAdmin } from '../entities/IAdmin';
import { hidePassword } from '../utils/hidePassword';

const adminSchema = new Schema<IAdmin>({
    username: { type: String, required: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true },
    role: { type: String, default: 'admin' },
    phone: { type: String },
    image: { type: String, default: null },
    address: {
        line1: { type: String },
        line2: { type: String },
    },
    gender: { type: String },
    dob: { type: Date },
    loginCount: { type: Number, select: false }, // see openSession
}, hidePassword);

export default model<IAdmin>('Admin', adminSchema);
