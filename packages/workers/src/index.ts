import { expose, proxy, wrap, type Remote } from 'comlink';
import { createDefaultWorkerRegistry, type DefaultWorkerHandlerRegistry } from './handlers/index';
import {
  TaskCancelledError,
  type RunTaskOptions,
  type WorkerHandlerRegistry,
  type WorkerProgress,
  type WorkerTaskContext,
  type WorkerTaskHandler,
} from './types';

export * from './types';
export * from './transfer';
export * from './handlers/index';

export class WorkerHost {
  private readonly registry: WorkerHandlerRegistry;
  private readonly activeTasks = new Map<string, AbortController>();
  private taskCounter = 0;

  constructor(registry: WorkerHandlerRegistry = createDefaultWorkerRegistry()) {
    this.registry = registry;
  }

  getRegistry(): WorkerHandlerRegistry {
    return this.registry;
  }

  register<TPayload = unknown, TResult = unknown>(
    taskType: string,
    handler: WorkerTaskHandler<TPayload, TResult>
  ): void {
    this.registry.register(taskType, handler);
  }

  getActiveTaskIds(): string[] {
    return Array.from(this.activeTasks.keys());
  }

  cancelTask(taskId: string): boolean {
    const controller = this.activeTasks.get(taskId);
    if (!controller) return false;
    controller.abort(new TaskCancelledError(taskId));
    return true;
  }

  cancelAll(): void {
    for (const [taskId, controller] of this.activeTasks.entries()) {
      controller.abort(new TaskCancelledError(taskId));
    }
  }

  async runTask<TPayload = unknown, TResult = unknown>(
    taskType: string,
    payload: TPayload,
    options: RunTaskOptions = {}
  ): Promise<TResult> {
    const handler = this.registry.get(taskType);
    if (!handler) {
      throw new Error(`Unknown worker task type: "${taskType}"`);
    }

    this.taskCounter += 1;
    const taskId = options.taskId ?? `task_${Date.now()}_${this.taskCounter}`;
    const controller = new AbortController();
    this.activeTasks.set(taskId, controller);

    const onExternalAbort = () => {
      controller.abort(options.signal?.reason ?? new TaskCancelledError(taskId));
    };

    if (options.signal) {
      if (options.signal.aborted) {
        onExternalAbort();
      } else {
        options.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    const checkCancelled = () => {
      if (controller.signal.aborted) {
        throw new TaskCancelledError(taskId);
      }
    };

    const ctx: WorkerTaskContext = {
      taskId,
      signal: controller.signal,
      reportProgress(progress) {
        checkCancelled();
        options.onProgress?.({
          taskId,
          ratio: Math.max(0, Math.min(1, progress.ratio)),
          stage: progress.stage,
          currentPage: progress.currentPage,
          totalPages: progress.totalPages,
        });
      },
      checkCancelled,
    };

    try {
      checkCancelled();
      const result = await Promise.race([
        Promise.resolve(handler(payload, ctx)),
        new Promise<never>((_, reject) => {
          if (controller.signal.aborted) {
            reject(new TaskCancelledError(taskId));
            return;
          }
          controller.signal.addEventListener(
            'abort',
            () => reject(new TaskCancelledError(taskId)),
            { once: true }
          );
        }),
      ]);
      return result as TResult;
    } finally {
      this.activeTasks.delete(taskId);
      if (options.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }
}

export interface ComlinkWorkerEndpoint {
  runTask<TPayload = unknown, TResult = unknown>(
    taskType: string,
    payload: TPayload,
    taskId: string,
    onProgress?: (progress: WorkerProgress) => void
  ): Promise<TResult>;
  cancelTask(taskId: string): boolean;
  listTaskTypes(): string[];
}

export function exposeWorkerHost(host: WorkerHost = new WorkerHost()): ComlinkWorkerEndpoint {
  const endpoint: ComlinkWorkerEndpoint = {
    runTask(taskType, payload, taskId, onProgress) {
      return host.runTask(taskType, payload, { taskId, onProgress });
    },
    cancelTask(taskId) {
      return host.cancelTask(taskId);
    },
    listTaskTypes() {
      return host.getRegistry().listTaskTypes();
    },
  };
  expose(endpoint);
  return endpoint;
}

export class WorkerClient {
  private readonly remote: Remote<ComlinkWorkerEndpoint> | null;
  private readonly localHost: WorkerHost | null;
  private seq = 0;

  private constructor(
    remote: Remote<ComlinkWorkerEndpoint> | null,
    localHost: WorkerHost | null
  ) {
    this.remote = remote;
    this.localHost = localHost;
  }

  static fromWorker(worker: Worker): WorkerClient {
    return new WorkerClient(wrap<ComlinkWorkerEndpoint>(worker), null);
  }

  static fromLocalHost(host: WorkerHost = new WorkerHost()): WorkerClient {
    return new WorkerClient(null, host);
  }

  async runTask<TPayload = unknown, TResult = unknown>(
    taskType: string,
    payload: TPayload,
    options: Omit<RunTaskOptions, 'taskId'> & { taskId?: string } = {}
  ): Promise<TResult> {
    this.seq += 1;
    const taskId = options.taskId ?? `wtask_${Date.now()}_${this.seq}`;
    if (this.localHost) {
      return this.localHost.runTask<TPayload, TResult>(taskType, payload, {
        ...options,
        taskId,
      });
    }
    if (!this.remote) {
      throw new Error('WorkerClient has no remote or local host');
    }

    const abortHandler = () => {
      void this.remote?.cancelTask(taskId);
    };
    if (options.signal) {
      if (options.signal.aborted) {
        throw new TaskCancelledError(taskId);
      }
      options.signal.addEventListener('abort', abortHandler, { once: true });
    }

    try {
      const progressCb = options.onProgress ? proxy(options.onProgress) : undefined;
      return (await this.remote.runTask(taskType, payload, taskId, progressCb)) as TResult;
    } finally {
      if (options.signal) {
        options.signal.removeEventListener('abort', abortHandler);
      }
    }
  }

  async cancelTask(taskId: string): Promise<boolean> {
    if (this.localHost) {
      return this.localHost.cancelTask(taskId);
    }
    return this.remote ? this.remote.cancelTask(taskId) : false;
  }
}

export type { DefaultWorkerHandlerRegistry };
