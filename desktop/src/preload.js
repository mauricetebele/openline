const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('olm', {
  pair: (token, appUrl) => ipcRenderer.invoke('pair', { token, appUrl }),
  getDefaultUrl: () => ipcRenderer.invoke('getDefaultUrl'),
  alertOpen: () => ipcRenderer.send('alert-open'),
  alertDismiss: () => ipcRenderer.send('alert-dismiss'),
})
