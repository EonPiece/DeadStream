import { useState, useCallback, useEffect } from 'react';

/**
 * Dynamically applies mask fade to top and bottom of scrollable containers
 * only when there is actual scrollable overflow.
 * - If content fits (no scroll): no mask applied ('none').
 * - If at top: fades bottom edge only (top has 0 fade).
 * - If not at top (scrolled down): top edge has fade.
 * - If at bottom: fades top edge only, bottom has 0 fade so bottom items remain crisp and fully visible.
 * - If in middle: fades both top and bottom edges.
 */
export function useScrollFade(deps = []) {
  const [element, setElement] = useState(null);

  const ref = useCallback((node) => {
    setElement(node);
  }, []);

  useEffect(() => {
    if (!element) return;

    const FADE_SIZE = 32;

    const updateMask = () => {
      const { scrollTop, scrollHeight, clientHeight } = element;
      const maxScroll = scrollHeight - clientHeight;

      if (maxScroll <= 2) {
        element.style.maskImage = 'none';
        element.style.webkitMaskImage = 'none';
        return;
      }

      const isAtTop = scrollTop <= 1;
      const isAtBottom = Math.ceil(scrollTop) >= maxScroll - 1;

      if (isAtTop && !isAtBottom) {
        // At top: fade bottom only
        const mask = `linear-gradient(to bottom, black 0%, black calc(100% - ${FADE_SIZE}px), transparent 100%)`;
        element.style.maskImage = mask;
        element.style.webkitMaskImage = mask;
      } else if (!isAtTop && isAtBottom) {
        // At bottom: fade top only, NO fade at bottom
        const mask = `linear-gradient(to bottom, transparent 0%, black ${FADE_SIZE}px, black 100%)`;
        element.style.maskImage = mask;
        element.style.webkitMaskImage = mask;
      } else if (!isAtTop && !isAtBottom) {
        // In middle: fade both top and bottom
        const mask = `linear-gradient(to bottom, transparent 0%, black ${FADE_SIZE}px, black calc(100% - ${FADE_SIZE}px), transparent 100%)`;
        element.style.maskImage = mask;
        element.style.webkitMaskImage = mask;
      } else {
        element.style.maskImage = 'none';
        element.style.webkitMaskImage = 'none';
      }
    };

    updateMask();

    element.addEventListener('scroll', updateMask, { passive: true });
    window.addEventListener('resize', updateMask, { passive: true });

    let ro;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateMask);
      ro.observe(element);
      Array.from(element.children).forEach((child) => ro.observe(child));
    }

    const frameId = requestAnimationFrame(updateMask);

    return () => {
      cancelAnimationFrame(frameId);
      element.removeEventListener('scroll', updateMask);
      window.removeEventListener('resize', updateMask);
      ro?.disconnect();
    };
  }, [element, ...deps]);

  return ref;
}
