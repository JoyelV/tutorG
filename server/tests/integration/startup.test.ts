import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { afterEach, beforeEach, expect, inject, it, vi } from 'vitest';

let mongoose: typeof import('mongoose');
let connectDatabase: (uri: string) => Promise<void>;

// A fresh copy each time, as in a new process: a model builds its indexes only once.
beforeEach(async () => {
  vi.resetModules();
  mongoose = (await import('mongoose')).default as any;
  mongoose.deleteModel(/.*/);
  ({ connectDatabase } = await import('../../config/database'));
});
afterEach(() => mongoose.disconnect());

const database = (name: string) => inject('mongoUri').replace('/?', `/${name}?`);

it('refuses a standalone server, which has no transactions', async () => {
  const standalone = await MongoMemoryServer.create();
  try {
    await expect(connectDatabase(standalone.getUri())).rejects.toThrow('replica set');
  } finally {
    await mongoose.disconnect();
    await standalone.stop();
  }
});

it('is ready only once the unique indexes exist', async () => {
  await connectDatabase(database('startup-ok'));
  const indexes = await mongoose.connection.collection('orders').indexes();
  expect(indexes.filter((index) => index.unique)).toHaveLength(3);
});

it('refuses a database that already breaks a constraint', async () => {
  const client = await mongoose.mongo.MongoClient.connect(database('startup-broken'));
  const order = { studentId: 1, courseId: 1, holdsCourse: true };
  await client.db().collection('orders').insertMany([{ ...order }, { ...order }]);
  await client.close();
  await expect(connectDatabase(database('startup-broken'))).rejects.toThrow('E11000');
});
