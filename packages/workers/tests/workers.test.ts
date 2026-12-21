import { describe, expect, it } from 'vitest';
import {
  cloneBufferForTransfer,
  cloneWorkingBytesNonDetaching,
  TaskCancelledError,
  WorkerClient,
  WorkerHost,
  type WorkerProgress,
} from '../src/index';

describe('@chuvadi/workers', () => {
  it('reports progress across worker tasks', async () => {
    const host = new WorkerHost();
    host.register<{ steps: number }, number>('test:sum', async (payload, ctx) => {
      let sum = 0;
      for (let i = 1; i <= payload.steps; i++) {
        ctx.checkCancelled();
        sum += i;
        ctx.reportProgress({ ratio: i / payload.steps, stage: 'summing', currentPage: i, totalPages: payload.steps });
      }
      return sum;
    });

    const client = WorkerClient.fromLocalHost(host);
    const events: WorkerProgress[] = [];
    const result = await client.runTask<{ steps: number }, number>(
      'test:sum',
      { steps: 4 },
      { onProgress: (p) => events.push(p) }
    );

    expect(result).toBe(10);
    expect(events).toHaveLength(4);
    expect(events[3].ratio).toBe(1);
    expect(events[0].stage).toBe('summing');
  });

  it('cancels long-running tasks in under 150 ms via AbortSignal', async () => {
    const host = new WorkerHost();
    host.register<void, string>('test:long', async (_payload, ctx) => {
      for (let i = 0; i < 100; i++) {
        ctx.checkCancelled();
        await new Promise((r) => setTimeout(r, 25));
      }
      return 'done';
    });

    const controller = new AbortController();
    const start = performance.now();
    const promise = host.runTask('test:long', undefined, { signal: controller.signal });

    setTimeout(() => controller.abort(), 10);

    await expect(promise).rejects.toBeInstanceOf(TaskCancelledError);
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(150);
    expect(host.getActiveTaskIds()).toHaveLength(0);
  });

  it('clones workingBytes for transfer without ever detaching the original buffer', () => {
    const workingBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]);
    const { copy, buffer, transferables } = cloneBufferForTransfer(workingBytes);

    expect(transferables).toEqual([buffer]);
    expect(buffer).not.toBe(workingBytes.buffer);
    expect(copy).toEqual(workingBytes);

    // Simulate MessageChannel / Worker transfer detaching the cloned ArrayBuffer
    structuredClone(buffer, { transfer: [buffer] });
    expect(buffer.byteLength).toBe(0);

    // Caller's original workingBytes remains completely intact
    expect(workingBytes.byteLength).toBe(8);
    expect(workingBytes[0]).toBe(37);

    const nonDetachingCopy = cloneWorkingBytesNonDetaching(workingBytes);
    expect(nonDetachingCopy.buffer).not.toBe(workingBytes.buffer);
    expect(nonDetachingCopy).toEqual(workingBytes);
  });
});
