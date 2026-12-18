import { useState, useEffect, useRef } from 'react';
import { DEFAULT_BACKEND_API_URL } from '../lib/preferences';

const sanitizeBackendUrl = (url) => {
  const clean = String(url || DEFAULT_BACKEND_API_URL).trim().replace(/\/+$/, '');
  return clean.replace(/deadsteam-backend\.unt1tletalks\.workers\.dev/g, 'deadstream-backend.unt1tletalks.workers.dev');
};

export function useNewsFeed(backendApiUrl) {
  const [newsItems, setNewsItems] = useState([]);
  const [newsStatus, setNewsStatus] = useState('loading');
  const [isApiOffline, setIsApiOffline] = useState(false);
  const healthCheckTimeoutRef = useRef(null);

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
  }, [backendApiUrl]);

  // Robust API health check with retry and auto-recovery
  useEffect(() => {
    let active = true;
    const baseUrl = sanitizeBackendUrl(backendApiUrl);

    const checkEndpoint = async (url, timeoutMs) => {
      const controller = new AbortController();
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
      }
    };

    const runHealthCheck = async () => {
      // First attempt: give up to 10 seconds (handles cold starts and initial network negotiation)
      const firstOk = await checkEndpoint(baseUrl, 10000);
      if (!active) return;
      if (firstOk) {
        setIsApiOffline(false);
        return;
      }

      // First attempt failed: wait 2 seconds before retry to smooth over transient glitches
      await new Promise((resolve) => {
        healthCheckTimeoutRef.current = window.setTimeout(resolve, 2000);
      });
      if (!active) return;

      // Second attempt: give up to 12 seconds
      const secondOk = await checkEndpoint(baseUrl, 12000);
      if (!active) return;
      if (secondOk) {
        setIsApiOffline(false);
        return;
      }

      // If baseUrl was a custom endpoint that failed, verify against default backend as fallback
      if (baseUrl !== DEFAULT_BACKEND_API_URL) {
        const fallbackOk = await checkEndpoint(DEFAULT_BACKEND_API_URL, 8000);
        if (!active) return;
        if (fallbackOk) {
          setIsApiOffline(false);
          return;
        }
      }

      // Both attempts (and fallback if applicable) failed: mark API offline
      if (active) {
        setIsApiOffline(true);
      }
    };

    runHealthCheck();

    // Auto-recovery: recheck periodically if offline, or when internet connectivity returns
    const recoveryInterval = window.setInterval(() => {
      if (!active) return;
      checkEndpoint(baseUrl, 6000).then((isOk) => {
        if (active && isOk) {
          setIsApiOffline(false);
        }
      });
    }, 30000);

    const handleOnline = () => {
      if (!active) return;
      runHealthCheck();
    };
    window.addEventListener('online', handleOnline);

    return () => {
      active = false;
      window.clearTimeout(healthCheckTimeoutRef.current);
      window.clearInterval(recoveryInterval);
      window.removeEventListener('online', handleOnline);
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
