import { useRef, useEffect, useState } from 'react';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import { getWsUrl } from '../config';

const RECONNECT_BASE_MS = 1500;
const RECONNECT_MAX_MS  = 30000;
const RECONNECT_FACTOR  = 2;

export function useWebSocket({ currentRoom, yjsReady, yDocRef, awarenessRef, addLog, networkParamsRef, onSyncReady }) {
  const socketRef = useRef(null);
  const [syncState, setSyncState] = useState('disconnected');

  const addLogRef = useRef(addLog);
  useEffect(() => { addLogRef.current = addLog; }, [addLog]);

  const onSyncReadyRef = useRef(onSyncReady);
  useEffect(() => { onSyncReadyRef.current = onSyncReady; }, [onSyncReady]);

  useEffect(() => {
    const doc = yDocRef.current;
    const awareness = awarenessRef.current;
    if (!currentRoom || !yjsReady || !doc || !awareness) return undefined;

    let destroyed = false;
    let reconnectDelay = RECONNECT_BASE_MS;
    let reconnectTimer = null;
    let initializedRef = false;

    const userName =
      sessionStorage.getItem('username') || `Dev #${Math.floor(Math.random() * 1000)}`;

    let docUpdateHandler = null;
    let awarenessUpdateHandler = null;

    function attachHandlers(ws) {
      if (docUpdateHandler) doc.off('update', docUpdateHandler);
      if (awarenessUpdateHandler) awareness.off('update', awarenessUpdateHandler);

      docUpdateHandler = (update, origin) => {
        if (
          initializedRef &&
          origin !== 'remote-sync' &&
          ws.readyState === WebSocket.OPEN
        ) {
          ws.send(update);
          addLogRef.current(`📤 Sent document update (${update.byteLength} bytes)`, 'BINARY');
        }
      };

      awarenessUpdateHandler = ({ added, updated, removed }, origin) => {
        if (
          initializedRef &&
          origin !== 'remote-sync' &&
          ws.readyState === WebSocket.OPEN
        ) {
          const changedClients = [...added, ...updated, ...removed];
          const update = awarenessProtocol.encodeAwarenessUpdate(
            awareness,
            changedClients
          );
          ws.send(
            JSON.stringify({
              type: 'AWARENESS_SIGNAL',
              sender: userName,
              clientId: awareness.clientID,
              state: Array.from(update),
            })
          );
        }
      };

      doc.on('update', docUpdateHandler);
      awareness.on('update', awarenessUpdateHandler);
    }

    function connect() {
      if (destroyed) return;

      initializedRef = false;
      setSyncState('syncing');

      const ws = new WebSocket(getWsUrl(currentRoom));
      ws.binaryType = 'arraybuffer';
      socketRef.current = ws;

      ws.onopen = () => {
        reconnectDelay = RECONNECT_BASE_MS;
        addLogRef.current(`🟡 Connected to room: ${currentRoom} — awaiting sync…`, 'CONNECT');
      };

      ws.onerror = () => addLogRef.current('❌ WebSocket error occurred', 'ERROR');

      ws.onclose = (event) => {
        initializedRef = false;
        setSyncState('disconnected');
        addLogRef.current('🔴 Disconnected from sync server', 'DISCONNECT');

        if (destroyed || event.code === 1000) return;

        addLogRef.current(
          `🔄 Reconnecting in ${(reconnectDelay / 1000).toFixed(1)} s…`,
          'INFO'
        );
        reconnectTimer = setTimeout(() => {
          reconnectDelay = Math.min(reconnectDelay * RECONNECT_FACTOR, RECONNECT_MAX_MS);
          connect();
        }, reconnectDelay);
      };

      ws.onmessage = (event) => {
        const { latency: currentLatency, packetLoss: currentLoss } = networkParamsRef.current;
        const isBinary = event.data instanceof ArrayBuffer;

        // Only simulate packet loss on awareness/JSON signals, never CRDT doc updates
        if (!isBinary && currentLoss > 0 && Math.random() * 100 < currentLoss) {
          addLogRef.current(
            `⚠️ Packet dropped! (awareness/signal)`,
            'DROP'
          );
          return;
        }

        const processMessage = () => {
          try {
            if (isBinary) {
              const uint8 = new Uint8Array(event.data);
              addLogRef.current(
                `📥 Received document update (${uint8.byteLength} bytes)`,
                'BINARY'
              );
              Y.applyUpdate(doc, uint8, 'remote-sync');
              return;
            }

            const data = JSON.parse(event.data);

            if (data.type === 'SYNC_READY') {
              initializedRef = true;
              setSyncState('ready');
              addLogRef.current(`✅ Workspace restored from server [${data.room}]`, 'SYNC');

              attachHandlers(ws);

              const initialAwareness = awarenessProtocol.encodeAwarenessUpdate(
                awareness,
                [awareness.clientID]
              );
              ws.send(
                JSON.stringify({
                  type: 'AWARENESS_SIGNAL',
                  sender: userName,
                  clientId: awareness.clientID,
                  state: Array.from(initialAwareness),
                })
              );

              if (onSyncReadyRef.current) {
                onSyncReadyRef.current();
              }
              return;
            }

            if (data.type === 'AWARENESS_SIGNAL' && data.state) {
              const buf = new Uint8Array(data.state);
              awarenessProtocol.applyAwarenessUpdate(awareness, buf, 'remote-sync');
              return;
            }

            if (data.type === 'USER_DISCONNECTED' && data.clientId) {
              addLogRef.current(`👥 User disconnected: Client #${data.clientId}`, 'LEAVE');
              awarenessProtocol.removeAwarenessStates(
                awareness,
                [data.clientId],
                'remote-sync'
              );
            }
          } catch (e) {
            addLogRef.current(`❌ Error processing message: ${e.message}`, 'ERROR');
            console.error('❌ Error processing incoming message:', e);
          }
        };

        if (currentLatency > 0) {
          setTimeout(processMessage, currentLatency);
        } else {
          processMessage();
        }
      };
    }

    connect();

    return () => {
      destroyed = true;
      clearTimeout(reconnectTimer);

      if (docUpdateHandler) doc.off('update', docUpdateHandler);
      if (awarenessUpdateHandler) awareness.off('update', awarenessUpdateHandler);

      socketRef.current?.close(1000);
      socketRef.current = null;

      setSyncState('disconnected');
    };
  }, [currentRoom, yjsReady, yDocRef, awarenessRef, networkParamsRef]);

  return { socketRef, syncState };
}
