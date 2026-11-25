/** 单一UI实例串行提交；冲突后保留待保存状态并停止，绝不拿新修订重放旧整树。 */
export class NotebookSaveQueue<T> {
  private pending: T | undefined;
  private running = false;
  private blocked = false;
  constructor(
    private revision: string,
    private readonly write: (state: T, revision: string) => Promise<string>,
    private readonly failed: () => void,
  ) {}
  enqueue(value: T) {
    this.pending = value;
  }
  flush() {
    if (this.running || this.blocked || this.pending === undefined) return;
    const value = this.pending;
    this.pending = undefined;
    this.running = true;
    void this.write(value, this.revision)
      .then((revision) => {
        if (!/^[a-f0-9]{64}$/.test(revision)) throw Error('INVALID_REVISION');
        this.revision = revision;
      })
      .catch(() => {
        this.blocked = true;
        this.pending ??= value;
        this.failed();
      })
      .finally(() => {
        this.running = false;
        this.flush();
      });
  }
}
