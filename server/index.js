const http = require('http');
const path = require('path');
const express = require('express');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const ACCESS_CODE = process.env.ACCESS_CODE || 'change-me-in-northflank';

const app = express();
app.use(express.static(path.join(__dirname, '../public')));

app.get('/health', (_req, res) => {
  res.status(200).json({ ok: true });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 15 * 1024 * 1024 });

let senderSocket = null;
const authedViewers = new Set();

wss.on('connection', (ws) => {
  ws.role = null;
  ws.authed = false;

  ws.on('message', (data, isBinary) => {
    // Binary frames are screen captures sent from the computer to authenticated iPad viewers
    if (isBinary) {
      if (ws.role === 'sender' && ws.authed) {
        for (const viewer of authedViewers) {
          if (viewer.readyState === viewer.OPEN) {
            viewer.send(data, { binary: true });
          }
        }
      }
      return;
    }

    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }

    if (msg.type === 'auth') {
      if (msg.code === ACCESS_CODE) {
        ws.authed = true;
        ws.role = msg.role === 'sender' ? 'sender' : 'viewer';
        if (ws.role === 'sender') {
          senderSocket = ws;
        } else {
          authedViewers.add(ws);
        }
        ws.send(JSON.stringify({ type: 'auth_ok', role: ws.role }));
      } else {
        ws.send(JSON.stringify({ type: 'auth_fail' }));
        ws.close(4001, 'Unauthorized');
      }
      return;
    }

    if (!ws.authed) return;

    // Forward input events from iPad viewer to the computer sender
    if (ws.role === 'viewer' && senderSocket && senderSocket.readyState === senderSocket.OPEN) {
      senderSocket.send(JSON.stringify(msg));
    }
  });

  ws.on('close', () => {
    if (ws === senderSocket) senderSocket = null;
    authedViewers.delete(ws);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Relay listening on port ${PORT}`);
});
