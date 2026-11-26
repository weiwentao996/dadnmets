const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, Menu, screen, shell } = require('electron');

let mainWindow = null;
const WINDOW_ASPECT = 13 / 8;
const GAME_ONLY_ASPECT = 4 / 3;

function fillWorkArea(window) {
  if (window.__restoreBounds) {
    window.setBounds(window.__restoreBounds);
    window.__restoreBounds = null;
    return;
  }

  const workArea = screen.getDisplayMatching(window.getBounds()).workArea;
  const aspect = window.__sidebarCollapsed ? GAME_ONLY_ASPECT : WINDOW_ASPECT;
  let width = workArea.width;
  let height = Math.round(width / aspect);
  if (height > workArea.height) {
    height = workArea.height;
    width = Math.round(height * aspect);
  }

  window.__restoreBounds = window.getBounds();
  window.setBounds({
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width,
    height,
  });
}

function createWindow() {
  const workArea = screen.getPrimaryDisplay().workArea;
  const width = Math.min(workArea.width, Math.round(workArea.height * WINDOW_ASPECT));
  const height = Math.round(width / WINDOW_ASPECT);
  mainWindow = new BrowserWindow({
    width,
    height,
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    minWidth: 1040,
    minHeight: 640,
    show: false,
    frame: false,
    autoHideMenuBar: true,
    backgroundColor: '#121218',
    title: 'Dad N Me · 狂扁小朋友',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
      backgroundThrottling: false,
      spellcheck: false,
    },
  });

  Menu.setApplicationMenu(null);
  mainWindow.setAspectRatio(WINDOW_ASPECT);

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      fillWorkArea(mainWindow);
      event.preventDefault();
    } else if (input.key === 'F12') {
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    }
  });

  const devUrl = process.env.DADNME_DESKTOP_DEV_URL;
  if (devUrl) {
    const separator = devUrl.includes('?') ? '&' : '?';
    void mainWindow.loadURL(`${devUrl}${separator}desktop=1`);
  } else {
    const indexUrl = pathToFileURL(path.join(__dirname, '..', 'dist', 'index.html'));
    indexUrl.searchParams.set('desktop', '1');
    void mainWindow.loadURL(indexUrl.toString());
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

ipcMain.on('desktop-window:toggle-maximize', (event) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) return;
  fillWorkArea(window);
});

ipcMain.handle('desktop-window:set-sidebar-collapsed', (event, collapsed) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) return;

  const nextCollapsed = Boolean(collapsed);
  if (window.__sidebarCollapsed === nextCollapsed) return;
  window.__sidebarCollapsed = nextCollapsed;
  window.__restoreBounds = null;

  const aspect = nextCollapsed ? GAME_ONLY_ASPECT : WINDOW_ASPECT;
  const current = window.getBounds();
  const workArea = screen.getDisplayMatching(current).workArea;
  let height = Math.min(current.height, workArea.height);
  let width = Math.round(height * aspect);
  if (width > workArea.width) {
    width = workArea.width;
    height = Math.round(width / aspect);
  }

  const right = Math.min(current.x + current.width, workArea.x + workArea.width);
  const x = Math.max(workArea.x, right - width);
  const y = Math.max(workArea.y, Math.min(current.y, workArea.y + workArea.height - height));
  window.setAspectRatio(aspect);
  window.setBounds({ x, y, width, height });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
