import type { ITaskRepository, TaskHierarchyNode } from '../repositories/interfaces.js';
import { BusinessError } from './errors.js';

// Resource budgets for mutations, independent of client list pagination and
// workflow cascade depth. Refuse oversized/malformed trees without rewriting them.
export const MAX_TASK_HIERARCHY_DEPTH = 100;
export const MAX_TASK_DELETE_NODES = 10_000;

/** Must be called inside the same transaction as the resulting task write. */
export function validateTaskHierarchy(
  tasks: ITaskRepository,
  projectId: number,
  parentId: number | null,
  taskId?: number,
): void {
  if (taskId !== undefined && tasks.hasChildOutsideProject(taskId, projectId)) {
    throw new BusinessError('Retained children must be in the same project');
  }

  const visited = new Set<number>();
  if (taskId !== undefined) visited.add(taskId);
  let nextId = parentId;
  let depth = 0;
  while (nextId !== null) {
    if (visited.has(nextId)) {
      throw new BusinessError('Task parent hierarchy must be acyclic');
    }
    if (depth >= MAX_TASK_HIERARCHY_DEPTH) {
      throw new BusinessError('Task parent hierarchy exceeds the traversal limit');
    }
    visited.add(nextId);
    const parent = tasks.findHierarchyNode(nextId);
    if (!parent) {
      throw new BusinessError(`Parent task with id ${nextId} does not exist`);
    }
    if (parent.project_id !== projectId) {
      throw new BusinessError('Parent task must be in the same project');
    }
    nextId = parent.parent_task_id;
    depth++;
  }
}

/**
 * Validate the complete cascade before deleting anything. Narrow SQL reads do
 * not use the public paginated child list. Bounding depth also keeps the valid
 * SQLite ON DELETE CASCADE path below its recursive trigger limit.
 */
export function validateTaskDeletion(tasks: ITaskRepository, root: TaskHierarchyNode): void {
  validateTaskHierarchy(tasks, root.project_id, root.parent_task_id, root.id);
  const visited = new Set<number>([root.id]);
  const queue = [{ node: root, depth: 0 }];
  for (let index = 0; index < queue.length; index++) {
    const entry = queue[index];
    if (!entry) throw new Error('Task hierarchy traversal entry missing');
    const remaining = MAX_TASK_DELETE_NODES - visited.size;
    const children = tasks.findHierarchyChildren(entry.node.id, remaining + 1);
    if (children.length > remaining) {
      throw new BusinessError('Task deletion exceeds the traversal limit');
    }
    for (const child of children) {
      if (visited.has(child.id)) {
        throw new BusinessError('Task parent hierarchy must be acyclic');
      }
      if (child.project_id !== root.project_id) {
        throw new BusinessError('Descendant tasks must be in the same project');
      }
      if (entry.depth >= MAX_TASK_HIERARCHY_DEPTH) {
        throw new BusinessError('Task deletion exceeds the traversal limit');
      }
      visited.add(child.id);
      queue.push({ node: child, depth: entry.depth + 1 });
    }
  }
}
