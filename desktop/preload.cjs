const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopWindow', {
  toggleMaximize: () => ipcRenderer.send('desktop-window:toggle-maximize'),
  setSidebarCollapsed: (collapsed) =>
    ipcRenderer.invoke('desktop-window:set-sidebar-collapsed', collapsed),
});
