const WebSocket = require('ws');
const Y = require('yjs');
const { Binary } = require('mongodb');
const { getCollection } = require('./db');

const activeRooms = new Map();
const persistTimers = new Map();
const PERSIST_DEBOUNCE_MS = 2000;

function schedulePersist(roomName, doc) {
  const collection = getCollection();
  if (!collection) return;

  if (persistTimers.has(roomName)) {
    clearTimeout(persistTimers.get(roomName));
  }

  const timer = setTimeout(async () => {
    persistTimers.delete(roomName);
    try {
      const updatedState = Y.encodeStateAsUpdate(doc);
      await collection.updateOne(
        { room: roomName },
        {
          $set: {
            binaryData: new Binary(Buffer.from(updatedState)),
            updatedAt: new Date(),
          },
        },
        { upsert: true }
      );
    } catch (err) {
      console.error(`❌ Failed to persist room [${roomName}]:`, err.message);
    }
  }, PERSIST_DEBOUNCE_MS);

  persistTimers.set(roomName, timer);
}

function setupWebSocket(wss) {
  wss.on('connection', async (ws, req) => {
    const urlParams = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const roomName = urlParams.searchParams.get('room') || 'default-room';

    console.log(`🔌 Engineer linked to room: [${roomName}]`);
    ws.room = roomName;
    ws.isAlive = true;

    ws.on('pong', () => { ws.isAlive = true; });

    let doc;
    if (activeRooms.has(roomName)) {
      doc = activeRooms.get(roomName);
    } else {
      doc = new Y.Doc();
      activeRooms.set(roomName, doc);

      const collection = getCollection();
      if (collection) {
        try {
          const saved = await collection.findOne({ room: roomName });
          if (saved?.binaryData) {
            const buf = new Uint8Array(saved.binaryData.buffer);
            Y.applyUpdate(doc, buf);
            console.log(`🔄 Loaded historical document snapshot for [${roomName}]`);
          }
        } catch (err) {
          console.error(`⚠️  Could not load state for room [${roomName}]:`, err.message);
        }
      }
    }

    const initialSync = Y.encodeStateAsUpdate(doc);
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(initialSync);
      ws.send(JSON.stringify({ type: 'SYNC_READY', room: roomName }));
      console.log(`✅ Sent SYNC_READY to client for room [${roomName}]`);
    }

    wss.clients.forEach((client) => {
      if (
        client !== ws &&
        client.room === roomName &&
        client.awarenessState &&
        client.readyState === WebSocket.OPEN
      ) {
        ws.send(JSON.stringify(client.awarenessState));
      }
    });

    ws.on('message', (message, isBinary) => {
      if (isBinary) {
        try {
          const uint8 = new Uint8Array(message);
          Y.applyUpdate(doc, uint8);
          schedulePersist(roomName, doc);
        } catch (err) {
          console.error(`❌ Sync error in room [${roomName}]:`, err.message);
        }
      } else {
        try {
          const data = JSON.parse(message.toString());
          if (data.type === 'AWARENESS_SIGNAL') {
            ws.clientId = data.clientId;
            ws.awarenessState = data;
          }
        } catch (err) {
          console.error('❌ Failed to parse JSON message:', err.message);
        }
      }

      wss.clients.forEach((client) => {
        if (client !== ws && client.room === roomName && client.readyState === WebSocket.OPEN) {
          client.send(message, { binary: isBinary });
        }
      });
    });

    ws.on('close', () => {
      console.log(`🔌 Left room: [${roomName}]`);

      if (ws.clientId) {
        wss.clients.forEach((client) => {
          if (client !== ws && client.room === roomName && client.readyState === WebSocket.OPEN) {
            client.send(JSON.stringify({ type: 'USER_DISCONNECTED', clientId: ws.clientId }));
          }
        });
      }

      const roomHasUsers = Array.from(wss.clients).some(
        (c) => c.room === roomName && c.readyState === WebSocket.OPEN
      );
      if (!roomHasUsers) {
        if (persistTimers.has(roomName)) {
          clearTimeout(persistTimers.get(roomName));
          persistTimers.delete(roomName);

          const collection = getCollection();
          if (collection) {
            const finalState = Y.encodeStateAsUpdate(doc);
            collection.updateOne(
              { room: roomName },
              {
                $set: {
                  binaryData: new Binary(Buffer.from(finalState)),
                  updatedAt: new Date(),
                },
              },
              { upsert: true }
            ).catch((err) => console.error(`❌ Final persist failed for [${roomName}]:`, err.message));
          }
        }

        activeRooms.delete(roomName);
        console.log(`🧹 Room [${roomName}] cleared from active server memory`);
      }
    });
  });

  const heartbeat = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (ws.isAlive === false) { ws.terminate(); return; }
      ws.isAlive = false;
      ws.ping();
    });
  }, 30000);

  wss.on('close', () => clearInterval(heartbeat));

  return heartbeat;
}

async function flushAllRooms() {
  const collection = getCollection();
  if (!collection) return;

  const promises = [];

  for (const [roomName, doc] of activeRooms.entries()) {
    if (persistTimers.has(roomName)) {
      clearTimeout(persistTimers.get(roomName));
      persistTimers.delete(roomName);
    }

    const state = Y.encodeStateAsUpdate(doc);
    promises.push(
      collection.updateOne(
        { room: roomName },
        {
          $set: {
            binaryData: new Binary(Buffer.from(state)),
            updatedAt: new Date(),
          },
        },
        { upsert: true }
      ).catch((err) => console.error(`❌ Shutdown persist failed for [${roomName}]:`, err.message))
    );
  }

  if (promises.length > 0) {
    await Promise.all(promises);
    console.log(`💾 Flushed ${promises.length} room(s) to MongoDB on shutdown`);
  }
}

module.exports = { setupWebSocket, flushAllRooms };
