import { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  loadBooleanPreference,
  loadStartupPage,
} from '../lib/preferences';
import { setStorageItem } from '../lib/storage';

export const RESIZE_HANDLES = [
  { direction: 'North', edge: 'north' },
  { direction: 'South', edge: 'south' },
  { direction: 'East', edge: 'east' },
  { direction: 'West', edge: 'west' },
  { direction: 'NorthEast', edge: 'north-east' },
  { direction: 'NorthWest', edge: 'north-west' },
  { direction: 'SouthEast', edge: 'south-east' },
  { direction: 'SouthWest', edge: 'south-west' },
];

export function useAppSettings() {
  const [startupPage, setStartupPage] = useState(loadStartupPage);
  const [mountedTabs, setMountedTabs] = useState(() => new Set([loadStartupPage()]));
  const [navigationState, setNavigationState] = useState(() => {
    const initial = loadStartupPage();
    return {
      history: [initial],
      index: 0,
      activeTab: initial,
    };
  });

  const { history: navHistory, index: navHistoryIndex, activeTab } = navigationState;
  const canGoBack = navHistoryIndex > 0;
  const canGoForward = navHistoryIndex < navHistory.length - 1;

  const navigateToTab = useCallback((tab) => {
    if (!tab) return;
    setMountedTabs((current) => (current.has(tab) ? current : new Set([...current, tab])));
    setNavigationState((prev) => {
      if (prev.activeTab === tab) return prev;
      let nextHistory = [...prev.history.slice(0, prev.index + 1), tab];
      if (nextHistory.length > 50) {
        nextHistory = nextHistory.slice(nextHistory.length - 50);
      }
      return {
        history: nextHistory,
        index: nextHistory.length - 1,
        activeTab: tab,
      };
    });
  }, []);

  const goBack = useCallback(() => {
    setNavigationState((prev) => {
      if (prev.index <= 0) return prev;
      const targetIndex = prev.index - 1;
      const targetTab = prev.history[targetIndex];
      setMountedTabs((current) => (current.has(targetTab) ? current : new Set([...current, targetTab])));
      return {
        ...prev,
        index: targetIndex,
        activeTab: targetTab,
      };
    });
  }, []);

  const goForward = useCallback(() => {
    setNavigationState((prev) => {
      if (prev.index >= prev.history.length - 1) return prev;
      const targetIndex = prev.index + 1;
      const targetTab = prev.history[targetIndex];
      setMountedTabs((current) => (current.has(targetTab) ? current : new Set([...current, targetTab])));
      return {
        ...prev,
        index: targetIndex,
        activeTab: targetTab,
      };
    });
  }, []);

  // Keyboard (Alt+Left / Alt+Right) and Mouse (Button 3 / Button 4) navigation shortcuts
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        goBack();
      } else if (event.altKey && event.key === 'ArrowRight') {
        event.preventDefault();
        goForward();
      }
    };

    const handleMouseUp = (event) => {
      if (event.button === 3) {
        event.preventDefault();
        goBack();
      } else if (event.button === 4) {
        event.preventDefault();
        goForward();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [goBack, goForward]);

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() =>
    loadBooleanPreference('deadsteam:compact-sidebar', false)
  );
  const [isCompactWindow, setIsCompactWindow] = useState(() => window.innerWidth < 920);
  const sidebarCollapsed = isSidebarCollapsed || isCompactWindow;

  const [isMaximized, setIsMaximized] = useState(false);
  const [frostedSidebar, setFrostedSidebar] = useState(() =>
    loadBooleanPreference('deadsteam:frosted-sidebar', false)
  );
  const [autoRotate, setAutoRotate] = useState(() =>
    loadBooleanPreference('deadsteam:auto-rotate', true)
  );
  const [reduceMotion, setReduceMotion] = useState(() =>
    loadBooleanPreference(
      'deadsteam:reduce-motion',
      typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false
    )
  );

  const appRootRef = useRef(null);
  const resizeStatusTimer = useRef(null);


  // Save UI preferences on change to both localStorage and Rust file store
  useEffect(() => {
    setStorageItem('deadsteam:frosted-sidebar', String(frostedSidebar));
    if (window.__TAURI_INTERNALS__) {
      invoke('set_window_frosted_vibrancy', { enabled: Boolean(frostedSidebar) }).catch((err) => {
        console.error('Failed to set window frosted vibrancy:', err);
      });
    }
  }, [frostedSidebar]);

  useEffect(() => {
    setStorageItem('deadsteam:compact-sidebar', String(isSidebarCollapsed));
  }, [isSidebarCollapsed]);

  useEffect(() => {
    setStorageItem('deadsteam:auto-rotate', String(autoRotate));
  }, [autoRotate]);

  useEffect(() => {
    document.documentElement.dataset.reduceMotion = String(reduceMotion);
    setStorageItem('deadsteam:reduce-motion', String(reduceMotion));
    return () => {
      delete document.documentElement.dataset.reduceMotion;
    };
  }, [reduceMotion]);

  useEffect(() => {
    setStorageItem('deadsteam:startup-page', startupPage);
  }, [startupPage]);

  // Window compact size observer
  useEffect(() => {
    const root = appRootRef.current;
    if (!root) return undefined;
    let measureFrame = 0;
    let resizeEndTimer = 0;
    let hasInitialObservation = false;

    const scheduleCompactCheck = () => {
      if (measureFrame) return;
      measureFrame = window.requestAnimationFrame(() => {
        measureFrame = 0;
        setIsCompactWindow((current) => {
          const compact = current ? root.clientWidth < 980 : root.clientWidth < 920;
          return current === compact ? current : compact;
        });
      });
    };

    const measureWindow = () => {
      if (!hasInitialObservation) {
        hasInitialObservation = true;
        scheduleCompactCheck();
        return;
      }
      if (root.dataset.windowResizing !== 'true') root.setAttribute('data-window-resizing', 'true');
      window.clearTimeout(resizeEndTimer);
      resizeEndTimer = window.setTimeout(() => {
        root.removeAttribute('data-window-resizing');
      }, 360);
      scheduleCompactCheck();
    };

    const observer = new ResizeObserver(measureWindow);
    observer.observe(root);
    scheduleCompactCheck();

    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(measureFrame);
      window.clearTimeout(resizeEndTimer);
      root.removeAttribute('data-window-resizing');
    };
  }, []);

  // Track window maximized state
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return undefined;
    let active = true;
    let unlisten;
    const appWindow = getCurrentWindow();

    appWindow.isMaximized().then((maximized) => {
      if (active) setIsMaximized(maximized);
    });

    appWindow
      .onResized(() => {
        window.clearTimeout(resizeStatusTimer.current);
        resizeStatusTimer.current = window.setTimeout(() => {
          appWindow
            .isMaximized()
            .then((maximized) => {
              if (active) setIsMaximized(maximized);
            })
            .catch((error) => {
              console.error('Unable to read window state:', error);
            });
        }, 160);
      })
      .then((dispose) => {
        if (active) unlisten = dispose;
        else dispose();
      });

    return () => {
      active = false;
      unlisten?.();
      clearTimeout(resizeStatusTimer.current);
    };
  }, []);

  const minimizeWindow = useCallback(() => {
    if (window.__TAURI_INTERNALS__) getCurrentWindow().minimize();
  }, []);

  const toggleMaximize = useCallback(async () => {
    if (!window.__TAURI_INTERNALS__) return;
    const appWindow = getCurrentWindow();
    try {
      await appWindow.toggleMaximize();
      setIsMaximized(await appWindow.isMaximized());
    } catch (error) {
      console.error('Unable to toggle window size:', error);
    }
  }, []);

  const closeWindow = useCallback(() => {
    if (window.__TAURI_INTERNALS__) getCurrentWindow().close();
  }, []);

  const startWindowResize = useCallback(async (event, direction) => {
    if (event.button !== 0 || isMaximized) return;
    event.preventDefault();
    if (!window.__TAURI_INTERNALS__) return;
    try {
      await getCurrentWindow().startResizeDragging(direction);
    } catch (error) {
      console.error('Unable to resize window:', error);
    }
  }, [isMaximized]);

  const setActiveTab = navigateToTab;

  return {
    activeTab,
    setActiveTab,
    navigateToTab,
    canGoBack,
    canGoForward,
    goBack,
    goForward,
    startupPage,
    setStartupPage,
    mountedTabs,
    setMountedTabs,
    isSidebarCollapsed,
    setIsSidebarCollapsed,
    isCompactWindow,
    sidebarCollapsed,
    isMaximized,
    frostedSidebar,
    setFrostedSidebar,
    autoRotate,
    setAutoRotate,
    reduceMotion,
    setReduceMotion,
    appRootRef,
    minimizeWindow,
    toggleMaximize,
    closeWindow,
    startWindowResize,
    resizeHandles: RESIZE_HANDLES,
  };
}
