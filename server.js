const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const NO_TUNNEL = process.argv.includes('--no-tunnel') || process.env.NO_TUNNEL === '1';
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/** @type {Map<string, Map<string, { ws: WebSocket, peerId: string, name: string, streams: any[], isAlive: boolean }>>} */
const rooms = new Map();
let nextGuestNumber = 1;
let currentTunnelUrl = null;
let tunnelProcess = null;

function getRoom(roomId) {
  let room = rooms.get(roomId);
  if (!room) {
    room = new Map();
    rooms.set(roomId, room);
  }
  return room;
}

function sanitizeRoomId(raw) {
  const cleaned = String(raw || 'geral')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 40);
  return cleaned || 'geral';
}

function sanitizeName(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 32);
  return cleaned;
}

function sendJson(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastRoom(roomId, payload, excludePeerId = null) {
  const room = rooms.get(roomId);
  if (!room) return;
  const serialized = JSON.stringify(payload);
  for (const [peerId, peer] of room.entries()) {
    if (peerId !== excludePeerId && peer.ws.readyState === WebSocket.OPEN) {
      peer.ws.send(serialized);
    }
  }
}

function serializePeer(peer) {
  return {
    peerId: peer.peerId,
    name: peer.name,
    streams: peer.streams,
  };
}

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (reqUrl.pathname === '/api/status') {
    let totalPeers = 0;
    for (const room of rooms.values()) {
      totalPeers += room.size;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(
      JSON.stringify({
        tunnelUrl: currentTunnelUrl,
        rooms: rooms.size,
        participants: totalPeers,
      })
    );
    return;
  }

  let relativePath = decodeURIComponent(reqUrl.pathname);
  if (relativePath === '/') {
    relativePath = '/index.html';
  }

  const safePath = path.normalize(relativePath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Acesso negado');
    return;
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      if (err.code === 'ENOENT') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Arquivo não encontrado');
      } else {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Erro interno do servidor');
      }
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    res.end(content);
  });
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws, req) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const roomId = sanitizeRoomId(reqUrl.searchParams.get('sala'));
  const requestedName = sanitizeName(reqUrl.searchParams.get('nome'));

  const peerId = crypto.randomUUID();
  const defaultName = requestedName || `Pessoa ${nextGuestNumber++}`;
  const room = getRoom(roomId);

  const peer = {
    ws,
    peerId,
    name: defaultName,
    streams: [],
    isAlive: true,
  };

  const existingPeers = Array.from(room.values()).map(serializePeer);
  room.set(peerId, peer);

  sendJson(ws, {
    type: 'welcome',
    peerId,
    roomId,
    name: peer.name,
    peers: existingPeers,
    tunnelUrl: currentTunnelUrl,
  });

  broadcastRoom(
    roomId,
    {
      type: 'peer-joined',
      peer: serializePeer(peer),
    },
    peerId
  );

  ws.on('pong', () => {
    peer.isAlive = true;
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'ping': {
        peer.isAlive = true;
        sendJson(ws, { type: 'pong' });
        break;
      }

      case 'rename': {
        const nextName = sanitizeName(msg.name);
        if (!nextName || nextName === peer.name) return;
        peer.name = nextName;
        broadcastRoom(roomId, {
          type: 'peer-renamed',
          peerId,
          name: peer.name,
        });
        break;
      }

      case 'streams-update': {
        if (!Array.isArray(msg.streams)) return;
        peer.streams = msg.streams
          .filter((s) => s && typeof s.streamId === 'string')
          .slice(0, 6)
          .map((s) => ({
            streamId: s.streamId,
            kind: s.kind === 'screen' ? 'screen' : 'camera',
            hasAudio: Boolean(s.hasAudio),
            hasVideo: s.hasVideo !== false,
            label: sanitizeName(s.label) || (s.kind === 'screen' ? 'Tela' : 'Câmera'),
          }));

        broadcastRoom(
          roomId,
          {
            type: 'peer-streams',
            peerId,
            streams: peer.streams,
          },
          peerId
        );
        break;
      }

      case 'signal': {
        const target = room.get(msg.targetId);
        if (!target || !msg.data) return;
        sendJson(target.ws, {
          type: 'signal',
          fromId: peerId,
          data: msg.data,
        });
        break;
      }
    }
  });

  ws.on('close', () => {
    const currentRoom = rooms.get(roomId);
    if (!currentRoom) return;
    currentRoom.delete(peerId);
    if (currentRoom.size === 0) {
      rooms.delete(roomId);
    } else {
      broadcastRoom(roomId, {
        type: 'peer-left',
        peerId,
      });
    }
  });
});

// Keep WebSocket connections alive through Cloudflare Tunnel
const heartbeatInterval = setInterval(() => {
  for (const room of rooms.values()) {
    for (const peer of room.values()) {
      if (!peer.isAlive) {
        peer.ws.terminate();
        continue;
      }
      peer.isAlive = false;
      if (peer.ws.readyState === WebSocket.OPEN) {
        peer.ws.ping();
      }
    }
  }
}, 20000);

function findCloudflaredExecutable() {
  const candidates = [
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return 'cloudflared';
}

function broadcastTunnelUrl(url) {
  for (const roomId of rooms.keys()) {
    broadcastRoom(roomId, {
      type: 'tunnel-url',
      tunnelUrl: url,
    });
  }
}

function startCloudflareTunnel() {
  const bin = findCloudflaredExecutable();
  console.log('\n[Cloudflare] Iniciando Quick Tunnel gratuito...');

  tunnelProcess = spawn(
    bin,
    ['tunnel', '--url', `http://127.0.0.1:${PORT}`, '--no-autoupdate'],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );

  const handleOutput = (chunk) => {
    const text = chunk.toString();
    const match = text.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
    if (match && match[0] !== currentTunnelUrl) {
      currentTunnelUrl = match[0];
      console.log('\n==============================================================');
      console.log('  LINK DO CLOUDFLARE TUNNEL PRONTO PARA COMPARTILHAR:');
      console.log(`  ${currentTunnelUrl}`);
      console.log('==============================================================\n');
      broadcastTunnelUrl(currentTunnelUrl);
    }
  };

  tunnelProcess.stdout.on('data', handleOutput);
  tunnelProcess.stderr.on('data', handleOutput);

  tunnelProcess.on('error', (err) => {
    console.error(`[Cloudflare] Não foi possível iniciar o cloudflared: ${err.message}`);
    console.error('[Cloudflare] Você ainda pode rodar manualmente em outro terminal:');
    console.error(`  cloudflared tunnel --url http://127.0.0.1:${PORT}`);
  });

  tunnelProcess.on('exit', (code, signal) => {
    if (code !== null && code !== 0) {
      console.warn(`[Cloudflare] Tunnel encerrado (código ${code}).`);
    } else if (signal) {
      console.log(`[Cloudflare] Tunnel encerrado (${signal}).`);
    }
    tunnelProcess = null;
  });
}

function shutdown() {
  clearInterval(heartbeatInterval);
  if (tunnelProcess) {
    tunnelProcess.kill();
    tunnelProcess = null;
  }
  wss.close(() => {
    server.close(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Servidor Telaco rodando localmente em http://localhost:${PORT}`);
  if (!NO_TUNNEL) {
    startCloudflareTunnel();
  } else {
    console.log('Modo --no-tunnel ativo. Para abrir com Cloudflare, rode: npm start');
  }
});
