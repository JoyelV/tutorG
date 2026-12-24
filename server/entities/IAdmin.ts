import { Types } from "mongoose";

export interface Address {
  line1: string;
  line2: string;
}

export interface IAdmin {
  _id: Types.ObjectId;
  username: string;
  email: string;
  password: string;
  loginCount?: number;
  role?: string;
  phone?: string;
  image?: string | null;
  address?: Address;
  gender?: string;
  dob?: string;
}
