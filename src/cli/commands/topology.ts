import { Command } from 'commander';
import Database from '../../db/driver.js';
import { resolveDbPath } from '../../config/db-path.js';
import { TaskRepository } from '../../repositories/task.repository.js';
import { DependencyRepository } from '../../repositories/dependency.repository.js';
import { TopologyService } from '../../services/topology.service.js';
import { colorError } from '../output/formatters.js';
import { getProjectTopology } from '../api/client.js';
import { resolveAuth } from '../auth/credentials.js';

function classifyLocal(projectId: number) {
  const db = new Database(resolveDbPath(), { readonly: true });
  try {
    return new TopologyService(new TaskRepository(db), new DependencyRepository(db)).classify(
      projectId,
    );
  } finally {
    db.close();
  }
}

export const topologyCommand = new Command('topology')
  .description('Classify a project as FLAT/DAG/DAG_CYCLIC and emit an execution advisory')
  .requiredOption('--project <id>', 'Project ID (positive integer)')
  .action(async (opts: { project: string }) => {
    const projectId = Number(opts.project);
    if (!/^\d+$/.test(opts.project) || !Number.isSafeInteger(projectId) || projectId <= 0) {
      console.error(colorError('Invalid --project: must be a positive integer'));
      process.exitCode = 1;
      return;
    }

    try {
      // A saved login or --token selects the API even without an explicit URL.
      // Standalone SQLite installations need neither a server nor credentials.
      const useApi = process.env['API_BASE_URL'] || (await resolveAuth()).kind === 'bearer';
      const report = useApi ? await getProjectTopology(projectId) : classifyLocal(projectId);
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(colorError(`topology failed: ${msg}`));
      process.exitCode = 1;
    }
  });
