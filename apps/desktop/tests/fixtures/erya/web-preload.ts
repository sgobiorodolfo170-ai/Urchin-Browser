/** 仅 F005 L1 网页写测试宿主使用；产品 preload 不导入此文件。 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('eryaTest', {
  invoke: (channel: string, request: unknown) => {
    if (channel !== 'fixture.command') throw Error('not-allowed');
    return ipcRenderer.invoke(channel, request) as Promise<unknown>;
  },
});
