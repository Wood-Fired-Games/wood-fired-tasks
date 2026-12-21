import type { IMutationRepository } from '../repositories/interfaces.js';
import { eventBus } from '../events/event-bus.js';
import { BusinessError } from './errors.js';

// Synchronous scopes only. A connection is owned from BEGIN through COMMIT;
// nested service calls share the outer event buffer and use SQL savepoints.
const ownedConnections = new Map<object, Set<string>>();

/** Other emitters retain standalone semantics and reject unsupported batches. */
export function assertStandaloneMutation(inTransaction: boolean): void {
  if (inTransaction || eventBus.inTransaction) {
    throw new BusinessError('This mutation does not support composed transaction scopes');
  }
}

export function runMutationTransaction<T>(repository: IMutationRepository, work: () => T): T {
  if (work.constructor.name === 'AsyncFunction') {
    throw new BusinessError('Mutation transaction callbacks must be synchronous');
  }
  const key = repository.transactionKey;
  const outerReceipts = ownedConnections.get(key);
  const nested = outerReceipts !== undefined;
  if (
    (repository.inTransaction && !nested) ||
    (!nested && (ownedConnections.size > 0 || eventBus.inTransaction))
  ) {
    throw new BusinessError('Task mutations require a managed outer transaction');
  }
  const store = repository.mutationReceipts;
  if (!nested) store.initialize();
  const receipts = outerReceipts ?? new Set<string>();
  let receipt: string | undefined;
  try {
    return eventBus.runInTransaction(
      () => {
        if (!nested) ownedConnections.set(key, receipts);
        try {
          return repository.runInTransaction(() => {
            receipt = store.record();
            receipts.add(receipt);
            const result = work();
            if (
              result !== null &&
              (typeof result === 'object' || typeof result === 'function') &&
              'then' in result &&
              typeof result.then === 'function'
            ) {
              throw new BusinessError('Mutation transaction callbacks must be synchronous');
            }
            return result;
          });
        } finally {
          if (!nested) ownedConnections.delete(key);
        }
      },
      () => receipt !== undefined && store.contains(receipt),
    );
  } finally {
    // Remove only this outer scope's receipts: a subscriber may synchronously
    // start another committed transaction while our event buffer is flushing.
    if (!nested) {
      try {
        store.remove(receipts);
      } catch (error) {
        // Cleanup cannot turn an already committed write into a false refusal,
        // or mask the original error when the database rolled back.
        console.error('Unable to clean mutation receipts:', error);
      }
    }
  }
}
