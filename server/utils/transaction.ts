import mongoose, { ClientSession } from 'mongoose';

/**
 * Runs `work` as one MongoDB transaction: all of its writes happen, or none do.
 *
 * The driver runs `work` again when it conflicts with another transaction, so it must do nothing
 * outside the database. Every query in it must use `tx`, one at a time.
 */
export const inTransaction = <T>(work: (tx: ClientSession) => Promise<T>): Promise<T> =>
  mongoose.connection.transaction(work, {
    readConcern: { level: 'snapshot' },
    writeConcern: { w: 'majority' }, // survives the loss of the primary
  }) as Promise<T>;

export const isDuplicateKey = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 11000;
