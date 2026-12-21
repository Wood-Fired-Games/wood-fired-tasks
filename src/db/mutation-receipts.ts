import { randomUUID } from 'node:crypto';
import type Database from './driver.js';

/** Ephemeral connection-local receipts; never part of the persisted schema. */
export interface MutationReceiptStore {
  initialize(): void;
  record(): string;
  contains(token: string): boolean;
  remove(tokens: Iterable<string>): void;
}

const stores = new WeakMap<Database.Database, MutationReceiptStore>();

export function getMutationReceiptStore(db: Database.Database): MutationReceiptStore {
  const existing = stores.get(db);
  if (existing) return existing;
  let initialized = false;
  const store: MutationReceiptStore = {
    initialize() {
      if (initialized) return;
      // Initialize before the managed BEGIN, so an outer rollback cannot drop
      // the table. Inserts themselves participate in every SQLite savepoint.
      db.exec('CREATE TEMP TABLE wft_mutation_receipts (token TEXT PRIMARY KEY) WITHOUT ROWID');
      initialized = true;
    },
    record() {
      const token = randomUUID();
      db.prepare('INSERT INTO temp.wft_mutation_receipts (token) VALUES (?)').run(token);
      return token;
    },
    contains(token) {
      return (
        db.prepare('SELECT 1 FROM temp.wft_mutation_receipts WHERE token = ?').get(token) !==
        undefined
      );
    },
    remove(tokens) {
      if (!db.open) return;
      const remove = db.prepare('DELETE FROM temp.wft_mutation_receipts WHERE token = ?');
      for (const token of tokens) remove.run(token);
    },
  };
  stores.set(db, store);
  return store;
}
