/** 可信宿主协调器。写前持久化、响应前持久化；存储失败后关闭整个实例，禁止内存降级。 */
import { randomUUID } from 'node:crypto';
import { EryaPrototypeRuntime, EryaFault, type EryaPrincipal } from './runtime';
import { eryaPrincipalSchema, type SessionPersistence } from './state-contract';
type RuntimeDeps = ConstructorParameters<typeof EryaPrototypeRuntime>[0];
export class EryaDurableSession {
  private revision = 0;
  private failed = false;
  private busy = false;
  private saves: Promise<void> = Promise.resolve();
  readonly runtime: EryaPrototypeRuntime;
  private constructor(
    private readonly store: SessionPersistence,
    private readonly owner: EryaPrincipal,
    readonly sessionId: string,
    deps: RuntimeDeps,
  ) {
    this.runtime = new EryaPrototypeRuntime({ ...deps, beforeEffect: () => this.save() });
  }
  static async open(
    store: SessionPersistence,
    rawOwner: EryaPrincipal,
    deps: RuntimeDeps,
    sessionId: string = randomUUID(),
  ) {
    const owner = eryaPrincipalSchema.parse(rawOwner);
    const s = new EryaDurableSession(store, owner, sessionId, deps);
    const prior = await store.session({ action: 'session.load', owner, sessionId });
    if (prior) {
      s.revision = prior.revision;
      s.runtime.restoreState(prior.state);
    }
    await s.save();
    return s;
  }
  private save(): Promise<void> {
    if (this.failed) return Promise.reject(new EryaFault('OUTCOME_UNKNOWN'));
    let state: ReturnType<EryaPrototypeRuntime['exportState']>;
    try {
      state = this.runtime.exportState();
    } catch {
      this.failed = true;
      this.runtime.abortAll();
      return Promise.reject(new EryaFault('OUTCOME_UNKNOWN'));
    }
    const next = this.saves
      .then(async () => {
        if (this.failed) throw new EryaFault('OUTCOME_UNKNOWN');
        const result = await this.store.session({
          action: 'session.save',
          sessionId: this.sessionId,
          owner: this.owner,
          expectedRevision: this.revision,
          state,
        });
        if (result?.revision !== this.revision + 1 || result.sessionId !== this.sessionId)
          throw new EryaFault('OUTCOME_UNKNOWN');
        this.revision = result.revision;
      })
      .catch(() => {
        this.failed = true;
        this.runtime.abortAll();
        throw new EryaFault('OUTCOME_UNKNOWN');
      });
    this.saves = next.catch(() => {
      /* failed状态阻止后续保存，不重放。 */
    });
    return next;
  }
  /** 普通命令排他；取消/撤权可通过control中断在途调用。只供可信宿主传函数。 */
  read<T>(action: (runtime: EryaPrototypeRuntime) => T): T {
    if (this.failed) throw new EryaFault('OUTCOME_UNKNOWN');
    return action(this.runtime);
  }
  async command<T>(action: (runtime: EryaPrototypeRuntime) => T | Promise<T>): Promise<T> {
    if (this.failed) throw new EryaFault('OUTCOME_UNKNOWN');
    if (this.busy) throw new EryaFault('STATE');
    this.busy = true;
    try {
      const result = await action(this.runtime);
      await this.save();
      return result;
    } finally {
      this.busy = false;
    }
  }
  async control<T>(action: (runtime: EryaPrototypeRuntime) => T): Promise<T> {
    if (this.failed) throw new EryaFault('OUTCOME_UNKNOWN');
    const result = action(this.runtime);
    await this.save();
    return result;
  }
}
