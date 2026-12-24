import { adminRepository } from "../repositories/adminRepository";
import { IAdmin } from "../entities/IAdmin";

/* =========================
   PROFILE SERVICES
========================= */

export const getUserProfileService = async (
  userId: string
): Promise<IAdmin> => {
  const user = await adminRepository.findUserById(userId);
  if (!user) {
    throw new Error("User not found");
  }
  return user;
};

export const updateUserProfile = async (
  userId: string,
  userData: Partial<IAdmin>
): Promise<IAdmin | null> => {
  const updatedUser = await adminRepository.updateUser(userId, userData);
  if (!updatedUser) {
    throw new Error("User not found");
  }
  return updatedUser;
};

/* =========================
   UPDATE PROFILE IMAGE
========================= */

export const uploadUserImage = async (
  userId: string,
  imageUrl: string
): Promise<IAdmin | null> => {
  const user = await adminRepository.updateUser(userId, {
    image: imageUrl,
  });

  if (!user) {
    throw new Error("User not found");
  }

  return user;
};

/* =========================
   ANALYTICS SERVICES
========================= */

export const getDashboardData = async (): Promise<any> => {
  return await adminRepository.getOverallStats();
};

export const getRevenueData = async (): Promise<any> => {
  return await adminRepository.getRevenueAnalytics();
};

export const getCategoryData = async (): Promise<any> => {
  return await adminRepository.getCategoryDistribution();
};

export const getTopSellingCourses = async (): Promise<any> => {
  return await adminRepository.getTopCourses();
};
