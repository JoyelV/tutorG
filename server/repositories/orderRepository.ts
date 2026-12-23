import orderModel, { PAID } from "../models/Orders";

export class OrderRepository {
  async findOrdersByUserId(userId: string) {
    return await orderModel.find({ studentId: userId, ...PAID }).populate("courseId", "title thumbnail courseFee level");
  }

  async findEnrolledOrders(userId: string, page: number, limit: number, sortBy: string, sortDirection: string) {
    const skip = (page - 1) * limit;
    const sortOptions: any = {};
    sortOptions[sortBy] = sortDirection === 'asc' ? 1 : -1;

    return await orderModel.find({ studentId: userId, ...PAID })
      .populate('courseId', 'title')
      .populate('tutorId', 'username')
      .sort(sortOptions)
      .skip(skip)
      .limit(limit);
  }

  async countOrdersByUserId(userId: string) {
    return await orderModel.countDocuments({ studentId: userId, ...PAID });
  }

  async findOrders(page: number, limit: number) {
    return await orderModel
      .find(PAID)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("studentId", "username")
      .populate("tutorId", "username")
      .populate("courseId", "title category");
  }

  async countAllOrders() {
    return await orderModel.countDocuments(PAID);
  }

  async countTotalOrders() {
    return await orderModel.find(PAID);
  }

  async findOrderById(orderId: string) {
    return await orderModel
      .findById(orderId)
      .populate("studentId", "username email image")
      .populate("courseId", "title subtitle subCategory language thumbnail description")
      .populate("tutorId", "username email image");
  }

  async findOrdersBySessionId(sessionId: string, studentId: string) {
    return await orderModel
      .find({ sessionId, studentId, ...PAID })
      .populate("studentId", "username email image")
      .populate("courseId", "title subtitle subCategory language thumbnail description")
      .populate("tutorId", "username email image");
  }

  async getOrdersByStudentId(studentId: string) {
    return await orderModel
      .find({ studentId, ...PAID })
      .populate('tutorId', 'username image onlineStatus')
      .exec();
  }
}

