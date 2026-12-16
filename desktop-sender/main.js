const path = require('path');
const { app, BrowserWindow, ipcMain } = require('electron');
const WebSocket = require('ws');
const screenshot = require('screenshot-desktop');
const { mouse, keyboard, screen, Button, Key } = require('@nut-tree-fork/nut-js');

mouse.config.autoDelayMs = 0;
keyboard.config.autoDelayMs = 0;

let mainWindow = null;
let ws = null;
let streaming = false;
let capturingFrame = false;
let streamTimer = null;
let framesSent = 0;
let cachedWidth = null;
let cachedHeight = null;

function sendStatus(status) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('status-update', { status, frames: framesSent });
  }
}

async function getScreenSize() {
  if (!cachedWidth || !cachedHeight) {
    cachedWidth = await screen.width();
    cachedHeight = await screen.height();
  }
  return { width: cachedWidth, height: cachedHeight };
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
      const { width, height } = await getScreenSize();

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
      if (msg.action === 'type' && typeof msg.text === 'string' && msg.text.length > 0) {
        await keyboard.type(msg.text);
        return;
      }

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

function startStreamLoop(fps) {
  stopStreamLoop();
  streaming = true;
  cachedWidth = null;
  cachedHeight = null;

  const clampedFps = Math.min(60, Math.max(1, Number(fps) || 60));
  const intervalMs = Math.max(8, Math.floor(1000 / clampedFps));

  const tick = async () => {
    if (!streaming || !ws || ws.readyState !== WebSocket.OPEN) return;
    if (capturingFrame) return;
    if (ws.bufferedAmount > 2 * 1024 * 1024) return;

    capturingFrame = true;
    try {
      const jpgBuffer = await screenshot({ format: 'jpg' });
      if (streaming && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(jpgBuffer, { binary: true });
        framesSent += 1;
        if (framesSent % 15 === 0) sendStatus('Streaming');
      }
    } catch (err) {
      sendStatus(`Capture error: ${err.message}`);
    } finally {
      capturingFrame = false;
    }
  };

  tick();
  streamTimer = setInterval(tick, intervalMs);
}

function stopStreamLoop() {
  streaming = false;
  if (streamTimer) {
    clearInterval(streamTimer);
    streamTimer = null;
  }
}

function stopConnection() {
  stopStreamLoop();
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
        startStreamLoop(fps);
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
    stopStreamLoop();
    sendStatus('Disconnected');
  });

  ws.on('error', (err) => {
    stopStreamLoop();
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
