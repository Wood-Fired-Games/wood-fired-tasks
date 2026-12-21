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
import { ProjectService } from '../project.service.js';
import { DependencyService } from '../dependency.service.js';
import { ClaimReleaseService } from '../claim-release.service.js';
import { BusinessError } from '../errors.js';
import { MAX_TASK_HIERARCHY_DEPTH, MAX_TASK_DELETE_NODES } from '../task-hierarchy.js';
import { createReparentFixture } from './task-hierarchy.fixtures.js';

describe('task hierarchy invariants (WFT 3034)', () => {
  let db: Database.Database;
  let tasks: TaskRepository;
  let history: WsjfHistoryRepository;
  let service: TaskService;
  let projects: ProjectRepository;
  let projectService: ProjectService;
  let projectId: number;
  let otherProjectId: number;
  const unsubscribe: Array<() => void> = [];

  beforeEach(async () => {
    db = initDatabase(':memory:');
    await runMigrations(db);
    projects = new ProjectRepository(db);
    projectService = new ProjectService(projects);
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
    return [
      'projects',
      'sqlite_sequence',
      'tasks',
      'task_tags',
      'task_comments',
      'task_dependencies',
      'wsjf_score_history',
    ].map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  }

  function captureChanges() {
    const received: unknown[] = [];
    for (const name of [
      'task.created',
      'task.updated',
      'task.status_changed',
      'task.deleted',
      'task.claimed',
      'task.claim_released',
      'project.created',
      'project.updated',
      'project.archived',
      'project.unarchived',
      'project.deleted',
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

  it.each([100, 101])('validates resulting depth %i through retained descendants', (depth) => {
    const fixture = createReparentFixture(service, projectId);
    let destinationId = fixture.destination.id;
    db.transaction(() => {
      for (let index = 0; index < depth - 2; index++) {
        const result = db
          .prepare(
            'INSERT INTO tasks (title, project_id, parent_task_id, created_by) VALUES (?, ?, ?, ?)',
          )
          .run('Destination ancestor', projectId, destinationId, 'fixture');
        destinationId = Number(result.lastInsertRowid);
      }
    })();
    const patch = { parent_task_id: destinationId };
    if (depth === 101) {
      expectAtomicRefusal(() => service.updateTask(fixture.child.id, patch));
    } else {
      expect(service.updateTask(fixture.child.id, patch).parent_task_id).toBe(destinationId);
      expect(service.getTask(fixture.descendant.id).parent_task_id).toBe(fixture.child.id);
    }
  });

  it('checks dangling cross-project children of a newly allocated id before create commits', () => {
    const legacyChild = create('Legacy dangling child', undefined, otherProjectId);
    const next = db
      .prepare("SELECT seq + 1 AS id FROM sqlite_sequence WHERE name = 'tasks'")
      .get() as { id: number };
    db.pragma('foreign_keys = OFF');
    db.prepare('UPDATE tasks SET parent_task_id = ? WHERE id = ?').run(next.id, legacyChild.id);
    db.pragma('foreign_keys = ON');
    expectAtomicRefusal(() => create('Rejected allocated parent'));
    expect(tasks.findById(next.id)).toBeNull();
  });

  it.each(['create', 'update', 'delete', 'project-delete'] as const)(
    'fails closed for %s inside an unsupported raw transaction',
    (operation) => {
      const fixture = createReparentFixture(service, projectId);
      const actions = {
        create: () => create('Unsupported nested create'),
        update: () => service.updateTask(fixture.child.id, fixture.validPatch),
        delete: () => service.deleteTask(fixture.oldParent.id),
        'project-delete': () => projectService.deleteProject(projectId),
      };
      expectAtomicRefusal(() => db.transaction(actions[operation])(), 'managed outer transaction');
    },
  );

  it('fails closed inside an unmanaged outer event buffer', () => {
    expectAtomicRefusal(
      () => eventBus.runInTransaction(() => create('Unsupported outer event buffer')),
      'managed outer transaction',
    );
  });

  it('refuses asynchronous bulk callbacks before invoking them', () => {
    let invoked = false;
    expectAtomicRefusal(
      () =>
        service.runInTransaction(async () => {
          invoked = true;
          create('Unsupported asynchronous create');
        }),
      'must be synchronous',
    );
    expect(invoked).toBe(false);
  });

  it('rolls back a bulk callback that returns an unsupported thenable', () => {
    expectAtomicRefusal(
      () =>
        service.runInTransaction(() => {
          create('Rolled back thenable create');
          return Promise.resolve('unsupported');
        }),
      'must be synchronous',
    );
  });

  it('buffers bulk create, update and task/project deletion through outer rollback and commit', () => {
    const fixture = createReparentFixture(service, projectId);
    const operations = () => {
      create('Bulk create');
      service.updateTask(fixture.child.id, fixture.validPatch);
      service.deleteTask(fixture.oldParent.id);
      projectService.deleteProject(otherProjectId);
    };
    expectAtomicRefusal(
      () =>
        service.runInTransaction(() => {
          operations();
          throw new Error('Real outer rollback');
        }),
      'Real outer rollback',
    );

    const events = captureChanges();
    const transactionStates: boolean[] = [];
    unsubscribe.push(
      eventBus.subscribe('task.updated', () => transactionStates.push(db.inTransaction)),
    );
    service.runInTransaction(() => {
      operations();
      expect(events).toEqual([]);
    });
    expect(events).toEqual([
      expect.objectContaining({ eventType: 'task.created' }),
      expect.objectContaining({ eventType: 'task.updated' }),
      expect.objectContaining({ eventType: 'task.deleted' }),
      expect.objectContaining({ eventType: 'project.deleted' }),
    ]);
    expect(transactionStates).toEqual([false]);
    expect(projects.findById(projectId)).not.toBeNull();
    expect(projects.findById(otherProjectId)).toBeNull();
  });

  it.each(['transaction', 'SQL savepoint'] as const)(
    'discards rolled-back intermediate %s changes while outer work commits',
    (kind) => {
      const fixture = createReparentFixture(service, projectId);
      create('Other project task', undefined, otherProjectId);
      const events = captureChanges();
      const discardedWork = () => {
        create('Discarded create');
        service.updateTask(fixture.child.id, fixture.validPatch);
        service.deleteTask(fixture.oldParent.id);
        projectService.deleteProject(otherProjectId);
        throw new Error('Intermediate rollback');
      };
      service.runInTransaction(() => {
        create('Surviving before');
        const survivingState = snapshot();
        try {
          if (kind === 'transaction') {
            db.transaction(discardedWork)();
          } else {
            db.exec('SAVEPOINT unmanaged_intermediate');
            try {
              discardedWork();
            } catch (error) {
              db.exec('ROLLBACK TO unmanaged_intermediate');
              db.exec('RELEASE unmanaged_intermediate');
              throw error;
            }
          }
        } catch (error) {
          expect((error as Error).message).toBe('Intermediate rollback');
        }
        expect(snapshot()).toEqual(survivingState);
        create('Surviving after');
        expect(events).toEqual([]);
      });
      expect(events).toEqual([
        expect.objectContaining({
          eventType: 'task.created',
          data: expect.objectContaining({ title: 'Surviving before' }),
        }),
        expect.objectContaining({
          eventType: 'task.created',
          data: expect.objectContaining({ title: 'Surviving after' }),
        }),
      ]);
      expect(service.getTask(fixture.child.id).parent_task_id).toBe(fixture.oldParent.id);
      expect(projects.findById(otherProjectId)).not.toBeNull();
      expect(db.prepare('SELECT COUNT(*) AS count FROM temp.wft_mutation_receipts').get()).toEqual({
        count: 0,
      });
    },
  );

  it('retains a persisted create when an inner event-only buffer throws and outer work commits', () => {
    const events = captureChanges();
    service.runInTransaction(() => {
      create('Before event-only failure');
      try {
        eventBus.runInTransaction(() => {
          create('Persisted inner create');
          throw new Error('Event-only failure');
        });
      } catch (error) {
        expect((error as Error).message).toBe('Event-only failure');
      }
      create('After event-only failure');
      expect(events).toEqual([]);
    });
    expect(tasks.findByFilters({ project_id: projectId })).toHaveLength(3);
    expect(events).toEqual([
      expect.objectContaining({
        eventType: 'task.created',
        data: expect.objectContaining({ title: 'Before event-only failure' }),
      }),
      expect.objectContaining({
        eventType: 'task.created',
        data: expect.objectContaining({ title: 'Persisted inner create' }),
      }),
      expect.objectContaining({
        eventType: 'task.created',
        data: expect.objectContaining({ title: 'After event-only failure' }),
      }),
    ]);
  });

  it.each(['claim', 'renewal'] as const)(
    'binds %s notifications to SQL outcome with a live committed observer control',
    (operation) => {
      const task = create('Claim scope target');
      if (operation === 'renewal') {
        service.claimTask(task.id, 'holder');
        db.prepare(
          "UPDATE tasks SET claimed_at = '2000-01-01 00:00:00', updated_at = '2000-01-01 00:00:00' WHERE id = ?",
        ).run(task.id);
      }
      const before = tasks.findById(task.id);
      const claimed: unknown[] = [];
      // Deliberately subscribe to task.claimed itself, after fixture setup.
      unsubscribe.push(
        eventBus.subscribe('task.claimed', (event) =>
          claimed.push({ event, inTransaction: db.inTransaction }),
        ),
      );
      expectAtomicRefusal(
        () => db.transaction(() => service.claimTask(task.id, 'holder'))(),
        'managed outer transaction',
      );
      expect(claimed).toEqual([]);

      service.runInTransaction(() => {
        create('Surviving claim outer work');
        try {
          db.transaction(() => {
            service.claimTask(task.id, 'holder');
            throw new Error('Claim savepoint rollback');
          })();
        } catch (error) {
          expect((error as Error).message).toBe('Claim savepoint rollback');
        }
        expect(tasks.findById(task.id)).toEqual(before);
        expect(claimed).toEqual([]);
      });
      expect(tasks.findById(task.id)).toEqual(before);
      expect(claimed).toEqual([]);

      service.runInTransaction(() => {
        db.transaction(() => service.claimTask(task.id, 'holder'))();
        expect(claimed).toEqual([]);
      });
      expect(claimed).toEqual([
        {
          event: expect.objectContaining({
            eventType: 'task.claimed',
            data: expect.objectContaining({
              id: task.id,
              status: 'in_progress',
              assignee: 'holder',
            }),
          }),
          inTransaction: false,
        },
      ]);
      const after = tasks.findById(task.id);
      expect(after?.version).toBe((before?.version ?? 0) + 1);
      expect(after?.claimed_at).not.toBe(before?.claimed_at);
    },
  );

  it('binds status and update notifications to rollback and event-only failure outcomes', () => {
    const task = create('Status scope target');
    const before = tasks.findById(task.id);
    const updated: unknown[] = [];
    const statuses: unknown[] = [];
    unsubscribe.push(
      eventBus.subscribe('task.updated', (event) =>
        updated.push({ event, inTransaction: db.inTransaction }),
      ),
    );
    unsubscribe.push(
      eventBus.subscribe('task.status_changed', (event) =>
        statuses.push({ event, inTransaction: db.inTransaction }),
      ),
    );
    service.runInTransaction(() => {
      try {
        db.transaction(() => {
          service.updateTask(task.id, { status: 'in_progress' });
          throw new Error('Status savepoint rollback');
        })();
      } catch (error) {
        expect((error as Error).message).toBe('Status savepoint rollback');
      }
      create('Surviving status outer work');
    });
    expect(tasks.findById(task.id)).toEqual(before);
    expect(updated).toEqual([]);
    expect(statuses).toEqual([]);
    service.runInTransaction(() => {
      try {
        eventBus.runInTransaction(() => {
          service.updateTask(task.id, { status: 'in_progress' });
          throw new Error('Event-only status failure');
        });
      } catch (error) {
        expect((error as Error).message).toBe('Event-only status failure');
      }
      expect(updated).toEqual([]);
      expect(statuses).toEqual([]);
    });
    expect(tasks.findById(task.id)?.status).toBe('in_progress');
    expect(updated).toEqual([
      { event: expect.objectContaining({ eventType: 'task.updated' }), inTransaction: false },
    ]);
    expect(statuses).toEqual([
      {
        event: expect.objectContaining({
          eventType: 'task.status_changed',
          metadata: expect.objectContaining({ from: 'open', to: 'in_progress' }),
        }),
        inTransaction: false,
      },
    ]);
  });

  it.each([
    'project-create',
    'project-update',
    'project-archive',
    'project-unarchive',
    'claim-release',
    'claim-sweep',
  ] as const)(
    'rejects unsupported %s composition before mutation and preserves standalone control',
    (operation) => {
      const task = create('Standalone emitter target');
      service.claimTask(task.id, 'holder');
      db.prepare(
        "UPDATE tasks SET claimed_at = '2000-01-01 00:00:00', updated_at = '2000-01-01 00:00:00' WHERE id = ?",
      ).run(task.id);
      if (operation === 'project-unarchive') projects.archive(projectId, 'fixture', 'fixture');
      const release = new ClaimReleaseService(db);
      const actions = {
        'project-create': () => projectService.createProject({ name: 'Standalone project' }),
        'project-update': () =>
          projectService.updateProject(projectId, { name: 'Standalone rename' }),
        'project-archive': () =>
          projectService.archiveProject(projectId, { force: true, reason: 'fixture' }, 'fixture'),
        'project-unarchive': () => projectService.unarchiveProject(projectId, 'fixture'),
        'claim-release': () => release.releaseClaim(task.id),
        'claim-sweep': () => release.sweep(),
      };
      const events = captureChanges();
      service.runInTransaction(() => {
        const before = snapshot();
        expect(() => db.transaction(actions[operation])()).toThrow(
          'does not support composed transaction scopes',
        );
        expect(snapshot()).toEqual(before);
        create('Surviving standalone guard work', undefined, otherProjectId);
        expect(events).toEqual([]);
      });
      expect(events).toHaveLength(1);
      const beforeCount = events.length;
      actions[operation]();
      expect(events.length - beforeCount).toBe(
        operation === 'claim-release' ? 0 : operation === 'claim-sweep' ? 2 : 1,
      );
    },
  );

  it('delivers committed intermediate savepoint changes exactly once after outer commit', () => {
    const fixture = createReparentFixture(service, projectId);
    const events = captureChanges();
    service.runInTransaction(() => {
      db.transaction(() => {
        create('Committed intermediate create');
        service.updateTask(fixture.child.id, fixture.validPatch);
        service.deleteTask(fixture.oldParent.id);
        projectService.deleteProject(otherProjectId);
      })();
      expect(events).toEqual([]);
    });
    expect(events).toEqual([
      expect.objectContaining({ eventType: 'task.created' }),
      expect.objectContaining({ eventType: 'task.updated' }),
      expect.objectContaining({ eventType: 'task.deleted' }),
      expect.objectContaining({ eventType: 'project.deleted' }),
    ]);
    expect(service.getTask(fixture.child.id).parent_task_id).toBe(fixture.destination.id);
    expect(projects.findById(otherProjectId)).toBeNull();
  });

  it('preserves pending receipts when a subscriber starts another transaction', () => {
    const titles: string[] = [];
    unsubscribe.push(
      eventBus.subscribe('task.created', (event) => {
        titles.push(event.data.title);
        if (event.data.title === 'Outer first') create('Subscriber create');
      }),
    );
    service.runInTransaction(() => {
      create('Outer first');
      create('Outer second');
    });
    expect(titles).toEqual(['Outer first', 'Subscriber create', 'Outer second']);
    expect(db.prepare('SELECT COUNT(*) AS count FROM temp.wft_mutation_receipts').get()).toEqual({
      count: 0,
    });
  });

  it('does not report a false refusal if receipt cleanup fails after commit', () => {
    const error = new Error('Injected receipt cleanup failure');
    vi.spyOn(tasks.mutationReceipts, 'remove').mockImplementation(() => {
      throw error;
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const events = captureChanges();
    const task = create('Committed despite cleanup failure');
    expect(service.getTask(task.id).title).toBe('Committed despite cleanup failure');
    expect(events).toHaveLength(1);
    expect(log).toHaveBeenCalledWith('Unable to clean mutation receipts:', error);
  });

  function seedWideTree(size: number) {
    const root = create('Budget root');
    const insert = db.prepare(
      'INSERT INTO tasks (title, project_id, parent_task_id, created_by) VALUES (?, ?, ?, ?)',
    );
    db.transaction(() => {
      for (let index = 1; index < size; index++)
        insert.run('Budget child', projectId, root.id, 'fixture');
    })();
    return root;
  }

  it.each([
    ['edit', 10_000],
    ['edit', 10_001],
    ['delete', 10_000],
    ['delete', 10_001],
  ] as const)(
    'bounds %s at %i nodes and rejects the sentinel before further traversal',
    (operation, size) => {
      const root = seedWideTree(size);
      const read = vi.spyOn(tasks, 'findHierarchyChildren');
      const work = () =>
        operation === 'edit'
          ? service.updateTask(root.id, { title: 'Accepted budget edit' })
          : service.deleteTask(root.id);
      if (size === 10_001) {
        expectAtomicRefusal(work);
        expect(read).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledWith(root.id, 10_000);
        expect(tasks.count()).toBe(size);
      } else {
        const events = captureChanges();
        work();
        expect(read).toHaveBeenCalledTimes(size);
        expect(events).toHaveLength(1);
        expect(tasks.count()).toBe(operation === 'edit' ? size : 0);
      }
    },
  );

  it.each([10_000, 10_001])(
    'bounds project deletion at %i nodes before the cross-project join',
    (size) => {
      seedWideTree(size);
      const join = vi.spyOn(projects, 'hasCrossProjectTaskChildren');
      const read = vi.spyOn(projects, 'findTaskHierarchy');
      if (size === 10_001) {
        expectAtomicRefusal(() => projectService.deleteProject(projectId));
        expect(join).not.toHaveBeenCalled();
        expect(projects.findById(projectId)).not.toBeNull();
        expect(tasks.count()).toBe(size);
      } else {
        const events = captureChanges();
        projectService.deleteProject(projectId);
        expect(join).toHaveBeenCalledTimes(1);
        expect(projects.findById(projectId)).toBeNull();
        expect(tasks.count()).toBe(0);
        expect(events).toHaveLength(1);
      }
      expect(read).toHaveBeenCalledExactlyOnceWith(projectId, 10_001);
      expect(projects.findById(otherProjectId)).not.toBeNull();
    },
  );

  it.each(['foreign-child', 'cycle', 'deep', 'wide'] as const)(
    'refuses project deletion for a %s hierarchy without affecting either project',
    (kind) => {
      const root = create('Project root');
      const child = create('Project child', root.id);
      create('Other project task', undefined, otherProjectId);
      if (kind === 'foreign-child') {
        db.prepare('UPDATE tasks SET project_id = ? WHERE id = ?').run(otherProjectId, child.id);
      } else if (kind === 'cycle') {
        db.prepare('UPDATE tasks SET parent_task_id = ? WHERE id = ?').run(child.id, root.id);
      } else {
        db.transaction(() => {
          let parentId = child.id;
          const count = kind === 'deep' ? MAX_TASK_HIERARCHY_DEPTH : MAX_TASK_DELETE_NODES;
          for (let index = 0; index < count; index++) {
            const result = db
              .prepare(
                'INSERT INTO tasks (title, project_id, parent_task_id, created_by) VALUES (?, ?, ?, ?)',
              )
              .run('Legacy project descendant', projectId, parentId, 'fixture');
            if (kind === 'deep') parentId = Number(result.lastInsertRowid);
          }
        })();
      }
      expectAtomicRefusal(() => projectService.deleteProject(projectId));
      expect(projects.findById(projectId)).not.toBeNull();
      expect(projects.findById(otherProjectId)).not.toBeNull();
    },
  );

  it('rolls back project and task cascades on project deletion failure with zero events', () => {
    createReparentFixture(service, projectId);
    create('Other project task', undefined, otherProjectId);
    const remove = projects.delete.bind(projects);
    vi.spyOn(projects, 'delete').mockImplementation((id) => {
      remove(id);
      throw new Error('Injected project delete failure');
    });
    expectAtomicRefusal(
      () => projectService.deleteProject(projectId),
      'Injected project delete failure',
    );
    expect(projects.findById(projectId)).not.toBeNull();
    expect(projects.findById(otherProjectId)).not.toBeNull();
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
