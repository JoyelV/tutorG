import mongoose from 'mongoose';
import { logger } from '../../../utils/logger';
import { deliver } from './delivery';

logger.silent = true; // it would write to logs/

/**
 * A second server process that receives one webhook and then hangs just before or just after the
 * commit, so that the test can kill it there.
 */
const [uri, when, payload] = process.argv.slice(2);

const hang = () => { process.send!('hanging'); return new Promise<never>(() => undefined); };
const session = (mongoose.mongo as any).ClientSession.prototype;
const commit = session.commitTransaction;
session.commitTransaction = async function (...args: unknown[]) {
  if (when === 'after commit') await commit.apply(this, args);
  return hang();
};

mongoose.connect(uri).then(() => deliver(payload)).catch((error) => { console.error(error); process.exit(1); });
