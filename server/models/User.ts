import { Schema, model } from 'mongoose';
import { IUser } from '../entities/IUser';
import { hidePassword } from '../utils/hidePassword';

const UserSchema: Schema = new Schema({
  username: { type: String, required: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  password: { type: String, required: true },
  role: { type: String, default: 'user' },
  phone: { type: String },
  image: { type: String },
  address: { 
    line1: { type: String },
    line2: { type: String }
  },
  gender: { type: String },
  dob: { type: String },
  isBlocked: { type: Boolean, default: false },
  onlineStatus: { type: Boolean, default: false }, 
  loginCount: { type: Number, select: false }, // see openSession
}, hidePassword);

export default model<IUser>('User', UserSchema);