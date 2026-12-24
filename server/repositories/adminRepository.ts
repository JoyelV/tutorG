import Admin from '../models/Admin';
import User from '../models/User';
import Course from '../models/Course';
import orderModel from '../models/Orders';
import Instructor from '../models/Instructor';
import { IAdmin } from '../entities/IAdmin';

export interface IAdminRepository {
  findUserById(userId: string): Promise<IAdmin | null>;
  updateUser(userId: string, updates: Partial<IAdmin>): Promise<IAdmin | null>;
  getOverallStats(): Promise<any>;
  getRevenueAnalytics(): Promise<any>;
  getCategoryDistribution(): Promise<any>;
  getTopCourses(): Promise<any>;
}

export const adminRepository: IAdminRepository = {
  async findUserById(userId) {
    return Admin.findById(userId);
  },

  async updateUser(userId, updates) {
    return Admin.findByIdAndUpdate(userId, updates, { new: true });
  },

  async getOverallStats() {
    const totalUsers = await User.countDocuments();
    const totalCourses = await Course.countDocuments();
    const totalInstructors = await Instructor.countDocuments();
    const orders = await orderModel.find({ status: 'completed' });
    // Adding decimals drifts by tiny fractions, so the sum is rounded back to whole paise.
    const totalRevenue = Math.round(orders.reduce((sum, order) => sum + order.amount, 0) * 100) / 100;

    return {
      totalUsers,
      totalCourses,
      totalInstructors,
      totalRevenue,
      totalOrders: orders.length
    };
  },

  async getRevenueAnalytics() {
    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);

    return await orderModel.aggregate([
      {
        $match: {
          status: 'completed',
          createdAt: { $gte: sixMonthsAgo }
        }
      },
      {
        $group: {
          _id: {
            year: { $year: "$createdAt" },
            month: { $month: "$createdAt" }
          },
          revenue: { $sum: "$amount" },
          count: { $sum: 1 }
        }
      },
      { $sort: { "_id.year": 1, "_id.month": 1 } }
    ]);
  },

  async getCategoryDistribution() {
    return await Course.aggregate([
      {
        $group: {
          _id: "$category",
          courseCount: { $sum: 1 },
          avgRating: { $avg: "$averageRating" }
        }
      },
      { $sort: { courseCount: -1 } }
    ]);
  },

  async getTopCourses() {
    return await orderModel.aggregate([
      { $match: { status: 'completed' } },
      {
        $group: {
          _id: "$courseId",
          salesCount: { $sum: 1 },
          totalRevenue: { $sum: "$amount" }
        }
      },
      { $sort: { salesCount: -1 } },
      { $limit: 5 },
      {
        $lookup: {
          from: "courses",
          localField: "_id",
          foreignField: "_id",
          as: "courseInfo"
        }
      },
      { $unwind: "$courseInfo" },
      {
        $project: {
          title: "$courseInfo.title",
          category: "$courseInfo.category",
          thumbnail: "$courseInfo.thumbnail",
          salesCount: 1,
          totalRevenue: 1
        }
      }
    ]);
  }
};
