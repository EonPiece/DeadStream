import { useState, useEffect } from 'react';

export function useNewsFeed(backendApiUrl) {
  const [newsItems, setNewsItems] = useState([]);
  const [newsStatus, setNewsStatus] = useState('loading');
  const [isApiOffline, setIsApiOffline] = useState(false);

  useEffect(() => {
    const baseUrl = String(backendApiUrl || '').trim().replace(/\/$/, '');
    const controller = new AbortController();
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
        if (!controller.signal.aborted) {
          setNewsItems(results);
          setNewsStatus('ready');
        }
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        console.warn('Unable to load DeadStream News:', error);
        setNewsItems([]);
        setNewsStatus('offline');
      });
    return () => controller.abort();
  }, [backendApiUrl]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const baseUrl = String(backendApiUrl || '').trim().replace(/\/+$/, '');
    setIsApiOffline(false);

    const timeout = window.setTimeout(() => controller.abort(), 5000);
    fetch(`${baseUrl}/api/health`, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    })
      .then((response) => {
        if (!response.ok) throw new Error(`API health check returned ${response.status}`);
        return response.json();
      })
      .then((payload) => {
        if (payload?.success !== true) throw new Error('API health check returned an invalid response');
        if (active) setIsApiOffline(false);
      })
      .catch(() => {
        if (active) setIsApiOffline(true);
      })
      .finally(() => window.clearTimeout(timeout));

    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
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
