import { Types } from "mongoose";

export interface Address {
  line1: string;
  line2: string;
}

export interface Transaction {
  date: Date;
  method: string;
  status: string;
  amount: number;
}

export interface IInstructor {
  _id: Types.ObjectId;
  username: string;
  email: string;
  password: string;
  loginCount?: number;
  role?: string;
  phone?: string;
  image?: string;
  address?: Address;
  gender?: string;
  dob?: string;
  bio?: string;
  about?: string;
  headline?: string;
  areasOfExpertise?: string;
  highestQualification?: string;
  isBlocked: boolean;
  earnings: number;
  totalWithdrawals: number;
  currentBalance: number;
  onlineStatus: boolean;
  transactions?: Transaction[];
  averageRating: number;
  numberOfRatings: number;
  website?: string;
  facebook?: string;
  twitter?: string;
  linkedin?: string;
  instagram?: string;
  github?: string;
}
