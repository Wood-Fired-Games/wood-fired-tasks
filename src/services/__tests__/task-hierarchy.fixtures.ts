import type { TaskService } from '../task.service.js';

/** Shared disposable fixture for WFT 3034 and WFT 2501 history assertions. */
export function createReparentFixture(service: TaskService, projectId: number) {
  const create = (title: string, parentId?: number) =>
    service.createTask({
      title,
      project_id: projectId,
      created_by: 'hierarchy-test',
      ...(parentId === undefined ? {} : { parent_task_id: parentId }),
    });
  const oldParent = create('Original parent');
  const destination = create('Destination parent');
  const child = create('Retained child', oldParent.id);
  const descendant = create('Descendant', child.id);
  return {
    oldParent,
    destination,
    child,
    descendant,
    rejectedPatch: { parent_task_id: descendant.id },
    validPatch: { parent_task_id: destination.id },
  };
}
