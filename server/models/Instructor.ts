import { Schema, model } from 'mongoose';
import { IInstructor } from '../entities/IInstructor';
import { hidePassword } from '../utils/hidePassword';

const instructorSchema = new Schema<IInstructor>({
    username: { type: String, required: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    loginCount: { type: Number, select: false }, // see openSession
    password: { type: String, required: true },
    role: { type: String, default: 'instructor' },
    phone: { type: String },
    image: { type: String },
    address: {
        line1: { type: String },
        line2: { type: String },
    },
    gender: { type: String },
    dob: { type: String },
    bio: { type: String },
    about:{type:String},
    headline: { type: String },
    areasOfExpertise: { type: String },
    highestQualification: { type: String },
    isBlocked: { type: Boolean, default: false },
    earnings: { type: Number, default: 0 },
    totalWithdrawals: { type: Number, default: 0 },
    currentBalance: { type: Number, default: 0 },
    onlineStatus: { type: Boolean, default: false }, 
    transactions: [
        {
            date: { type: Date, required: true },
            method: { type: String, required: true },  
            status: { type: String, required: true },  
            amount: { type: Number, required: true },
        },
    ],
    averageRating: { type: Number, default: 0 }, 
    numberOfRatings: { type: Number, default: 0 },
    website: { type: String, required: true },  
    facebook: { type: String, required: true },  
    twitter: { type: String, required: true },  
    linkedin: { type: String, required: true },  
    instagram: { type: String, required: true },  
    github:{type:String,required:true},
}, hidePassword);

export default model<IInstructor>('Instructor', instructorSchema);
