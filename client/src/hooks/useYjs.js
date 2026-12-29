import { useRef, useState, useEffect, useCallback } from 'react';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';

export function useYjs(currentRoom, addLog) {
  const yDocRef = useRef(null);
  const yFilesMapRef = useRef(null);
  const yFileMetadataMapRef = useRef(null);
  const awarenessRef = useRef(null);
  const bindingRef = useRef(null);
  const modelsRef = useRef({});

  const addLogRef = useRef(addLog);
  useEffect(() => {
    addLogRef.current = addLog;
  }, [addLog]);

  const [yjsReady, setYjsReady] = useState(false);
  const [localClientId, setLocalClientId] = useState(null);
  const [files, setFiles] = useState([]);
  const [fileMetadata, setFileMetadata] = useState({});
  const [activeFile, setActiveFile] = useState(null);
  const [collaborators, setCollaborators] = useState([]);
  const [dynamicStyles, setDynamicStyles] = useState('');

  useEffect(() => {
    if (!currentRoom) {
      return undefined;
    }

    const doc = new Y.Doc();
    yDocRef.current = doc;

    const filesMap = doc.getMap('project-files');
    const metadataMap = doc.getMap('project-files-metadata');
    yFilesMapRef.current = filesMap;
    yFileMetadataMapRef.current = metadataMap;

    const awareness = new Awareness(doc);
    awarenessRef.current = awareness;

    const savedName = sessionStorage.getItem('username');
    const userName = savedName || `Dev #${Math.floor(Math.random() * 1000)}`;
    const randomColors = [
      '#06b6d4',
      '#ec4899',
      '#10b981',
      '#f59e0b',
      '#8b5cf6',
      '#ef4444',
      '#3b82f6',
    ];
    const randomColor = randomColors[Math.floor(Math.random() * randomColors.length)];

    awareness.setLocalStateField('user', {
      name: userName,
      color: randomColor,
    });

    addLogRef.current?.(`Initialised workspace: ${currentRoom}`, 'INFO');

    // Dispose Monaco models for remotely deleted/renamed files
    const updateFilesList = () => {
      const keys = Array.from(filesMap.keys());
      const keySet = new Set(keys);

      Object.keys(modelsRef.current).forEach((name) => {
        if (!keySet.has(name)) {
          modelsRef.current[name].dispose();
          delete modelsRef.current[name];
        }
      });

      setFiles(keys);
      setActiveFile((current) => {
        if (current && keySet.has(current)) return current;
        return keys.length > 0 ? keys[0] : null;
      });
    };

    filesMap.observe(updateFilesList);

    const updateMetadataList = () => {
      const meta = {};
      metadataMap.forEach((val, key) => {
        meta[key] = val;
      });
      setFileMetadata(meta);
    };

    metadataMap.observe(updateMetadataList);

    const handleAwarenessChange = () => {
      const styles = [];
      const peers = [];

      awareness.getStates().forEach((state, clientID) => {
        if (state.user?.color && state.user?.name) {
          const { name, color } = state.user;
          const safeName = String(name).replace(/['"\\]/g, '');

          styles.push(`
            .yRemoteSelection-${clientID} {
              background-color: ${color}40 !important;
            }
            .yRemoteSelectionHead-${clientID} {
              position: absolute;
              border-left: 2px solid ${color} !important;
              height: 100%;
              box-sizing: border-box;
            }
            .yRemoteSelectionHead-${clientID}::after {
              position: absolute;
              content: '${safeName}';
              top: -16px;
              left: 0;
              font-size: 10px;
              font-family: system-ui, sans-serif;
              font-weight: 600;
              color: #ffffff;
              background-color: ${color};
              padding: 2px 6px;
              border-radius: 4px;
              white-space: nowrap;
              z-index: 9999 !important;
              box-shadow: 0 2px 4px rgba(0,0,0,0.3);
              pointer-events: none;
            }
          `);

          peers.push({ clientId: clientID, name, color });
        }
      });

      setDynamicStyles(styles.join('\n'));
      setCollaborators(peers);
    };

    awareness.on('change', handleAwarenessChange);

    // Defer initial state updates to avoid synchronous setState inside useEffect
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setLocalClientId(awareness.clientID);
      setYjsReady(true);
      updateFilesList();
      updateMetadataList();
      handleAwarenessChange();
    });

    const models = modelsRef.current;

    return () => {
      cancelled = true;
      filesMap.unobserve(updateFilesList);
      metadataMap.unobserve(updateMetadataList);
      awareness.off('change', handleAwarenessChange);

      bindingRef.current?.destroy();
      bindingRef.current = null;

      awareness.destroy();
      awarenessRef.current = null;

      doc.destroy();
      yDocRef.current = null;
      yFilesMapRef.current = null;
      yFileMetadataMapRef.current = null;

      Object.keys(models).forEach((name) => {
        models[name].dispose();
        delete models[name];
      });

      setFiles([]);
      setFileMetadata({});
      setActiveFile(null);
      setCollaborators([]);
      setDynamicStyles('');
      setLocalClientId(null);
      setYjsReady(false);
    };
  }, [currentRoom]);

  const bootstrapDefaultFile = useCallback(() => {
    const filesMap = yFilesMapRef.current;
    const metadataMap = yFileMetadataMapRef.current;
    if (!filesMap || !metadataMap || filesMap.size > 0) return;

    const defaultText = new Y.Text();
    defaultText.insert(
      0,
      '// Start coding collaboratively here!\nconsole.log("Hello, World!");\n'
    );

    filesMap.set('main.js', defaultText);
    metadataMap.set('main.js', {
      createdBy: 'System',
      createdAt: new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      }),
    });
  }, []);

  return {
    yDocRef,
    yFilesMapRef,
    yFileMetadataMapRef,
    awarenessRef,
    yjsReady,
    localClientId,
    files,
    setFiles,
    fileMetadata,
    setFileMetadata,
    activeFile,
    setActiveFile,
    collaborators,
    dynamicStyles,
    bindingRef,
    modelsRef,
    bootstrapDefaultFile,
  };
}
