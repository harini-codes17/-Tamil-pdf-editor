import type { WorkerHandlerRegistry, WorkerTaskHandler } from '../types';
import { registerM1Handlers } from './m1';
import { registerM2Handlers } from './m2';
import { registerM3Handlers } from './m3';
import { registerM4Handlers } from './m4';
import { registerM5Handlers } from './m5';

export class DefaultWorkerHandlerRegistry implements WorkerHandlerRegistry {
  private readonly handlers = new Map<string, WorkerTaskHandler>();

  register<TPayload = unknown, TResult = unknown>(
    taskType: string,
    handler: WorkerTaskHandler<TPayload, TResult>
  ): void {
    this.handlers.set(taskType, handler as WorkerTaskHandler);
  }

  get(taskType: string): WorkerTaskHandler | undefined {
    return this.handlers.get(taskType);
  }

  has(taskType: string): boolean {
    return this.handlers.has(taskType);
  }

  listTaskTypes(): string[] {
    return Array.from(this.handlers.keys());
  }
}

export function createDefaultWorkerRegistry(): DefaultWorkerHandlerRegistry {
  const registry = new DefaultWorkerHandlerRegistry();
  registerM1Handlers(registry);
  registerM2Handlers(registry);
  registerM3Handlers(registry);
  registerM4Handlers(registry);
  registerM5Handlers(registry);
  return registry;
}

export {
  registerM1Handlers,
  registerM2Handlers,
  registerM3Handlers,
  registerM4Handlers,
  registerM5Handlers,
};
