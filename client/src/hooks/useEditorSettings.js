import { useState, useEffect } from 'react';

const SETTINGS_KEY = 'collab_ide_editor_settings';

function loadSavedSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/**
 * Manages Monaco editor preferences (font size, line wrap, minimap, theme),
 * persists them in localStorage, and applies them to the editor instance.
 */
export function useEditorSettings(editorRef, editorReady) {
  const [initial] = useState(loadSavedSettings);
  const [fontSize, setFontSize] = useState(() => Number(initial.fontSize) || 14);
  const [lineWrap, setLineWrap] = useState(() => (initial.lineWrap === 'off' ? 'off' : 'on'));
  const [minimap, setMinimap] = useState(() => Boolean(initial.minimap));
  const [theme, setTheme] = useState(() => (initial.theme === 'light' ? 'light' : 'dark'));

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ fontSize, lineWrap, minimap, theme }));
    } catch {
      // Ignore storage quota/privacy errors
    }
  }, [fontSize, lineWrap, minimap, theme]);

  useEffect(() => {
    if (editorRef.current) {
      editorRef.current.updateOptions({
        fontSize,
        wordWrap: lineWrap,
        minimap: { enabled: minimap },
      });
    }
  }, [fontSize, lineWrap, minimap, editorReady, editorRef]);

  return { fontSize, setFontSize, lineWrap, setLineWrap, minimap, setMinimap, theme, setTheme };
}
