import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { FastifyInstance } from 'fastify';
import type { App } from '../../index.js';
import { eventBus } from '../../events/event-bus.js';
import { ProjectRepository } from '../../repositories/project.repository.js';
import { createMcpServer } from '../../mcp/server.js';
import { createServer } from '../server.js';
import { authHeaders } from './helpers/auth.js';

describe.each(['REST', 'MCP'] as const)('%s isolated project deletion invariants', (surface) => {
  let app: App;
  let server: FastifyInstance;
  let client: Client | undefined;
  let transports: [InMemoryTransport, InMemoryTransport] | undefined;
  let headers: { Authorization: string };
  let targetId: number;
  let otherId: number;
  let rootId: number;
  let otherTaskId: number;
  const unsubscribe: Array<() => void> = [];

  beforeEach(async () => {
    const result = await createServer({ dbPath: ':memory:' });
    app = result.app;
    server = result.server;
    app.workflowEngine.stop();
    headers = authHeaders(app.db);
    targetId = app.projectService.createProject({ name: 'Delete target' }).id;
    otherId = app.projectService.createProject({ name: 'Preserved project' }).id;
    rootId = app.taskService.createTask({
      title: 'Root',
      project_id: targetId,
      created_by: 'fixture',
    }).id;
    app.taskService.createTask({
      title: 'Child',
      project_id: targetId,
      parent_task_id: rootId,
      created_by: 'fixture',
    });
    otherTaskId = app.taskService.createTask({
      title: 'Other',
      project_id: otherId,
      created_by: 'fixture',
    }).id;
    if (surface === 'MCP') {
      const actor = app.db
        .prepare('SELECT user_id FROM api_tokens ORDER BY id DESC LIMIT 1')
        .get() as { user_id: number };
      const mcp = createMcpServer(
        app.taskService,
        app.projectService,
        app.dependencyService,
        app.commentService,
        app.db,
        {
          actorUserId: actor.user_id,
          scopes: null,
          auditEventRepository: app.auditEventRepository,
        },
      );
      transports = InMemoryTransport.createLinkedPair();
      await mcp.connect(transports[0]);
      client = new Client(
        { name: 'hierarchy-delete-test', version: '1.0.0' },
        { capabilities: {} },
      );
      await client.connect(transports[1]);
    }
  });

  afterEach(async () => {
    for (const stop of unsubscribe.splice(0)) stop();
    vi.restoreAllMocks();
    if (transports) {
      await transports[1].close();
      await transports[0].close();
    }
    client = undefined;
    transports = undefined;
    await server.close();
    app.dispose();
  });

  function snapshot() {
    // Security attempts are deliberately excluded: failed authorized calls
    // must still append their existing audit_events record.
    return [
      'projects',
      'tasks',
      'task_tags',
      'task_comments',
      'task_dependencies',
      'wsjf_score_history',
    ].map((table) => app.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  }

  async function removeProject() {
    if (surface === 'REST') {
      const result = await server.inject({
        method: 'DELETE',
        url: `/api/v1/projects/${targetId}`,
        headers,
      });
      return result.statusCode >= 400;
    }
    if (!client) throw new Error('MCP client missing');
    const result = await client.callTool({ name: 'delete_project', arguments: { id: targetId } });
    return result.isError === true;
  }

  it.each(['refusal', 'failure'] as const)(
    'preserves both projects with zero change events on %s and retains attempt auditing',
    async (scenario) => {
      if (scenario === 'refusal') {
        app.db.prepare('UPDATE tasks SET parent_task_id = ? WHERE id = ?').run(rootId, otherTaskId);
      } else {
        const remove = ProjectRepository.prototype.delete;
        vi.spyOn(ProjectRepository.prototype, 'delete').mockImplementation(function (
          this: ProjectRepository,
          id: number,
        ) {
          remove.call(this, id);
          throw new Error('Injected project delete failure');
        });
      }
      const before = snapshot();
      const events: unknown[] = [];
      unsubscribe.push(eventBus.subscribe('project.deleted', (event) => events.push(event)));
      unsubscribe.push(eventBus.subscribe('task.deleted', (event) => events.push(event)));
      const auditBefore = app.db.prepare('SELECT COUNT(*) AS count FROM audit_events').get() as {
        count: number;
      };

      expect(await removeProject()).toBe(true);
      expect(snapshot()).toEqual(before);
      expect(events).toEqual([]);
      expect(app.projectService.getProject(targetId).id).toBe(targetId);
      expect(app.projectService.getProject(otherId).id).toBe(otherId);
      const auditAfter = app.db.prepare('SELECT COUNT(*) AS count FROM audit_events').get() as {
        count: number;
      };
      expect(auditAfter.count).toBe(auditBefore.count + 1);
    },
  );

  it('delivers successful deletion exactly once after commit and preserves the other project', async () => {
    const events: Array<{ inTransaction: boolean; targetExists: boolean }> = [];
    unsubscribe.push(
      eventBus.subscribe('project.deleted', () => {
        events.push({
          inTransaction: app.db.inTransaction,
          targetExists:
            app.db.prepare('SELECT id FROM projects WHERE id = ?').get(targetId) !== undefined,
        });
      }),
    );
    expect(await removeProject()).toBe(false);
    expect(events).toEqual([{ inTransaction: false, targetExists: false }]);
    expect(app.projectService.getProject(otherId).id).toBe(otherId);
    expect(app.taskService.getTask(otherTaskId).project_id).toBe(otherId);
    expect(app.db.pragma('foreign_key_check')).toEqual([]);
  });
});
