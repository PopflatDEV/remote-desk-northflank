const authOverlay = document.getElementById('auth-overlay');
const authForm = document.getElementById('auth-form');
const codeInput = document.getElementById('code-input');
const authStatus = document.getElementById('auth-status');
const workspace = document.getElementById('workspace');
const canvas = document.getElementById('screen-canvas');
const ctx = canvas.getContext('2d', { alpha: false });
const fpsBadge = document.getElementById('fps-badge');
const keyCatcher = document.getElementById('hw-key-catcher');
const extKeyboard = document.getElementById('ext-keyboard');

const wsProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
const ws = new WebSocket(`${wsProtocol}//${location.host}`);
ws.binaryType = 'arraybuffer';

let isAuthed = false;
let frameCount = 0;
let lastFpsTick = performance.now();
let lastMoveSend = 0;
let downPoint = null;
const activeModifiers = new Set();

const EXT_KEY_ROWS = [
  ['Esc', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'],
  ['Tab', 'Insert', 'Delete', 'Home', 'End', 'PageUp', 'PageDown', 'PrintScreen', 'ScrollLock', 'Pause'],
  ['Control', 'Alt', 'Meta', 'Shift', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'ContextMenu', 'NumLock', 'CapsLock']
];

function sendControl(payload) {
  if (isAuthed && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function buildExtendedKeyboard() {
  extKeyboard.innerHTML = '';
  const modSet = new Set(['Control', 'Alt', 'Meta', 'Shift']);

  EXT_KEY_ROWS.forEach((row) => {
    const rowEl = document.createElement('div');
    rowEl.className = 'kb-row';

    row.forEach((keyName) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'kb-key';
      btn.textContent = keyName;

      if (modSet.has(keyName)) {
        btn.addEventListener('click', () => {
          if (activeModifiers.has(keyName)) {
            activeModifiers.delete(keyName);
            btn.classList.remove('active-mod');
            sendControl({ type: 'key', action: 'up', key: keyName });
          } else {
            activeModifiers.add(keyName);
            btn.classList.add('active-mod');
            sendControl({ type: 'key', action: 'down', key: keyName });
          }
        });
      } else {
        btn.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          sendControl({
            type: 'key',
            action: 'press',
            key: keyName,
            modifiers: Array.from(activeModifiers)
          });
        });
      }
      rowEl.appendChild(btn);
    });

    extKeyboard.appendChild(rowEl);
  });
}

buildExtendedKeyboard();

authForm.addEventListener('submit', (e) => {
  e.preventDefault();
  authStatus.textContent = 'Checking access code...';
  const payload = JSON.stringify({ type: 'auth', role: 'viewer', code: codeInput.value });
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(payload);
  } else {
    ws.addEventListener('open', () => ws.send(payload), { once: true });
  }
});

ws.addEventListener('message', async (event) => {
  if (typeof event.data === 'string') {
    const msg = JSON.parse(event.data);
    if (msg.type === 'auth_ok') {
      isAuthed = true;
      authOverlay.classList.add('hidden');
      workspace.classList.remove('hidden');
      keyCatcher.focus({ preventScroll: true });
    } else if (msg.type === 'auth_fail') {
      authStatus.textContent = 'Wrong access code.';
    }
    return;
  }

  if (!isAuthed) return;

  const blob = new Blob([event.data], { type: 'image/jpeg' });
  const bitmap = await createImageBitmap(blob);
  if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  frameCount += 1;
  const now = performance.now();
  if (now - lastFpsTick >= 1000) {
    fpsBadge.textContent = `${frameCount} FPS`;
    frameCount = 0;
    lastFpsTick = now;
  }
});

function getNormalizedCoords(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const nx = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  const ny = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
  return { x: nx, y: ny };
}

canvas.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  try { canvas.setPointerCapture(e.pointerId); } catch {}
  keyCatcher.focus({ preventScroll: true });
  const pt = getNormalizedCoords(e.clientX, e.clientY);
  if (!pt) return;
  downPoint = pt;
  const button = e.button === 2 ? 'right' : 'left';
  sendControl({ type: 'mouse', action: 'down', button, x: pt.x, y: pt.y });
});

canvas.addEventListener('pointermove', (e) => {
  const now = performance.now();
  if (now - lastMoveSend < 12) return;
  lastMoveSend = now;
  const pt = getNormalizedCoords(e.clientX, e.clientY);
  if (!pt) return;
  sendControl({ type: 'mouse', action: 'move', x: pt.x, y: pt.y });
});

function finishPointer(e, isCancel = false) {
  const pt = getNormalizedCoords(e.clientX, e.clientY) || downPoint;
  const button = e.button === 2 ? 'right' : 'left';
  if (pt) {
    sendControl({ type: 'mouse', action: 'up', button, x: pt.x, y: pt.y });
    if (!isCancel && downPoint) {
      const dist = Math.hypot(pt.x - downPoint.x, pt.y - downPoint.y);
      if (dist < 0.015) {
        sendControl({ type: 'mouse', action: 'click', button, x: pt.x, y: pt.y });
      }
    }
  }
  downPoint = null;
}

canvas.addEventListener('pointerup', (e) => finishPointer(e, false));
canvas.addEventListener('pointercancel', (e) => finishPointer(e, true));

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  sendControl({ type: 'scroll', deltaX: e.deltaX, deltaY: e.deltaY });
}, { passive: false });

document.addEventListener('keydown', (e) => {
  if (!isAuthed) return;
  if (e.key === 'Unidentified' && e.target === keyCatcher) return;
  e.preventDefault();
  sendControl({
    type: 'key',
    action: 'down',
    key: e.key,
    code: e.code
  });
});

document.addEventListener('keyup', (e) => {
  if (!isAuthed) return;
  if (e.key === 'Unidentified' && e.target === keyCatcher) return;
  e.preventDefault();
  sendControl({
    type: 'key',
    action: 'up',
    key: e.key,
    code: e.code
  });
});

keyCatcher.addEventListener('input', () => {
  if (!isAuthed) return;
  const val = keyCatcher.value;
  if (!val) return;
  for (const ch of val) {
    sendControl({ type: 'key', action: 'type', text: ch });
  }
  keyCatcher.value = '';
});

document.getElementById('toggle-ios-kb').addEventListener('click', () => {
  keyCatcher.focus({ preventScroll: true });
});

document.getElementById('toggle-ext-kb').addEventListener('click', () => {
  extKeyboard.classList.toggle('hidden');
});

document.getElementById('right-click-btn').addEventListener('click', () => {
  sendControl({ type: 'mouse', action: 'click', button: 'right' });
});

document.getElementById('ctrl-alt-del-btn').addEventListener('click', () => {
  sendControl({ type: 'combo', keys: ['Control', 'Alt', 'Delete'] });
});
