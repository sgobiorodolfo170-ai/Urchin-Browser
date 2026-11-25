/** 真实Electron sender边界；窗口/档案/工作区只由可信宿主反查，不读请求里的身份。 */
import type { IpcMainInvokeEvent, WebContents, WebFrameMain } from 'electron';
import { randomUUID } from 'node:crypto';
import { eryaPrincipalSchema, type EryaPrincipal } from './state-contract';
interface Binding {
  sender: WebContents;
  frame: WebFrameMain;
  actorId: string;
}
export class EryaElectronAuthority {
  private readonly bindings = new WeakMap<object, Binding>();
  private readonly actors = new WeakMap<WebContents, { id: string }>();
  constructor(
    private readonly host: {
      windowFor: (sender: WebContents) => { id: number; isIncognito: boolean } | undefined;
      profileId: () => string;
      workspaceFor: (windowId: number) => string | null;
      uiUrl: string;
    },
  ) {}
  private trustedUrl(raw: string) {
    try {
      const actual = new URL(raw),
        expected = new URL(this.host.uiUrl);
      actual.hash = '';
      expected.hash = '';
      return actual.href === expected.href;
    } catch {
      return false;
    }
  }
  capture(event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>): object {
    const sender = event.sender;
    if (
      sender.isDestroyed() ||
      !event.senderFrame ||
      event.senderFrame !== sender.mainFrame ||
      !this.trustedUrl(sender.getURL())
    )
      throw Error('PERMISSION_DENIED');
    let actor = this.actors.get(sender);
    if (!actor) {
      actor = { id: randomUUID() };
      this.actors.set(sender, actor);
      const rotate = () => {
        actor!.id = randomUUID();
      };
      sender.on('did-start-navigation', (details) => {
        if (details.isMainFrame) rotate();
      });
      sender.on('render-process-gone', rotate);
      sender.once('destroyed', rotate);
    }
    const handle = Object.freeze({});
    this.bindings.set(handle, { sender, frame: event.senderFrame, actorId: actor.id });
    if (!this.resolve(handle)) throw Error('PERMISSION_DENIED');
    return handle;
  }
  resolve(raw: unknown): EryaPrincipal | null {
    if (!raw || typeof raw !== 'object') return null;
    const binding = this.bindings.get(raw);
    if (
      !binding ||
      binding.sender.isDestroyed() ||
      binding.sender.mainFrame !== binding.frame ||
      this.actors.get(binding.sender)?.id !== binding.actorId ||
      !this.trustedUrl(binding.sender.getURL())
    )
      return null;
    const window = this.host.windowFor(binding.sender);
    if (!window || window.isIncognito) return null;
    const workspaceId = this.host.workspaceFor(window.id);
    const parsed = eryaPrincipalSchema.safeParse({
      kind: 'erya-ui',
      actorId: binding.actorId,
      profileId: this.host.profileId(),
      workspaceId,
      windowId: String(window.id),
    });
    return parsed.success ? parsed.data : null;
  }
}
