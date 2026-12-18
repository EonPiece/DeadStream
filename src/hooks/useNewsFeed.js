import { useState, useEffect, useRef } from 'react';
import { DEFAULT_BACKEND_API_URL, sanitizeBackendUrl } from '../lib/preferences';

export function useNewsFeed(backendApiUrl) {
  const [newsItems, setNewsItems] = useState([]);
  const [newsStatus, setNewsStatus] = useState('loading');
  const [isApiOffline, setIsApiOffline] = useState(false);
  const [newsRefreshTick, setNewsRefreshTick] = useState(0);
  const healthCheckTimeoutRef = useRef(null);
  const healthRunSeqRef = useRef(0);
  const isApiOfflineRef = useRef(isApiOffline);
  isApiOfflineRef.current = isApiOffline;

  // Fetch news items
  useEffect(() => {
    const baseUrl = sanitizeBackendUrl(backendApiUrl);
    const controller = new AbortController();
    let isCleanup = false;
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    setNewsStatus('loading');

    fetch(`${baseUrl}/api/news`, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    })
      .then((response) => {
        if (!response.ok) throw new Error(`DeadStream News returned ${response.status}`);
        return response.json();
      })
      .then((payload) => {
        if (payload?.success !== true || !Array.isArray(payload.results)) {
          throw new Error('DeadStream News returned an invalid response');
        }
        const results = payload.results.filter((item) =>
          item && typeof item.id === 'string' && typeof item.title === 'string' &&
          typeof item.category === 'string',
        );
        if (!isCleanup && !controller.signal.aborted) {
          const topImage = results[0]?.imageUrl;
          if (topImage && typeof Image !== 'undefined') {
            const preload = new Image();
            preload.decoding = 'async';
            preload.src = topImage;
          }
          setNewsItems(results);
          setNewsStatus('ready');
        }
      })
      .catch((error) => {
        if (isCleanup) return;
        console.warn('Unable to load DeadStream News:', error);
        setNewsItems([]);
        setNewsStatus('offline');
      })
      .finally(() => {
        window.clearTimeout(timeout);
      });

    return () => {
      isCleanup = true;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [backendApiUrl, newsRefreshTick]);

  // Robust API health check with retry and auto-recovery
  useEffect(() => {
    let active = true;
    const baseUrl = sanitizeBackendUrl(backendApiUrl);
    const activeControllers = new Set();

    const checkEndpoint = async (url, timeoutMs) => {
      const controller = new AbortController();
      activeControllers.add(controller);
      const timer = window.setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(`${url}/api/health`, {
          signal: controller.signal,
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) return false;
        const payload = await response.json();
        return payload?.success === true;
      } catch {
        return false;
      } finally {
        window.clearTimeout(timer);
        activeControllers.delete(controller);
      }
    };

    const runHealthCheck = async () => {
      const seq = ++healthRunSeqRef.current;
      window.clearTimeout(healthCheckTimeoutRef.current);

      const firstOk = await checkEndpoint(baseUrl, 10000);
      if (!active || seq !== healthRunSeqRef.current) return;
      if (firstOk) {
        if (isApiOfflineRef.current) {
          setIsApiOffline(false);
          setNewsRefreshTick((t) => t + 1);
        }
        return;
      }

      await new Promise((resolve) => {
        healthCheckTimeoutRef.current = window.setTimeout(resolve, 2000);
      });
      if (!active || seq !== healthRunSeqRef.current) return;

      const secondOk = await checkEndpoint(baseUrl, 12000);
      if (!active || seq !== healthRunSeqRef.current) return;
      if (secondOk) {
        if (isApiOfflineRef.current) {
          setIsApiOffline(false);
          setNewsRefreshTick((t) => t + 1);
        }
        return;
      }

      if (baseUrl !== DEFAULT_BACKEND_API_URL) {
        const fallbackOk = await checkEndpoint(DEFAULT_BACKEND_API_URL, 8000);
        if (!active || seq !== healthRunSeqRef.current) return;
        if (fallbackOk) {
          if (isApiOfflineRef.current) {
            setIsApiOffline(false);
            setNewsRefreshTick((t) => t + 1);
          }
          return;
        }
      }

      if (active && seq === healthRunSeqRef.current) {
        setIsApiOffline(true);
      }
    };

    void runHealthCheck();

    const recoveryInterval = window.setInterval(() => {
      if (!active || !isApiOfflineRef.current) return;
      void runHealthCheck();
    }, 30000);

    const handleOnline = () => {
      if (!active) return;
      void runHealthCheck();
      setNewsRefreshTick((t) => t + 1);
    };
    window.addEventListener('online', handleOnline);

    return () => {
      active = false;
      healthRunSeqRef.current += 1;
      window.clearTimeout(healthCheckTimeoutRef.current);
      window.clearInterval(recoveryInterval);
      window.removeEventListener('online', handleOnline);
      activeControllers.forEach((c) => c.abort());
      activeControllers.clear();
    };
  }, [backendApiUrl]);

  return {
    newsItems,
    newsStatus,
    setNewsStatus,
    isApiOffline,
    setIsApiOffline,
  };
}
