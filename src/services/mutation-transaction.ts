import type { IMutationRepository } from '../repositories/interfaces.js';
import { eventBus } from '../events/event-bus.js';
import { BusinessError } from './errors.js';

// Synchronous scopes only. A connection is owned from BEGIN through COMMIT;
// nested service calls share the outer event buffer and use SQL savepoints.
const ownedConnections = new Set<object>();

export function runMutationTransaction<T>(repository: IMutationRepository, work: () => T): T {
  if (work.constructor.name === 'AsyncFunction') {
    throw new BusinessError('Mutation transaction callbacks must be synchronous');
  }
  const key = repository.transactionKey;
  const nested = ownedConnections.has(key);
  if ((repository.inTransaction && !nested) || (!nested && ownedConnections.size > 0)) {
    throw new BusinessError('Task mutations require a managed outer transaction');
  }
  return eventBus.runInTransaction(() => {
    if (!nested) ownedConnections.add(key);
    try {
      return repository.runInTransaction(() => {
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
  });
}
