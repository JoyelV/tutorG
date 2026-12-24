import { MongoMemoryReplSet } from 'mongodb-memory-server-core';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext { mongoUri: string }
}

/** Three real mongod processes: transactions, majority writes and failover behave as in production. */
export default async (project: TestProject) => {
  const args = [
    '--setParameter', 'enableTestCommands=1', // lets tests make the server itself fail
    '--setParameter', 'transactionLifetimeLimitSeconds=5', // default 60: frees a dead server's locks
  ];
  const replicaSet = await MongoMemoryReplSet.create({
    instanceOpts: [{ args }, { args }, { args }],
    replSet: { count: 3, storageEngine: 'wiredTiger', configSettings: { electionTimeoutMillis: 2000 } },
  });
  project.provide('mongoUri', replicaSet.getUri());
  return async () => { await replicaSet.stop(); };
};
