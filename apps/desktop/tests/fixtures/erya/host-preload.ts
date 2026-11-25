/** 仅隔离测试页面使用；产品preload不导入此文件。 */
import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('eryaTest', {
  invoke: (channel: string, request: unknown) => {
    if (!channel.startsWith('erya.') && channel !== 'fixture.context') throw Error('not-allowed');
    return ipcRenderer.invoke(channel, request) as Promise<unknown>;
  },
});
