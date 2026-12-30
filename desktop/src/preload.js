const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('olm', {
  pair: (token, appUrl) => ipcRenderer.invoke('pair', { token, appUrl }),
  getDefaultUrl: () => ipcRenderer.invoke('getDefaultUrl'),
  alertOpen: () => ipcRenderer.send('alert-open'),
  alertDismiss: () => ipcRenderer.send('alert-dismiss'),
  chatReload: () => ipcRenderer.send('chat-reload'),
  chatOpenExternal: () => ipcRenderer.send('chat-open-external'),
  chatSetUrl: (url) => ipcRenderer.invoke('chat-set-url', url),
  checkUpdates: () => ipcRenderer.send('check-updates'),
  toastOpen: () => ipcRenderer.send('toast-open'),
})
