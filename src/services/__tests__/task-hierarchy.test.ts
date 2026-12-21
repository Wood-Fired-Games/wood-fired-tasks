import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Database from '../../db/driver.js';
import { initDatabase } from '../../db/database.js';
import { runMigrations } from '../../db/migrate.js';
import { eventBus } from '../../events/event-bus.js';
import { ProjectRepository } from '../../repositories/project.repository.js';
import { TaskRepository } from '../../repositories/task.repository.js';
import { DependencyRepository } from '../../repositories/dependency.repository.js';
import { WsjfHistoryRepository } from '../../repositories/wsjf-history.repository.js';
import { TaskService } from '../task.service.js';
import { DependencyService } from '../dependency.service.js';
import { BusinessError } from '../errors.js';
import { MAX_TASK_HIERARCHY_DEPTH, MAX_TASK_DELETE_NODES } from '../task-hierarchy.js';
import { createReparentFixture } from './task-hierarchy.fixtures.js';

describe('task hierarchy invariants (WFT 3034)', () => {
  let db: Database.Database;
  let tasks: TaskRepository;
  let history: WsjfHistoryRepository;
  let service: TaskService;
  let projectId: number;
  let otherProjectId: number;
  const unsubscribe: Array<() => void> = [];

  beforeEach(async () => {
    db = initDatabase(':memory:');
    await runMigrations(db);
    const projects = new ProjectRepository(db);
    tasks = new TaskRepository(db);
    history = new WsjfHistoryRepository(db);
    const dependencies = new DependencyService(new DependencyRepository(db), tasks, projects);
    service = new TaskService(tasks, projects, db, history, dependencies);
    projectId = projects.create({ name: 'Hierarchy' }).id;
    otherProjectId = projects.create({ name: 'Other project' }).id;
  });

  afterEach(() => {
    for (const stop of unsubscribe.splice(0)) stop();
    vi.restoreAllMocks();
    db.close();
  });

  function create(title: string, parentId?: number, taskProjectId = projectId) {
    return service.createTask({
      title,
      project_id: taskProjectId,
      created_by: 'hierarchy-test',
      ...(parentId === undefined ? {} : { parent_task_id: parentId }),
    });
  }

  function snapshot() {
    return ['tasks', 'task_tags', 'task_comments', 'task_dependencies', 'wsjf_score_history'].map(
      (table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
    );
  }

  function captureChanges() {
    const received: unknown[] = [];
    for (const name of [
      'task.created',
      'task.updated',
      'task.status_changed',
      'task.deleted',
    ] as const) {
      unsubscribe.push(eventBus.subscribe(name, (event) => received.push(event)));
    }
    return received;
  }

  function expectAtomicRefusal(
    work: () => unknown,
    error: string | typeof BusinessError = BusinessError,
  ) {
    const before = snapshot();
    const events = captureChanges();
    expect(work).toThrow(error);
    expect(snapshot()).toEqual(before);
    expect(events).toEqual([]);
  }

  it.each(['missing', 'self', 'descendant', 'foreign'] as const)(
    'rejects %s reparenting before fields, tags, edges or scores change',
    (kind) => {
      const fixture = createReparentFixture(service, projectId);
      const foreign = create('Foreign', undefined, otherProjectId);
      const blocker = create('Blocker');
      const parentId = {
        missing: 999_999,
        self: fixture.child.id,
        descendant: fixture.descendant.id,
        foreign: foreign.id,
      }[kind];
      expectAtomicRefusal(() =>
        service.updateTask(fixture.child.id, {
          parent_task_id: parentId,
          title: 'Must not persist',
          tags: ['must-not-persist'],
          status: 'blocked',
          blocked_by: [blocker.id],
          estimated_minutes: 120,
        }),
      );
    },
  );

  it('valid reparent fixture preserves retained descendants and unrelated data', () => {
    const fixture = createReparentFixture(service, projectId);
    const oldParentBefore = service.getTask(fixture.oldParent.id);
    const descendantBefore = service.getTask(fixture.descendant.id);
    const events = captureChanges();
    const result = service.updateTask(fixture.child.id, fixture.validPatch);
    expect(result.parent_task_id).toBe(fixture.destination.id);
    expect(result.project_id).toBe(projectId);
    expect(service.getTask(fixture.descendant.id)).toEqual(descendantBefore);
    expect(service.getTask(fixture.oldParent.id)).toEqual(oldParentBefore);
    expect(events).toHaveLength(1);
  });

  it('rejected reparent fixture is atomic', () => {
    const fixture = createReparentFixture(service, projectId);
    expectAtomicRefusal(() => service.updateTask(fixture.child.id, fixture.rejectedPatch));
  });

  it('retains an omitted parent, clears explicit null, and preserves unknown-field handling', () => {
    const fixture = createReparentFixture(service, projectId);
    const retained = service.updateTask(fixture.child.id, {
      title: 'Renamed',
      project_id: otherProjectId,
      unknown_field: 'ignored as before',
    });
    expect(retained.parent_task_id).toBe(fixture.oldParent.id);
    expect(retained.project_id).toBe(projectId);
    const cleared = service.updateTask(fixture.child.id, { parent_task_id: null });
    expect(cleared.parent_task_id).toBeNull();
    expect(service.getTask(fixture.descendant.id).parent_task_id).toBe(fixture.child.id);
  });

  it.each(['missing', 'foreign', 'cycle', 'dangling'] as const)(
    'rejects creation against a %s parent path without inserting anything',
    (kind) => {
      const parent = create('Parent');
      const second = create('Second');
      const foreign = create('Foreign', undefined, otherProjectId);
      if (kind === 'cycle') {
        db.prepare('UPDATE tasks SET parent_task_id = ? WHERE id = ?').run(second.id, parent.id);
        db.prepare('UPDATE tasks SET parent_task_id = ? WHERE id = ?').run(parent.id, second.id);
      }
      if (kind === 'dangling') {
        // Legacy fixture only: the connection is a newly migrated in-memory DB.
        db.pragma('foreign_keys = OFF');
        db.prepare('UPDATE tasks SET parent_task_id = 999999 WHERE id = ?').run(parent.id);
        db.pragma('foreign_keys = ON');
      }
      const parentId = kind === 'missing' ? 999_999 : kind === 'foreign' ? foreign.id : parent.id;
      expectAtomicRefusal(() => create('Rejected child', parentId));
    },
  );

  it('validates retained children beyond both public pagination boundaries', () => {
    const parent = create('Parent');
    db.transaction(() => {
      for (let index = 0; index < 501; index++) {
        db.prepare(
          'INSERT INTO tasks (title, project_id, parent_task_id, created_by) VALUES (?, ?, ?, ?)',
        ).run(`Child ${index}`, projectId, parent.id, 'fixture');
      }
    })();
    // A valid large family remains editable, even though listChildren defaults to 50.
    expect(service.updateTask(parent.id, { title: 'Valid large family' }).title).toBe(
      'Valid large family',
    );
    const last = db.prepare('SELECT MAX(id) AS id FROM tasks').get() as { id: number };
    db.prepare('UPDATE tasks SET project_id = ? WHERE id = ?').run(otherProjectId, last.id);
    expectAtomicRefusal(() =>
      service.updateTask(parent.id, { title: 'Rejected', parent_task_id: null }),
    );
  });

  it('bounds ancestor traversal and preserves a legacy path beyond the limit', () => {
    let parentId: number | undefined;
    db.transaction(() => {
      for (let index = 0; index <= MAX_TASK_HIERARCHY_DEPTH + 1; index++) {
        const result = db
          .prepare(
            'INSERT INTO tasks (title, project_id, parent_task_id, created_by) VALUES (?, ?, ?, ?)',
          )
          .run('Legacy chain', projectId, parentId ?? null, 'fixture');
        parentId = Number(result.lastInsertRowid);
      }
    })();
    expectAtomicRefusal(() => create('Too deep', parentId));
    if (parentId === undefined) throw new Error('Missing legacy chain fixture');
    const leafId = parentId;
    expectAtomicRefusal(() => service.updateTask(leafId, { title: 'Too deep edit' }));
  });

  it('accepts create, edit and deletion at the hierarchy depth boundary', () => {
    const root = create('Boundary root');
    let parentId = root.id;
    db.transaction(() => {
      for (let depth = 1; depth < MAX_TASK_HIERARCHY_DEPTH; depth++) {
        const result = db
          .prepare(
            'INSERT INTO tasks (title, project_id, parent_task_id, created_by) VALUES (?, ?, ?, ?)',
          )
          .run('Boundary ancestor', projectId, parentId, 'fixture');
        parentId = Number(result.lastInsertRowid);
      }
    })();
    const leaf = create('Boundary leaf', parentId);
    expect(service.updateTask(leaf.id, { title: 'Boundary edit' }).title).toBe('Boundary edit');
    service.deleteTask(root.id);
    expect(tasks.count()).toBe(0);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it.each(['self', 'cycle', 'foreign-descendant', 'deep', 'wide'] as const)(
    'safely refuses deletion of a %s legacy tree',
    (kind) => {
      const root = create('Root');
      const child = create('Child', root.id);
      if (kind === 'self') {
        db.prepare('UPDATE tasks SET parent_task_id = id WHERE id = ?').run(root.id);
      } else if (kind === 'cycle') {
        db.prepare('UPDATE tasks SET parent_task_id = ? WHERE id = ?').run(child.id, root.id);
      } else if (kind === 'foreign-descendant') {
        const grandchild = create('Grandchild', child.id);
        db.prepare('UPDATE tasks SET project_id = ? WHERE id = ?').run(
          otherProjectId,
          grandchild.id,
        );
      } else {
        db.transaction(() => {
          let parentId = child.id;
          const count = kind === 'deep' ? MAX_TASK_HIERARCHY_DEPTH : MAX_TASK_DELETE_NODES;
          for (let index = 0; index < count; index++) {
            const result = db
              .prepare(
                'INSERT INTO tasks (title, project_id, parent_task_id, created_by) VALUES (?, ?, ?, ?)',
              )
              .run('Legacy descendant', projectId, parentId, 'fixture');
            if (kind === 'deep') parentId = Number(result.lastInsertRowid);
          }
        })();
      }
      expectAtomicRefusal(() => service.deleteTask(root.id));
    },
  );

  it('deletes a valid tree, preserves an unrelated tree, and publishes only after commit', () => {
    const fixture = createReparentFixture(service, projectId);
    const unrelatedBefore = service.getTask(fixture.destination.id);
    const observed: unknown[] = [];
    unsubscribe.push(
      eventBus.subscribe('task.deleted', (event) => {
        observed.push({
          event,
          inTransaction: db.inTransaction,
          row: tasks.findById(event.data.id),
        });
      }),
    );
    service.deleteTask(fixture.oldParent.id);
    expect(tasks.findById(fixture.child.id)).toBeNull();
    expect(tasks.findById(fixture.descendant.id)).toBeNull();
    expect(service.getTask(fixture.destination.id)).toEqual(unrelatedBefore);
    expect(observed).toEqual([
      {
        event: expect.objectContaining({
          data: expect.objectContaining({ id: fixture.oldParent.id }),
        }),
        inTransaction: false,
        row: null,
      },
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('rolls back insert and auto-size when a follow-up history append fails', () => {
    vi.spyOn(history, 'append').mockImplementation(() => {
      throw new Error('Injected history failure');
    });
    expectAtomicRefusal(() => create('Rejected create'), 'Injected history failure');
  });

  it('rolls back reparent, fields, tags and dependency edges when auto-size history fails', () => {
    const fixture = createReparentFixture(service, projectId);
    const blocker = create('Blocker');
    const append = history.append.bind(history);
    vi.spyOn(history, 'append').mockImplementation((input) => {
      append(input);
      throw new Error('Injected history failure');
    });
    expectAtomicRefusal(
      () =>
        service.updateTask(fixture.child.id, {
          ...fixture.validPatch,
          title: 'Rejected edit',
          tags: ['rejected'],
          status: 'blocked',
          blocked_by: [blocker.id],
          estimated_minutes: 120,
        }),
      'Injected history failure',
    );
  });

  it('rolls back a partially executed cascade delete without publishing deletion', () => {
    const fixture = createReparentFixture(service, projectId);
    const remove = tasks.delete.bind(tasks);
    vi.spyOn(tasks, 'delete').mockImplementation((id) => {
      remove(id);
      throw new Error('Injected delete failure');
    });
    expectAtomicRefusal(() => service.deleteTask(fixture.oldParent.id), 'Injected delete failure');
  });

  it('discards buffered updates if the outer transaction fails after the write', () => {
    const fixture = createReparentFixture(service, projectId);
    vi.spyOn(tasks, 'runInTransaction').mockImplementation((work) =>
      db.transaction(() => {
        work();
        throw new Error('Injected transaction failure');
      })(),
    );
    expectAtomicRefusal(
      () => service.updateTask(fixture.child.id, fixture.validPatch),
      'Injected transaction failure',
    );
  });
});
