import type { WorkerHandlerRegistry } from '../types';

export function registerM1Handlers(registry: WorkerHandlerRegistry): void {
  registry.register<{ value: string }, { ok: boolean; value: string }>('core:ping', (payload) => ({
    ok: true,
    value: payload.value,
  }));
}
