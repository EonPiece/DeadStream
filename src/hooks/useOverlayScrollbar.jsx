import { useRef, useEffect } from 'react';

export const useOverlayScrollbar = (scrollRef) => {
  const trackRef = useRef(null);
  const thumbRef = useRef(null);
  const metricsRef = useRef({ hasOverflow: false, thumbHeight: 0 });
  const stopDraggingRef = useRef(null);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;

    let hideTimer;
    let measureFrame = 0;
    let resizeMeasureTimer;
    let isScrolling = false;
    const updateVisibility = () => {
      if (!trackRef.current || !thumbRef.current) return;
      const visible = isScrolling && metricsRef.current.hasOverflow;
      trackRef.current.style.opacity = visible ? '1' : '0';
      thumbRef.current.style.pointerEvents = visible ? 'auto' : 'none';
    };
    const measure = () => {
      const viewportHeight = element.clientHeight;
      const maxScroll = Math.max(0, element.scrollHeight - viewportHeight);
      const thumbHeight = maxScroll > 0
        ? Math.min(viewportHeight, Math.max(28, (viewportHeight * viewportHeight) / element.scrollHeight))
        : viewportHeight;
      const travel = Math.max(0, viewportHeight - thumbHeight);
      const thumbTop = maxScroll > 0 ? (element.scrollTop / maxScroll) * travel : 0;
      metricsRef.current = { hasOverflow: maxScroll > 1, thumbHeight };
      if (thumbRef.current) {
        thumbRef.current.style.height = `${thumbHeight}px`;
        thumbRef.current.style.transform = `translateY(${thumbTop}px)`;
      }
      updateVisibility();
    };
    const scheduleMeasure = () => {
      if (measureFrame) return;
      measureFrame = window.requestAnimationFrame(() => {
        measureFrame = 0;
        measure();
      });
    };
    const scheduleResizeMeasure = () => {
      window.clearTimeout(resizeMeasureTimer);
      resizeMeasureTimer = window.setTimeout(scheduleMeasure, 100);
    };
    const onScroll = () => {
      scheduleMeasure();
      isScrolling = true;
      updateVisibility();
      window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => {
        isScrolling = false;
        updateVisibility();
      }, 650);
    };

    element.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", scheduleResizeMeasure, { passive: true });
    const resizeObserver = new ResizeObserver(scheduleResizeMeasure);
    resizeObserver.observe(element);
    if (element.firstElementChild) resizeObserver.observe(element.firstElementChild);
    scheduleMeasure();

    return () => {
      element.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", scheduleResizeMeasure);
      resizeObserver.disconnect();
      stopDraggingRef.current?.();
      window.clearTimeout(hideTimer);
      window.clearTimeout(resizeMeasureTimer);
      window.cancelAnimationFrame(measureFrame);
    };
  }, [scrollRef]);

  const onThumbPointerDown = (event) => {
    const element = scrollRef.current;
    const { hasOverflow, thumbHeight } = metricsRef.current;
    if (!element || !hasOverflow || thumbHeight >= element.clientHeight) return;
    event.preventDefault();
    event.stopPropagation();
    const startY = event.clientY;
    const startScrollTop = element.scrollTop;
    const travel = element.clientHeight - thumbHeight;
    const maxScroll = element.scrollHeight - element.clientHeight;
    const onPointerMove = (pointerEvent) => {
      if (travel > 0) element.scrollTop = startScrollTop + ((pointerEvent.clientY - startY) / travel) * maxScroll;
    };
    const onPointerUp = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      if (stopDraggingRef.current === onPointerUp) stopDraggingRef.current = null;
    };
    stopDraggingRef.current?.();
    stopDraggingRef.current = onPointerUp;
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp, { once: true });
    window.addEventListener("pointercancel", onPointerUp, { once: true });
  };

  return { trackRef, thumbRef, onThumbPointerDown };
};

export const OverlayScrollbar = ({ trackRef, thumbRef, onThumbPointerDown }) => (
  <div
    ref={trackRef}
    aria-hidden="true"
    className="pointer-events-none absolute inset-y-0 right-0 z-30 w-3 opacity-0 transition-opacity duration-150"
  >
    <div
      ref={thumbRef}
      onPointerDown={onThumbPointerDown}
      className="pointer-events-none absolute right-[3px] w-[4px] rounded-full bg-white/40 hover:bg-white/70 cursor-grab active:cursor-grabbing"
      style={{ height: 0, transform: "translateY(0)", touchAction: "none" }}
    />
  </div>
);
