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
      return {
        ...prev,
        index: targetIndex,
        activeTab: prev.history[targetIndex],
      };
    });
  }, []);

  const goForward = useCallback(() => {
    setNavigationState((prev) => {
      if (prev.index >= prev.history.length - 1) return prev;
      const targetIndex = prev.index + 1;
      return {
        ...prev,
        index: targetIndex,
        activeTab: prev.history[targetIndex],
      };
    });
  }, []);

  useEffect(() => {
    setMountedTabs((current) => (current.has(activeTab) ? current : new Set([...current, activeTab])));
  }, [activeTab]);

  // Keyboard (Alt+Left / Alt+Right) and Mouse (Button 3 / Button 4) navigation shortcuts
  useEffect(() => {
    const isModalOpen = () => Boolean(document.querySelector('[aria-modal="true"]'));
    const handleKeyDown = (event) => {
      if (event.defaultPrevented || isModalOpen()) return;
      if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        goBack();
      } else if (event.altKey && event.key === 'ArrowRight') {
        event.preventDefault();
        goForward();
      }
    };

    const handleMouseUp = (event) => {
      if (event.defaultPrevented || isModalOpen()) return;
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
    loadBooleanPreference('deadstream:compact-sidebar', false)
  );
  const [isCompactWindow, setIsCompactWindow] = useState(() => window.innerWidth < 920);
  const sidebarCollapsed = isSidebarCollapsed || isCompactWindow;

  const [isMaximized, setIsMaximized] = useState(false);
  const [frostedSidebar, setFrostedSidebar] = useState(() =>
    loadBooleanPreference('deadstream:frosted-sidebar', false)
  );
  const [frostedMenus, setFrostedMenus] = useState(() =>
    loadBooleanPreference('deadstream:frosted-menus', false)
  );
  const [autoRotate, setAutoRotate] = useState(() =>
    loadBooleanPreference('deadstream:auto-rotate', true)
  );
  const [reduceMotion, setReduceMotion] = useState(() =>
    loadBooleanPreference(
      'deadstream:reduce-motion',
      typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false
    )
  );
  const [closeToTray, setCloseToTray] = useState(() =>
    loadBooleanPreference('deadstream:close-to-tray', true)
  );
  const [showNewsOnStartup, setShowNewsOnStartupState] = useState(() =>
    loadBooleanPreference('deadstream:show-news-on-startup', true)
  );

  const setShowNewsOnStartup = useCallback((nextValue) => {
    const normalized = Boolean(nextValue);
    setShowNewsOnStartupState(normalized);
    setStorageItem('deadstream:show-news-on-startup', String(normalized));
  }, []);

  const hydrateShowNewsOnStartup = useCallback(() => {
    setShowNewsOnStartupState(loadBooleanPreference('deadstream:show-news-on-startup', true));
  }, []);

  const appRootRef = useRef(null);


  // Save UI preferences on change to both localStorage and Rust file store
  useEffect(() => {
    document.documentElement.dataset.frostedSidebar = String(frostedSidebar);
    setStorageItem('deadstream:frosted-sidebar', String(frostedSidebar));
    if (window.__TAURI_INTERNALS__) {
      invoke('set_window_frosted_vibrancy', { enabled: Boolean(frostedSidebar) }).catch((err) => {
        console.error('Failed to set window frosted vibrancy:', err);
      });
    }
    return () => {
      delete document.documentElement.dataset.frostedSidebar;
    };
  }, [frostedSidebar]);

  useEffect(() => {
    document.documentElement.dataset.frostedMenus = String(frostedMenus);
    setStorageItem('deadstream:frosted-menus', String(frostedMenus));
    return () => {
      delete document.documentElement.dataset.frostedMenus;
    };
  }, [frostedMenus]);

  useEffect(() => {
    setStorageItem('deadstream:compact-sidebar', String(isSidebarCollapsed));
  }, [isSidebarCollapsed]);

  useEffect(() => {
    setStorageItem('deadstream:auto-rotate', String(autoRotate));
  }, [autoRotate]);

  useEffect(() => {
    document.documentElement.dataset.reduceMotion = String(reduceMotion);
    setStorageItem('deadstream:reduce-motion', String(reduceMotion));
    return () => {
      delete document.documentElement.dataset.reduceMotion;
    };
  }, [reduceMotion]);

  useEffect(() => {
    setStorageItem('deadstream:startup-page', startupPage);
  }, [startupPage]);

  useEffect(() => {
    setStorageItem('deadstream:close-to-tray', String(closeToTray));
    if (window.__TAURI_INTERNALS__) {
      invoke('set_close_to_tray', { enabled: Boolean(closeToTray) }).catch(() => {});
    }
  }, [closeToTray]);

  // Window compact size observer - zero layout thrashing
  const isCompactRef = useRef(isCompactWindow);
  isCompactRef.current = isCompactWindow;

  useEffect(() => {
    const root = appRootRef.current;
    if (!root) return undefined;
    let measureFrame = 0;

    const observer = new ResizeObserver((entries) => {
      if (measureFrame) return;
      const entry = entries[0];
      if (!entry) return;
      const width = entry.contentRect.width;

      measureFrame = window.requestAnimationFrame(() => {
        measureFrame = 0;
        const currentCompact = isCompactRef.current;
        const nextCompact = currentCompact ? width < 980 : width < 920;
        if (nextCompact !== currentCompact) {
          isCompactRef.current = nextCompact;
          setIsCompactWindow(nextCompact);
        }
      });
    });

    observer.observe(root);

    return () => {
      observer.disconnect();
      if (measureFrame) window.cancelAnimationFrame(measureFrame);
    };
  }, []);

  // Track window maximized state with debounced native listener
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return undefined;
    let active = true;
    let debounceTimer = null;
    const appWindow = getCurrentWindow();

    appWindow.isMaximized().then((maximized) => {
      if (active) setIsMaximized(maximized);
    }).catch(() => {});

    const handleResize = () => {
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        if (!active) return;
        appWindow.isMaximized().then((maximized) => {
          if (active) setIsMaximized(maximized);
        }).catch(() => {});
      }, 200);
    };

    window.addEventListener('resize', handleResize, { passive: true });

    return () => {
      active = false;
      window.removeEventListener('resize', handleResize);
      window.clearTimeout(debounceTimer);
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
    frostedMenus,
    setFrostedMenus,
    autoRotate,
    setAutoRotate,
    closeToTray,
    setCloseToTray,
    showNewsOnStartup,
    setShowNewsOnStartup,
    hydrateShowNewsOnStartup,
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
