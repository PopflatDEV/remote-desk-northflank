const authOverlay = document.getElementById('auth-overlay');
const authForm = document.getElementById('auth-form');
const codeInput = document.getElementById('code-input');
const authStatus = document.getElementById('auth-status');
const workspace = document.getElementById('workspace');
const stage = document.getElementById('stage');
const canvas = document.getElementById('screen-canvas');
const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
const virtualCursor = document.getElementById('virtual-cursor');
const fpsBadge = document.getElementById('fps-badge');
const keyCatcher = document.getElementById('hw-key-catcher');
const extKeyboard = document.getElementById('ext-keyboard');
const autoConnectBtn = document.getElementById('autoconnect-btn');
const audioBtn = document.getElementById('audio-btn');
const fullscreenBtn = document.getElementById('fullscreen-btn');

const wsProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
let ws = null;
let autoConnect = true;
let savedCode = '';
let reconnectTimer = null;
let isAuthed = false;
let decodingFrame = false;
let frameCount = 0;
let lastFpsTick = performance.now();
let lastMoveSend = 0;
let downPoint = null;
let cursorNorm = { x: 0.5, y: 0.5 };
const activeModifiers = new Set();
const heldCodes = new Set();

let audioEnabled = false;
let audioEl = null;
let sourceBuffer = null;
const audioQueue = [];

const EXT_KEY_ROWS = [
  ['Esc', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'],
  ['Tab', 'Insert', 'Delete', 'Home', 'End', 'PageUp', 'PageDown', 'PrintScreen', 'Pause'],
  ['Control', 'Alt', 'Meta', 'Shift', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'CapsLock']
];

function sendControl(payload) {
  if (isAuthed && ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

autoConnectBtn.addEventListener('click', () => {
  autoConnect = !autoConnect;
  autoConnectBtn.textContent = `AutoConnect: ${autoConnect ? 'ON' : 'OFF'}`;
  autoConnectBtn.classList.toggle('active-mod', autoConnect);
  if (!autoConnect && reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
});

audioBtn.addEventListener('click', async () => {
  audioEnabled = !audioEnabled;
  audioBtn.textContent = `Sound: ${audioEnabled ? 'ON' : 'OFF'}`;
  audioBtn.classList.toggle('active-mod', audioEnabled);
  if (audioEnabled) {
    if (!audioEl && 'MediaSource' in window) {
      audioEl = new Audio();
      const ms = new MediaSource();
      audioEl.src = URL.createObjectURL(ms);
      ms.addEventListener('sourceopen', () => {
        sourceBuffer = ms.addSourceBuffer('audio/webm; codecs="opus"');
        sourceBuffer.mode = 'sequence';
        sourceBuffer.addEventListener('updateend', () => {
          if (!sourceBuffer.updating && audioQueue.length > 0) {
            sourceBuffer.appendBuffer(audioQueue.shift());
          }
        });
      });
    }
    if (audioEl) try { await audioEl.play(); } catch {}
  } else if (audioEl) {
    audioEl.pause();
  }
});

fullscreenBtn.addEventListener('click', () => {
  const toolbar = document.querySelector('.toolbar');
  const isHidden = toolbar.style.display === 'none';
  toolbar.style.display = isHidden ? 'flex' : 'none';
  if (!isHidden && document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen().catch(() => {});
  } else if (isHidden && document.exitFullscreen && document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
  updateCursorVisual();
});

function getRenderedImageRect() {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height || !canvas.width || !canvas.height) return rect;
  const canvasRatio = rect.width / rect.height;
  const imageRatio = canvas.width / canvas.height;
  if (imageRatio > canvasRatio) {
    const h = rect.width / imageRatio;
    return { left: rect.left, top: rect.top + (rect.height - h) / 2, width: rect.width, height: h };
  }
  const w = rect.height * imageRatio;
  return { left: rect.left + (rect.width - w) / 2, top: rect.top, width: w, height: rect.height };
}

function getNormalizedCoords(clientX, clientY) {
  const imgRect = getRenderedImageRect();
  if (!imgRect.width || !imgRect.height) return null;
  return {
    x: Math.min(1, Math.max(0, (clientX - imgRect.left) / imgRect.width)),
    y: Math.min(1, Math.max(0, (clientY - imgRect.top) / imgRect.height))
  };
}

function updateCursorVisual() {
  const imgRect = getRenderedImageRect();
  const stageRect = stage.getBoundingClientRect();
  if (!imgRect.width || !imgRect.height) return;
  virtualCursor.classList.remove('hidden');
  virtualCursor.style.left = `${(imgRect.left - stageRect.left) + cursorNorm.x * imgRect.width}px`;
  virtualCursor.style.top = `${(imgRect.top - stageRect.top) + cursorNorm.y * imgRect.height}px`;
}

function connectRelay() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  ws = new WebSocket(`${wsProtocol}//${location.host}`);
  ws.binaryType = 'arraybuffer';

  ws.addEventListener('open', () => {
    if (savedCode) {
      ws.send(JSON.stringify({ type: 'auth', role: 'viewer', code: savedCode }));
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
      } else if (msg.type === 'cursor') {
        cursorNorm = { x: msg.x, y: msg.y };
        updateCursorVisual();
      }
      return;
    }

    if (!isAuthed) return;
    const bytes = new Uint8Array(event.data);
    if (bytes.length < 2) return;
    const packetType = bytes[0];
    const payload = bytes.subarray(1);

    if (packetType === 2) {
      if (audioEnabled && sourceBuffer) {
        if (!sourceBuffer.updating && audioQueue.length === 0) {
          try { sourceBuffer.appendBuffer(payload.slice().buffer); } catch {}
        } else {
          audioQueue.push(payload.slice().buffer);
        }
      }
      return;
    }

    if (packetType === 1) {
      if (decodingFrame) return;
      decodingFrame = true;
      try {
        const blob = new Blob([payload], { type: 'image/jpeg' });
        const bitmap = await createImageBitmap(blob);
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          updateCursorVisual();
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
      } finally {
        decodingFrame = false;
      }
    }
  });

  ws.addEventListener('close', () => {
    isAuthed = false;
    if (autoConnect && savedCode) {
      fpsBadge.textContent = 'Reconnecting...';
      reconnectTimer = setTimeout(connectRelay, 1500);
    }
  });
}

authForm.addEventListener('submit', (e) => {
  e.preventDefault();
  savedCode = codeInput.value;
  authStatus.textContent = 'Checking access code...';
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    connectRelay();
  } else {
    ws.send(JSON.stringify({ type: 'auth', role: 'viewer', code: savedCode }));
  }
});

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
          sendControl({ type: 'key', action: 'down', key: keyName });
        });
        btn.addEventListener('pointerup', (e) => {
          e.preventDefault();
          sendControl({ type: 'key', action: 'up', key: keyName });
        });
      }
      rowEl.appendChild(btn);
    });
    extKeyboard.appendChild(rowEl);
  });
}
buildExtendedKeyboard();

canvas.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  try { canvas.setPointerCapture(e.pointerId); } catch {}
  keyCatcher.focus({ preventScroll: true });
  const pt = getNormalizedCoords(e.clientX, e.clientY);
  if (!pt) return;
  downPoint = pt;
  cursorNorm = pt;
  updateCursorVisual();
  const button = e.button === 2 ? 'right' : 'left';
  sendControl({ type: 'mouse', action: 'down', button, x: pt.x, y: pt.y });
});

canvas.addEventListener('pointermove', (e) => {
  const now = performance.now();
  if (now - lastMoveSend < 8) return;
  lastMoveSend = now;
  const pt = getNormalizedCoords(e.clientX, e.clientY);
  if (!pt) return;
  cursorNorm = pt;
  updateCursorVisual();
  sendControl({ type: 'mouse', action: 'move', x: pt.x, y: pt.y });
});

function finishPointer(e, isCancel = false) {
  const pt = getNormalizedCoords(e.clientX, e.clientY) || downPoint;
  const button = e.button === 2 ? 'right' : 'left';
  if (pt) {
    sendControl({ type: 'mouse', action: 'up', button, x: pt.x, y: pt.y });
    if (!isCancel && downPoint && Math.hypot(pt.x - downPoint.x, pt.y - downPoint.y) < 0.012) {
      sendControl({ type: 'mouse', action: 'click', button, x: pt.x, y: pt.y });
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
  if (e.repeat || heldCodes.has(e.code)) return;
  heldCodes.add(e.code);
  sendControl({ type: 'key', action: 'down', key: e.key, code: e.code });
});

document.addEventListener('keyup', (e) => {
  if (!isAuthed) return;
  if (e.key === 'Unidentified' && e.target === keyCatcher) return;
  e.preventDefault();
  heldCodes.delete(e.code);
  sendControl({ type: 'key', action: 'up', key: e.key, code: e.code });
});

keyCatcher.addEventListener('input', () => {
  if (!isAuthed || !keyCatcher.value) return;
  for (const ch of keyCatcher.value) {
    sendControl({ type: 'key', action: 'type', text: ch });
  }
  keyCatcher.value = '';
});

document.getElementById('toggle-ios-kb').addEventListener('click', () => keyCatcher.focus({ preventScroll: true }));
document.getElementById('toggle-ext-kb').addEventListener('click', () => extKeyboard.classList.toggle('hidden'));
document.getElementById('right-click-btn').addEventListener('click', () => sendControl({ type: 'mouse', action: 'click', button: 'right' }));
document.getElementById('ctrl-alt-del-btn').addEventListener('click', () => sendControl({ type: 'combo', keys: ['Control', 'Alt', 'Delete'] }));
