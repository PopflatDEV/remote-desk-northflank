const path = require('path');
const { app, BrowserWindow, ipcMain } = require('electron');
const WebSocket = require('ws');
const screenshot = require('screenshot-desktop');
const { mouse, keyboard, screen, Button, Key } = require('@nut-tree-fork/nut-js');

let mainWindow = null;
let ws = null;
let streaming = false;
let framesSent = 0;

function sendStatus(status) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('status-update', { status, frames: framesSent });
  }
}

function mapKey(msg) {
  const k = msg.key || msg.code;
  const table = {
    Escape: Key.Escape,
    Esc: Key.Escape,
    Tab: Key.Tab,
    Enter: Key.Return,
    Backspace: Key.Backspace,
    Delete: Key.Delete,
    Insert: Key.Insert,
    Home: Key.Home,
    End: Key.End,
    PageUp: Key.PageUp,
    PageDown: Key.PageDown,
    ArrowUp: Key.Up,
    ArrowDown: Key.Down,
    ArrowLeft: Key.Left,
    ArrowRight: Key.Right,
    F1: Key.F1,
    F2: Key.F2,
    F3: Key.F3,
    F4: Key.F4,
    F5: Key.F5,
    F6: Key.F6,
    F7: Key.F7,
    F8: Key.F8,
    F9: Key.F9,
    F10: Key.F10,
    F11: Key.F11,
    F12: Key.F12,
    Control: Key.LeftControl,
    Alt: Key.LeftAlt,
    Shift: Key.LeftShift,
    Meta: Key.LeftSuper,
    CapsLock: Key.CapsLock,
    PrintScreen: Key.Print,
    Pause: Key.Pause
  };
  return table[k] || table[msg.code] || null;
}

async function handleRemoteCommand(msg) {
  try {
    if (msg.type === 'mouse') {
      const width = await screen.width();
      const height = await screen.height();

      if (typeof msg.x === 'number' && typeof msg.y === 'number') {
        await mouse.setPosition({
          x: Math.round(msg.x * width),
          y: Math.round(msg.y * height)
        });
      }

      const btn = msg.button === 'right' ? Button.RIGHT : Button.LEFT;
      if (msg.action === 'down') await mouse.pressButton(btn);
      else if (msg.action === 'up') await mouse.releaseButton(btn);
      else if (msg.action === 'click') await mouse.click(btn);
      return;
    }

    if (msg.type === 'scroll') {
      if (msg.deltaY > 0) await mouse.scrollDown(Math.min(10, Math.ceil(Math.abs(msg.deltaY) / 40)));
      if (msg.deltaY < 0) await mouse.scrollUp(Math.min(10, Math.ceil(Math.abs(msg.deltaY) / 40)));
      if (msg.deltaX > 0) await mouse.scrollRight(Math.min(10, Math.ceil(Math.abs(msg.deltaX) / 40)));
      if (msg.deltaX < 0) await mouse.scrollLeft(Math.min(10, Math.ceil(Math.abs(msg.deltaX) / 40)));
      return;
    }

    if (msg.type === 'key') {
      const mapped = mapKey(msg);
      if (mapped) {
        if (msg.action === 'down') await keyboard.pressKey(mapped);
        else if (msg.action === 'up') await keyboard.releaseKey(mapped);
        else if (msg.action === 'press') await keyboard.type(mapped);
      } else if (msg.action === 'down' && typeof msg.key === 'string' && msg.key.length === 1) {
        await keyboard.type(msg.key);
      }
      return;
    }

    if (msg.type === 'combo' && Array.isArray(msg.keys)) {
      const mappedKeys = msg.keys.map((name) => mapKey({ key: name })).filter(Boolean);
      if (mappedKeys.length > 0) {
        await keyboard.pressKey(...mappedKeys);
        await keyboard.releaseKey(...mappedKeys);
      }
    }
  } catch (err) {
    sendStatus(`Input error: ${err.message}`);
  }
}

async function streamLoop(fps) {
  if (streaming) return;
  streaming = true;
  const intervalMs = Math.max(1, Math.floor(1000 / Math.min(60, Math.max(1, fps))));

  while (streaming && ws && ws.readyState === WebSocket.OPEN) {
    const start = Date.now();
    try {
      const jpgBuffer = await screenshot({ format: 'jpg' });
      if (streaming && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(jpgBuffer, { binary: true });
        framesSent += 1;
        if (framesSent % 10 === 0) sendStatus('Streaming');
      }
    } catch (err) {
      sendStatus(`Capture error: ${err.message}`);
    }

    const elapsed = Date.now() - start;
    await new Promise((r) => setTimeout(r, Math.max(1, intervalMs - elapsed)));
  }

  streaming = false;
}

function stopConnection() {
  streaming = false;
  if (ws) {
    ws.removeAllListeners();
    ws.close();
    ws = null;
  }
  sendStatus('Disconnected');
}

ipcMain.on('start-stream', (_event, { url, code, fps }) => {
  stopConnection();
  framesSent = 0;

  if (!url || !url.startsWith('wss://')) {
    sendStatus('Enter a valid wss:// URL from Northflank.');
    return;
  }
  if (!code) {
    sendStatus('Enter your ACCESS_CODE.');
    return;
  }

  sendStatus('Connecting...');
  ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';

  ws.on('open', () => {
    ws.send(JSON.stringify({ type: 'auth', role: 'sender', code }));
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'auth_ok') {
        sendStatus('Streaming');
        streamLoop(fps);
      } else if (msg.type === 'auth_fail') {
        sendStatus('Invalid access code.');
        stopConnection();
      } else {
        handleRemoteCommand(msg);
      }
    } catch {
      // Ignore non-JSON control messages
    }
  });

  ws.on('close', () => {
    streaming = false;
    sendStatus('Disconnected');
  });

  ws.on('error', (err) => {
    streaming = false;
    sendStatus(`Connection error: ${err.message}`);
  });
});

ipcMain.on('stop-stream', () => {
  stopConnection();
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 440,
    height: 430,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  stopConnection();
  if (process.platform !== 'darwin') app.quit();
});
