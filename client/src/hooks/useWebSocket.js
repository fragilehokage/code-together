import { useRef, useEffect, useState } from 'react';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import { getWsUrl } from '../config';

const RECONNECT_BASE_MS = 1500;   // first retry after 1.5 s
const RECONNECT_MAX_MS  = 30000;  // cap at 30 s
const RECONNECT_FACTOR  = 2;      // exponential back-off multiplier

/**
 * Opens a WebSocket connection for a Yjs room, syncs document updates and
 * awareness signals, and honours simulated latency / packet-loss for demos.
 *
 * Fix #2:  latency now applies to ALL incoming messages (binary + JSON).
 * Fix #10: automatic exponential-back-off reconnect on unexpected close.
 * Fix #15: addLog stored in a ref so the long-lived effect closure is never stale.
 * Fix #D9: initializedRef gates local updates until SYNC_READY handshake.
 * Fix #D9: CRDT document updates are NEVER dropped by chaos simulator.
 */
export function useWebSocket({ currentRoom, yjsReady, yDocRef, awarenessRef, addLog, networkParamsRef, onSyncReady }) {
  const socketRef = useRef(null);
  const [syncState, setSyncState] = useState('disconnected'); // disconnected | syncing | ready

  // Fix #15: keep addLog in a ref so we never close over a stale version
  const addLogRef = useRef(addLog);
  useEffect(() => { addLogRef.current = addLog; }, [addLog]);

  // Keep onSyncReady in a ref to avoid stale closures
  const onSyncReadyRef = useRef(onSyncReady);
  useEffect(() => { onSyncReadyRef.current = onSyncReady; }, [onSyncReady]);

  useEffect(() => {
    // Wait until room, Yjs doc, and awareness are ready before opening the socket
    const doc = yDocRef.current;
    const awareness = awarenessRef.current;
    if (!currentRoom || !yjsReady || !doc || !awareness) return undefined;

    let destroyed = false;         // set to true when the effect is cleaned up
    let reconnectDelay = RECONNECT_BASE_MS;
    let reconnectTimer = null;
    let initializedRef = false;    // gates local updates until SYNC_READY

    const userName =
      sessionStorage.getItem('username') || `Dev #${Math.floor(Math.random() * 1000)}`;

    // ── Doc/awareness update handlers (defined once, reused across reconnects) ─
    let docUpdateHandler = null;
    let awarenessUpdateHandler = null;

    function attachHandlers(ws) {
      // Remove any previous handlers before attaching new ones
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

    // ── Connect (called on first connect and every reconnect) ───────────────
    function connect() {
      if (destroyed) return;

      initializedRef = false;
      setSyncState('syncing');

      const ws = new WebSocket(getWsUrl(currentRoom));
      ws.binaryType = 'arraybuffer';
      socketRef.current = ws;

      ws.onopen = () => {
        reconnectDelay = RECONNECT_BASE_MS; // reset back-off on success
        addLogRef.current(`🟡 Connected to room: ${currentRoom} — awaiting sync…`, 'CONNECT');

        // Do NOT send local state or attach handlers yet.
        // Wait for server to send initial binary state + SYNC_READY.
      };

      ws.onerror = () => addLogRef.current('❌ WebSocket error occurred', 'ERROR');

      // Fix #10: reconnect on unexpected close
      ws.onclose = (event) => {
        initializedRef = false;
        setSyncState('disconnected');
        addLogRef.current('🔴 Disconnected from sync server', 'DISCONNECT');

        // code 1000 = normal closure (user navigated away) — don't reconnect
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

        // ── Chaos simulation: packet loss ──────────────────────────────────
        // CRITICAL: CRDT document updates (binary) are NEVER dropped.
        // Only awareness/JSON messages may be dropped.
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

            // ── SYNC_READY handshake ──────────────────────────────────────────
            if (data.type === 'SYNC_READY') {
              initializedRef = true;
              setSyncState('ready');
              addLogRef.current(`✅ Workspace restored from server [${data.room}]`, 'SYNC');

              // Now attach handlers so local edits flow to the server
              attachHandlers(ws);

              // Broadcast local user presence after handlers are attached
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

              // Bootstrap default file if the room was empty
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

        // Fix #2: apply simulated latency to ALL messages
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

      // Detach Yjs listeners from captured instances
      if (docUpdateHandler) doc.off('update', docUpdateHandler);
      if (awarenessUpdateHandler) awareness.off('update', awarenessUpdateHandler);

      // Normal close (code 1000) so onclose doesn't schedule a reconnect
      socketRef.current?.close(1000);
      socketRef.current = null;

      setSyncState('disconnected');
    };
  }, [currentRoom, yjsReady, yDocRef, awarenessRef, networkParamsRef]);

  return { socketRef, syncState };
}
