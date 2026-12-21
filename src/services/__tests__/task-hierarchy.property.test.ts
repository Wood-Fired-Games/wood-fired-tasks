import { describe, expect, it } from 'vitest';
import { fc } from '@fast-check/vitest';
import { initDatabase } from '../../db/database.js';
import { runMigrations } from '../../db/migrate.js';
import { eventBus } from '../../events/event-bus.js';
import { ProjectRepository } from '../../repositories/project.repository.js';
import { TaskRepository } from '../../repositories/task.repository.js';
import { BusinessError } from '../errors.js';
import { TaskService } from '../task.service.js';

describe('task hierarchy reparent invariant', () => {
  it('rejects descendant parents and accepts independent parents across generated trees', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 12 }), async (depth) => {
        // Each generated example owns its database and all subscriptions.
        const db = initDatabase(':memory:');
        let unsubscribe: (() => void) | undefined;
        try {
          await runMigrations(db);
          const projects = new ProjectRepository(db);
          const tasks = new TaskRepository(db);
          const service = new TaskService(tasks, projects);
          const project = projects.create({ name: 'Generated tree' });
          const create = (parentId: number | null) =>
            service.createTask({
              title: 'Generated node',
              project_id: project.id,
              parent_task_id: parentId,
              created_by: 'property-test',
            });
          const root = create(null);
          const destination = create(null);
          let descendant = root;
          for (let index = 0; index < depth; index++) descendant = create(descendant.id);
          const before = db.prepare('SELECT * FROM tasks ORDER BY id').all();
          const events: unknown[] = [];
          unsubscribe = eventBus.subscribe('task.updated', (event) => events.push(event));

          expect(() => service.updateTask(root.id, { parent_task_id: descendant.id })).toThrow(
            BusinessError,
          );
          expect(db.prepare('SELECT * FROM tasks ORDER BY id').all()).toEqual(before);
          expect(events).toEqual([]);

          expect(
            service.updateTask(root.id, { parent_task_id: destination.id }).parent_task_id,
          ).toBe(destination.id);
          expect(events).toHaveLength(1);
          expect(db.pragma('foreign_key_check')).toEqual([]);
        } finally {
          unsubscribe?.();
          db.close();
        }
      }),
      { numRuns: 10 },
    );
  });
});
