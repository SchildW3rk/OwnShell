import { app, BrowserWindow } from 'electron';
import path from 'node:path';

export function showMongoDestination(
  parent: BrowserWindow,
  destination: string,
  language: 'de' | 'en'
): Promise<boolean> {
  if (parent.isDestroyed() || !parent.isVisible()) return Promise.resolve(false);

  const prompt = new BrowserWindow({
    parent,
    modal: true,
    show: false,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    width: 460,
    height: 300,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: ['--ownshell-mongo-prompt'],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: false,
    },
  });
  const contents = prompt.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());

  // Only this modal's main frame can approve its destination, never the requesting renderer.
  return new Promise((resolve) => {
    let allowed = false;
    const close = () => {
      if (!prompt.isDestroyed()) prompt.destroy();
    };
    const startup = setTimeout(close, 15000);
    parent.once('hide', close);
    parent.webContents.once('did-start-navigation', close);
    parent.webContents.once('render-process-gone', close);
    contents.once('render-process-gone', close);
    contents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') close();
    });
    prompt.once('closed', () => {
      clearTimeout(startup);
      parent.removeListener('hide', close);
      if (!parent.isDestroyed()) {
        parent.webContents.removeListener('did-start-navigation', close);
        parent.webContents.removeListener('render-process-gone', close);
      }
      resolve(allowed && !parent.isDestroyed() && parent.isVisible());
    });
    contents.ipc.handleOnce('mongodb:destination', () => ({ destination, language }));
    contents.ipc.once('mongodb:destination-ready', (event, height: unknown) => {
      if (
        event.senderFrame !== contents.mainFrame ||
        typeof height !== 'number' ||
        !Number.isFinite(height)
      ) {
        return close();
      }
      clearTimeout(startup);
      // macOS changes a sheet's height when attaching it to its parent.
      prompt.show();
      prompt.setSize(460, Math.min(500, Math.max(180, Math.ceil(height))));
    });
    contents.ipc.once('mongodb:destination-answer', (event, answer: unknown) => {
      allowed = event.senderFrame === contents.mainFrame && prompt.isVisible() && answer === true;
      close();
    });
    const url =
      !app.isPackaged && process.env.VITE_DEV_SERVER_URL
        ? process.env.VITE_DEV_SERVER_URL
        : 'ownshell://app/index.html';
    void prompt.loadURL(url).catch(close);
  });
}
