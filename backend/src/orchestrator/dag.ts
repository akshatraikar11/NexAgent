import { Step } from './types.js';

/**
 * DAGPlanner — Directed Acyclic Graph resolver for pipeline steps.
 *
 * Employs Kahn's Algorithm (in-degree tracking + BFS topological sorting)
 * to partition pipeline steps into concurrent execution waves.
 *
 * Complexity:
 * - Time: O(V + E) where V = steps count, E = dependencies count
 * - Space: O(V + E) for adjacency list and in-degree map
 */
export class DAGPlanner {
  /**
   * Plans execution waves from a list of steps.
   *
   * If no step defines `dependsOn`, steps are executed sequentially (backward-compatible).
   * If any step defines `dependsOn`, steps are grouped into topological levels (waves).
   * Steps in the same wave have all dependencies satisfied and can run concurrently.
   */
  public static planWaves(steps: Step[]): Step[][] {
    if (steps.length === 0) return [];
    if (steps.length === 1) {
      const only = steps[0];
      if (only.dependsOn?.includes(only.name)) {
        throw new Error(`[DAG] Cycle detected in pipeline step dependency graph involving: ${only.name}`);
      }
      return [[only]];
    }

    const hasAnyDependsOn = steps.some((s) => s.dependsOn && s.dependsOn.length > 0);
    if (!hasAnyDependsOn) {
      // 100% backward compatible: sequential 1-step waves
      return steps.map((s) => [s]);
    }

    const inDegree = new Map<string, number>();
    const adjList = new Map<string, string[]>();
    const stepMap = new Map<string, Step>();

    for (const step of steps) {
      stepMap.set(step.name, step);
      inDegree.set(step.name, step.dependsOn ? step.dependsOn.length : 0);
      adjList.set(step.name, []);
    }

    // Build adjacency list (dep -> steps that depend on dep)
    for (const step of steps) {
      if (step.dependsOn) {
        for (const dep of step.dependsOn) {
          if (!stepMap.has(dep)) {
            throw new Error(`[DAG] Step '${step.name}' depends on unknown step '${dep}'`);
          }
          adjList.get(dep)!.push(step.name);
        }
      }
    }

    const waves: Step[][] = [];
    let readyQueue: string[] = [];

    // Collect all nodes with in-degree 0 (initial wave)
    for (const [name, deg] of inDegree.entries()) {
      if (deg === 0) {
        readyQueue.push(name);
      }
    }

    let processedCount = 0;

    while (readyQueue.length > 0) {
      // Sort wave deterministically by original declaration order
      readyQueue.sort((a, b) => {
        const idxA = steps.findIndex((s) => s.name === a);
        const idxB = steps.findIndex((s) => s.name === b);
        return idxA - idxB;
      });

      const currentWaveSteps = readyQueue.map((name) => stepMap.get(name)!);
      waves.push(currentWaveSteps);
      processedCount += currentWaveSteps.length;

      const nextQueue: string[] = [];
      for (const stepName of readyQueue) {
        for (const neighbor of adjList.get(stepName)!) {
          const currentInDegree = inDegree.get(neighbor)! - 1;
          inDegree.set(neighbor, currentInDegree);
          if (currentInDegree === 0) {
            nextQueue.push(neighbor);
          }
        }
      }
      readyQueue = nextQueue;
    }

    // Cycle detection check
    if (processedCount !== steps.length) {
      const cyclicSteps = Array.from(inDegree.entries())
        .filter(([_, deg]) => deg > 0)
        .map(([name]) => name);
      throw new Error(`[DAG] Cycle detected in pipeline step dependency graph involving: ${cyclicSteps.join(', ')}`);
    }

    return waves;
  }
}

