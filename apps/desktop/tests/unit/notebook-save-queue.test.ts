import { expect, it, vi } from 'vitest';
import { NotebookSaveQueue } from '../../src/renderer/notebook/save-queue';
it('serializes writes with the acknowledged revision and coalesces pending states', async () => {
  let finish!: (value: string) => void;
  const write = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue('c'.repeat(64));
  const failed = vi.fn(),
    queue = new NotebookSaveQueue<number>('a'.repeat(64), write, failed);
  queue.enqueue(1);
  queue.flush();
  queue.enqueue(2);
  queue.flush();
  queue.enqueue(3);
  expect(write).toHaveBeenCalledTimes(1);
  finish('b'.repeat(64));
  await vi.waitFor(() => expect(write).toHaveBeenCalledWith(3, 'b'.repeat(64)));
  expect(write).toHaveBeenCalledTimes(2);
  expect(failed).not.toHaveBeenCalled();
});
it('stops after a conflict and never retries the old tree with a newer revision', async () => {
  const write = vi.fn().mockRejectedValue(Error('CONFLICT')),
    failed = vi.fn();
  const queue = new NotebookSaveQueue<number>('a'.repeat(64), write, failed);
  queue.enqueue(1);
  queue.flush();
  await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
  queue.enqueue(2);
  queue.flush();
  expect(write).toHaveBeenCalledTimes(1);
});
