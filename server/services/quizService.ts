import { isValidObjectId } from 'mongoose';
import { QuizRepository } from '../repositories/quizRepository';
import { UserQuizResponseRepository } from '../repositories/quizResponseRepository';
import { AppError } from '../utils/AppError';

export class QuizService {
  private quizRepository: QuizRepository;
  private userQuizResponseRepository: UserQuizResponseRepository;

  constructor() {
    this.quizRepository = new QuizRepository();
    this.userQuizResponseRepository = new UserQuizResponseRepository();
  }

  async addQuiz(courseId: string, questions: any[]): Promise<any> {
    if (!Array.isArray(questions) || questions.length === 0) {
      return { status: 400, message: 'Quiz must contain at least one question.' };
    }

    for (const question of questions) {
      const { question: text, options, answer } = question;

      if (!text || !Array.isArray(options) || options.length !== 4 || !answer) {
        return { status: 400, message: 'Each question must have a text, 4 options, and an answer.' };
      }

      if (!options.includes(answer)) {
        return { status: 400, message: 'The answer must match one of the options.' };
      }
    }

    return this.quizRepository.addQuiz(courseId, questions);
  }

  async getQuizzesByCourse(courseId: string): Promise<any> {
    return this.quizRepository.getQuizzesByCourse(courseId);
  }

  async getQuizzesForStudent(courseId: string): Promise<any> {
    const { status, message } = await this.quizRepository.getQuizzesByCourse(courseId);
    if (!Array.isArray(message)) return { status, message };
    return {
      status,
      message: message.map((quiz) => {
        const { questions, ...rest } = quiz.toObject();
        return { ...rest, questions: questions.map(({ answer, ...question }: any) => question) };
      }),
    };
  }

  async getCourseIdOfQuiz(quizId: string): Promise<string> {
    const courseId = isValidObjectId(quizId) ? await this.quizRepository.findCourseId(quizId) : null;
    if (!courseId) throw new AppError(404, 'Quiz not found');
    return courseId;
  }

  async getQuizById(courseId: string, quizId: string): Promise<any> {
    return this.quizRepository.getQuizById(courseId, quizId);
  }

  async updateQuiz(courseId: string, quizId: string, questions: any[]): Promise<any> {
    return this.quizRepository.updateQuiz(courseId, quizId, questions);
  }

  async deleteQuiz(courseId: string, quizId: string): Promise<any> {
    return this.quizRepository.deleteQuiz(courseId, quizId);
  }

  /**
   * Scores a quiz attempt on the server against the stored answer key. The client sends only which
   * option it picked per question; the score, the key and the result are never taken from it.
   * Every answer must refer to a real question of THIS quiz, each question at most once, and the
   * chosen value must be one of that question's options — so fabricated, foreign, duplicated or
   * out-of-range answers are refused and can never inflate the score beyond the question count.
   */
  async submitQuiz(quizId: string, userId: string, answers: { questionId: string; answer: string }[]): Promise<any> {
    const quiz = await this.quizRepository.findById(quizId);
    if (!quiz) {
      throw new AppError(404, 'Quiz not found');
    }

    const questions = new Map<string, { answer: string; options: string[] }>(
      quiz.questions.map((question: any) => [String(question._id), question]),
    );

    const answered = new Set<string>();
    let score = 0;
    for (const { questionId, answer } of answers) {
      const id = String(questionId);
      const question = questions.get(id);
      if (!question) {
        throw new AppError(400, 'An answer refers to a question that is not part of this quiz');
      }
      if (answered.has(id)) {
        throw new AppError(400, 'A question was answered more than once');
      }
      answered.add(id);
      if (!question.options.includes(answer)) {
        throw new AppError(400, 'An answer is not one of the options for its question');
      }
      if (question.answer === answer) {
        score += 1;
      }
    }

    const result = await this.userQuizResponseRepository.recordAttempt(quizId, userId, answers, score);
    if (result === 'max') {
      return { status: 400, message: 'Maximum attempts exceeded for this quiz' };
    }
    return {
      status: 200,
      message: {
        score,
        totalQuestions: quiz.questions.length,
        correctAnswers: score,
        attempts: result.attempts,
        message: 'Quiz submitted successfully',
      },
    };
  }
}
