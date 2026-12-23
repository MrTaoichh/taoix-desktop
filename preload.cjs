'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('taoix', {
  bootstrap: () => invoke('app:bootstrap'),
  saveSettings: (patch) => invoke('settings:save', patch),
  getSettings: () => invoke('settings:get'),
  testApi: (draft) => invoke('api:test', draft),
  fetchModels: (draft) => invoke('api:fetchModels', draft),
  listThreads: () => invoke('threads:list'),
  createThread: (input) => invoke('threads:create', input || {}),
  getThread: (id) => invoke('threads:get', id),
  updateThread: (id, patch) => invoke('threads:update', { id, patch }),
  deleteThread: (id) => invoke('threads:delete', id),
  chooseDirectory: () => invoke('dialog:chooseDirectory'),
  chooseFiles: () => invoke('dialog:chooseFiles'),
  sendChat: (threadId, text) => invoke('chat:send', { threadId, text }),
  stopChat: (threadId) => invoke('chat:stop', threadId),
  respondApproval: (requestId, approved) =>
    invoke('approval:respond', { requestId, approved }),
  getGitInfo: (threadId) => invoke('workspace:gitInfo', threadId),
  listFiles: (threadId) => invoke('workspace:files', threadId),
  readFile: (threadId, filePath) => invoke('workspace:readFile', { threadId, filePath }),
  openPath: (threadId, filePath) => invoke('workspace:openPath', { threadId, filePath }),
  openExternal: (url) => invoke('system:openExternal', url),
  minimizeWindow: () => invoke('window:minimize'),
  toggleMaximize: () => invoke('window:toggleMaximize'),
  closeWindow: () => invoke('window:close'),
  isMaximized: () => invoke('window:isMaximized'),
  openDataDir: () => invoke('app:openDataDir'),
  quit: () => invoke('app:quit'),
  onEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('taoix:event', listener);
    return () => ipcRenderer.removeListener('taoix:event', listener);
  },
});
