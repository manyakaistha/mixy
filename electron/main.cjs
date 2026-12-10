/**
 * Mixy desktop shell (Electron).
 *
 * Serves the built web app (dist/) from a privileged `app://mixy/` origin instead of file://, so the
 * page is a secure context with a stable origin: WebCodecs MP4 export, module Web Workers (scan
 * detection, pdf.js), the File System Access folder picker and IndexedDB persistence all behave
 * exactly as in Chrome. Nothing is fetched from the network; external links open in the browser.
 */
const { app, BrowserWindow, Menu, net, protocol, shell, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const SCHEME = 'app';
const HOST = 'mixy';
const ORIGIN = `${SCHEME}://${HOST}`;
const DIST = path.join(__dirname, '..', 'dist');

protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
  },
]);

// Tests point the profile and downloads at throwaway folders.
if (process.env.MIXY_USER_DATA) app.setPath('userData', process.env.MIXY_USER_DATA);

function serveDist() {
  protocol.handle(SCHEME, (req) => {
    const url = new URL(req.url);
    if (url.host !== HOST) return new Response('Not found', { status: 404 });
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(DIST, rel));
    if (!file.startsWith(DIST + path.sep)) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(fs.existsSync(file) ? file : path.join(DIST, 'index.html')).toString());
  });
}

/** Save downloads (PDF, MP4, .zip) into ~/Downloads without a dialog, like a browser, never overwriting. */
function handleDownloads() {
  const dir = process.env.MIXY_DOWNLOAD_DIR || app.getPath('downloads');
  session.defaultSession.on('will-download', (_event, item) => {
    const name = item.getFilename();
    const ext = path.extname(name);
    const base = path.basename(name, ext);
    let target = path.join(dir, name);
    for (let n = 1; fs.existsSync(target); n++) target = path.join(dir, `${base} (${n})${ext}`);
    item.setSavePath(target);
    item.once('done', (_e, state) => {
      if (state === 'completed' && !process.env.MIXY_DOWNLOAD_DIR) app.addRecentDocument(target);
    });
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 760,
    minHeight: 600,
    title: 'Mixy',
    backgroundColor: '#f3efe6',
    show: false,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => win.show());

  // Stay on our origin; anything else (help links) opens in the user's browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(ORIGIN)) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });

  win.loadURL(`${ORIGIN}/index.html`);
  return win;
}

function buildMenu() {
  const template = [
    { role: 'appMenu' },
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [{ label: 'Open Downloads Folder', click: () => shell.openPath(app.getPath('downloads')) }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  serveDist();
  handleDownloads();
  buildMenu();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
