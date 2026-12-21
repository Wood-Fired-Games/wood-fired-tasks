import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { Command } from 'commander';
import Database from '../../db/driver.js';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { initDatabase } from '../../db/database.js';
import { runMigrations } from '../../db/migrate.js';
import { ProjectRepository } from '../../repositories/project.repository.js';
import { TaskRepository } from '../../repositories/task.repository.js';
import { DependencyRepository } from '../../repositories/dependency.repository.js';

import { createServer } from '../../api/server.js';
import { seedAuth } from '../../api/__tests__/helpers/auth.js';
import { setTokenOverride, writeCredentials } from '../auth/credentials.js';

describe('topology command', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
  let stdoutSpy: ReturnType<typeof vi.spyOn>;
  let tmpDir: string;
  let dbPath: string;
  let program: Command;

  beforeEach(async () => {
    process.exitCode = 0;
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    tmpDir = mkdtempSync(join(tmpdir(), 'wft-topology-'));
    dbPath = join(tmpDir, 'tasks.db');

    // Materialize a real schema so the command's read-only handle sees the
    // same tables the production server would.
    const db = initDatabase(dbPath);
    await runMigrations(db);
    db.close();

    vi.stubEnv('DATABASE_PATH', dbPath);
    vi.stubEnv('WFT_CREDENTIALS_PATH', join(tmpDir, 'credentials'));
    vi.stubEnv('API_BASE_URL', undefined);
    vi.stubEnv('NO_COLOR', '1');

    const { topologyCommand } = await import('../commands/topology.js');
    program = new Command();
    program.option('--json', 'Output as JSON');
    program.addCommand(topologyCommand);
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    stdoutSpy.mockRestore();
    rmSync(tmpDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
    setTokenOverride(null);
    process.exitCode = 0;
  });

  function seedFlatProject(taskCount: number, name = 'Flat Project'): number {
    const db = new Database(dbPath);
    const projectRepo = new ProjectRepository(db);
    const taskRepo = new TaskRepository(db);
    const project = projectRepo.create({ name });
    for (let i = 0; i < taskCount; i++) {
      taskRepo.create({
        title: `t${i}`,
        status: 'open',
        priority: 'medium',
        project_id: project.id,
        created_by: 'test-agent',
      });
    }
    db.close();
    return project.id;
  }

  function seedDiamondProject(): { projectId: number; ids: number[] } {
    const db = new Database(dbPath);
    const projectRepo = new ProjectRepository(db);
    const taskRepo = new TaskRepository(db);
    const depRepo = new DependencyRepository(db);
    const project = projectRepo.create({ name: 'Diamond' });
    const ids: number[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push(
        taskRepo.create({
          title: `n${i + 1}`,
          status: 'open',
          priority: 'medium',
          project_id: project.id,
          created_by: 'test-agent',
        }).id,
      );
    }
    const [n1, n2, n3, n4, n5] = ids;
    depRepo.create({ task_id: n1, blocks_task_id: n2 });
    depRepo.create({ task_id: n2, blocks_task_id: n3 });
    depRepo.create({ task_id: n2, blocks_task_id: n4 });
    depRepo.create({ task_id: n3, blocks_task_id: n5 });
    depRepo.create({ task_id: n4, blocks_task_id: n5 });
    db.close();
    return { projectId: project.id, ids };
  }

  it('fails with non-zero exit when --project is missing', async () => {
    // Commander throws on missing required option when exitOverride is set.
    // Without exitOverride it would call process.exit(1). The throw signals
    // a non-zero-exit outcome to the test runner.
    program.exitOverride();
    program.commands.forEach((c) => c.exitOverride());
    await expect(program.parseAsync(['node', 'tasks', 'topology'])).rejects.toMatchObject({
      exitCode: 1,
    });
  });

  it('fails with non-zero exit when --project is non-numeric', async () => {
    await program.parseAsync(['node', 'tasks', 'topology', '--project', 'abc']);
    expect(process.exitCode).toBe(1);
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it('fails with non-zero exit when --project is zero or negative', async () => {
    await program.parseAsync(['node', 'tasks', 'topology', '--project', '0']);
    expect(process.exitCode).toBe(1);
  });

  it('emits a FLAT JSON report for a 0-edge project', async () => {
    const projectId = seedFlatProject(3);
    await program.parseAsync(['node', 'tasks', 'topology', '--project', String(projectId)]);
    expect(stdoutSpy).toHaveBeenCalled();
    const written = stdoutSpy.mock.calls.map((c) => String(c[0])).join('');
    const report = JSON.parse(written);
    expect(report.topology).toBe('FLAT');
    expect(report.advisory).toBe('/tasks:loop');
    expect(report.edges).toEqual([]);
    expect(report.roots).toHaveLength(3);
    expect(report.leaves).toHaveLength(3);
    expect(process.exitCode).toBe(0);
  });

  it('emits a DAG JSON report with deterministic edge ordering', async () => {
    const { projectId, ids } = seedDiamondProject();
    await program.parseAsync(['node', 'tasks', 'topology', '--project', String(projectId)]);
    const written = stdoutSpy.mock.calls.map((c) => String(c[0])).join('');
    const report = JSON.parse(written);
    expect(report.topology).toBe('DAG');
    expect(report.advisory).toBe('/tasks:loop-dag');
    expect(report.edges).toHaveLength(5);
    expect(report.roots).toEqual([ids[0]]);
    expect(report.leaves).toEqual([ids[4]]);
    expect(process.exitCode).toBe(0);
  });

  describe('configured API', () => {
    let remote: Awaited<ReturnType<typeof createServer>>;
    let url: string;
    let token: string;
    let projectId: number;
    let first: number;
    let second: number;

    beforeAll(async () => {
      remote = await createServer({ dbPath: ':memory:' });
      url = await remote.server.listen({ host: '127.0.0.1', port: 0 });
      const { app } = remote;
      token = seedAuth(app.db).token;
      projectId = app.projectService.createProject({ name: 'Remote graph' }).id;
      const task = { project_id: projectId, priority: 'medium', created_by: 'seed' } as const;
      first = app.taskService.createTask({ ...task, title: 'first' }).id;
      second = app.taskService.createTask({ ...task, title: 'second' }).id;
    });

    afterAll(async () => {
      await remote.server.close();
      remote.app.db.close();
    });

    async function classify(id = projectId) {
      await program.parseAsync(['node', 'tasks', '--json', 'topology', '--project', String(id)]);
    }

    it('uses the saved login and reports the server graph and advisory as its edges change', async () => {
      expect(seedFlatProject(3)).toBe(projectId);
      writeCredentials({
        active: {
          server: url,
          token,
          token_id: 1,
          user_id: 1,
          display_name: 'test',
          email: null,
          logged_in_at: '2026-01-01T00:00:00Z',
        },
      });

      async function report() {
        stdoutSpy.mockClear();
        await classify();
        expect(process.exitCode).toBe(0);
        return JSON.parse(stdoutSpy.mock.calls.map(([chunk]) => String(chunk)).join(''));
      }

      expect(await report()).toEqual({
        topology: 'FLAT',
        advisory: '/tasks:loop',
        edges: [],
        roots: [first, second],
        leaves: [first, second],
      });
      const deps = new DependencyRepository(remote.app.db);
      deps.create({ task_id: first, blocks_task_id: second });
      expect(await report()).toEqual({
        topology: 'DAG',
        advisory: '/tasks:loop-dag',
        edges: [{ from: first, to: second }],
        roots: [first],
        leaves: [second],
      });
      deps.create({ task_id: second, blocks_task_id: first });
      expect(await report()).toEqual({
        topology: 'DAG_CYCLIC',
        advisory: 'BLOCKED',
        edges: [
          { from: first, to: second },
          { from: second, to: first },
        ],
        roots: [],
        leaves: [],
      });
    });

    it('fails on an unknown server project even when the local SQLite project exists', async () => {
      seedFlatProject(1);
      const localOnly = seedFlatProject(1, 'Local only');
      vi.stubEnv('API_BASE_URL', url);
      setTokenOverride(token);
      stdoutSpy.mockClear();
      await classify(localOnly);
      expect(process.exitCode).toBe(1);
      expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringMatching(/not found|404/i));
      expect(stdoutSpy).not.toHaveBeenCalled();
    });

    it('requires authentication when a server URL is configured', async () => {
      vi.stubEnv('API_BASE_URL', url);
      stdoutSpy.mockClear();
      await classify();
      expect(process.exitCode).toBe(1);
      expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('tasks login'));
      expect(stdoutSpy).not.toHaveBeenCalled();
    });
  });
});
