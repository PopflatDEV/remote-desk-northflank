const WebSocket = require('ws');
const screenshot = require('screenshot-desktop');

const RELAY_WSS_URL = process.env.RELAY_WSS_URL || 'wss://YOUR-NORTHFLANK-ENDPOINT.code.run';
const ACCESS_CODE = process.env.ACCESS_CODE || 'change-me-in-northflank';
const TARGET_FPS = Number(process.env.TARGET_FPS || 60);
const FRAME_INTERVAL_MS = Math.floor(1000 / TARGET_FPS);

let capturing = false;
let ws;

function handleRemoteCommand(msg) {
  // Wire `msg` (`mouse`, `scroll`, `key`, `combo`) to your OS input injector:
  // - `mouse`: map normalized `msg.x` (0..1) and `msg.y` (0..1) to display width/height
  // - `key` / `combo`: map `msg.key` / `msg.code` (including F1..F12, Insert, Home, End, etc.)
  //   to your OS virtual key code and send down/up/press events.
  if (msg.type === 'mouse' || msg.type === 'key' || msg.type === 'combo') {
    // Replace with OS input library call (e.g., nut-js or Python pynput bridge)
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
      console.log('Authenticated with Northflank relay. Starting screen stream...');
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
    console.log('Disconnected from relay. Reconnecting in 2s...');
    setTimeout(connect, 2000);
  });

  ws.on('error', (err) => {
    console.error('WebSocket error:', err.message);
  });
}

connect();
