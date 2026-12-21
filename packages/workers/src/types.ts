export interface WorkerProgress {
  readonly taskId: string;
  readonly ratio: number; // 0..1
  readonly stage?: string;
  readonly currentPage?: number;
  readonly totalPages?: number;
}

export class TaskCancelledError extends Error {
  readonly taskId: string;

  constructor(taskId: string, message = `Worker task "${taskId}" was cancelled`) {
    super(message);
    this.name = 'TaskCancelledError';
    this.taskId = taskId;
  }
}

export interface WorkerTaskContext {
  readonly taskId: string;
  readonly signal: AbortSignal;
  reportProgress(progress: Omit<WorkerProgress, 'taskId'>): void;
  checkCancelled(): void;
}

export type WorkerTaskHandler<TPayload = unknown, TResult = unknown> = (
  payload: TPayload,
  ctx: WorkerTaskContext
) => Promise<TResult> | TResult;

export interface WorkerHandlerRegistry {
  register<TPayload = unknown, TResult = unknown>(
    taskType: string,
    handler: WorkerTaskHandler<TPayload, TResult>
  ): void;
  get(taskType: string): WorkerTaskHandler | undefined;
  has(taskType: string): boolean;
  listTaskTypes(): string[];
}

export interface RunTaskOptions {
  readonly taskId?: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: WorkerProgress) => void;
}
