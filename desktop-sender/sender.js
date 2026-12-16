const WebSocket = require('ws');
const screenshot = require('screenshot-desktop');
const { mouse, keyboard, screen, Button, Key } = require('@nut-tree-fork/nut-js');

const RELAY_WSS_URL = process.env.RELAY_WSS_URL || 'wss://display--remotedisplayservice--bx7zf5y4qymv.code.run';
const ACCESS_CODE = process.env.ACCESS_CODE || '';
const TARGET_FPS = Number(process.env.TARGET_FPS || 60);
const FRAME_INTERVAL_MS = Math.max(1, Math.floor(1000 / TARGET_FPS));

let capturing = false;
let ws;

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
      if (msg.action === 'down') {
        await mouse.pressButton(btn);
      } else if (msg.action === 'up') {
        await mouse.releaseButton(btn);
      } else if (msg.action === 'click') {
        await mouse.click(btn);
      }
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
    console.error('Input error:', err.message);
  }
}

async function streamLoop() {
  if (capturing) return;
  capturing = true;

  while (ws && ws.readyState === WebSocket.OPEN) {
    const start = Date.now();
    try {
      const jpgBuffer = await screenshot({ format: 'jpg' });
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(jpgBuffer, { binary: true });
      }
    } catch (err) {
      console.error('Capture error:', err.message);
    }

    const elapsed = Date.now() - start;
    const waitMs = Math.max(1, FRAME_INTERVAL_MS - elapsed);
    await new Promise((r) => setTimeout(r, waitMs));
  }

  capturing = false;
}

function connect() {
  ws = new WebSocket(RELAY_WSS_URL);
  ws.binaryType = 'arraybuffer';

  ws.on('open', () => {
    ws.send(JSON.stringify({ type: 'auth', role: 'sender', code: ACCESS_CODE }));
  });

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'auth_ok') {
      console.log('Authenticated with Northflank relay. Streaming screen...');
      streamLoop();
    } else if (msg.type === 'auth_fail') {
      console.error('Authentication failed. Check ACCESS_CODE.');
      ws.close();
    } else {
      handleRemoteCommand(msg);
    }
  });

  ws.on('close', () => {
    capturing = false;
    console.log('Disconnected. Reconnecting in 2s...');
    setTimeout(connect, 2000);
  });

  ws.on('error', (err) => {
    console.error('WebSocket error:', err.message);
  });
}

connect();
