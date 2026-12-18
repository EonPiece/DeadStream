import { useCallback, useEffect, useRef, useState } from 'react';

const hiddenStyle = { opacity: 0, x: 0, y: 0, width: 0, height: 0, isFresh: false };

export function useFluidHover(containerRef, { axis = 'y', skipIndex = null } = {}) {
  const [style, setStyle] = useState(hiddenStyle);
  const styleRef = useRef(hiddenStyle);
  const itemsRef = useRef(new Map());
  const activeIndexRef = useRef(null);
  const resizeObserverRef = useRef(null);
  const skipIndexRef = useRef(skipIndex);
  skipIndexRef.current = skipIndex;

  const updatePosition = useCallback((index, isFresh = false) => {
    const element = itemsRef.current.get(index);
    const container = containerRef.current;
    if (!element || !container) return;

    const itemRect = element.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const nextStyle = {
      opacity: 1,
      x: itemRect.left - containerRect.left + container.scrollLeft,
      y: itemRect.top - containerRect.top + container.scrollTop,
      width: itemRect.width,
      height: itemRect.height,
      isFresh,
    };
    const previous = styleRef.current;
    if (previous.opacity && previous.x === nextStyle.x && previous.y === nextStyle.y && previous.width === nextStyle.width && previous.height === nextStyle.height) return;
    styleRef.current = nextStyle;
    setStyle(nextStyle);
  }, [containerRef]);

  const registerItem = useCallback((index, element) => {
    const previous = itemsRef.current.get(index);
    if (previous && previous !== element) resizeObserverRef.current?.unobserve(previous);
    if (element) {
      itemsRef.current.set(index, element);
      resizeObserverRef.current?.observe(element);
    } else {
      itemsRef.current.delete(index);
    }
  }, []);

  const setHovered = useCallback((index) => {
    if (index == null || index === skipIndexRef.current || !itemsRef.current.has(index)) return;
    const isFresh = styleRef.current.opacity === 0;
    activeIndexRef.current = index;
    updatePosition(index, isFresh);
  }, [updatePosition]);

  const hide = useCallback(() => {
    activeIndexRef.current = null;
    if (styleRef.current.opacity === 0 && !styleRef.current.isFresh) return;
    const nextStyle = { ...styleRef.current, opacity: 0, isFresh: false };
    styleRef.current = nextStyle;
    setStyle(nextStyle);
  }, []);

  useEffect(() => {
    if (skipIndex !== null && activeIndexRef.current === skipIndex) {
      hide();
    }
  }, [skipIndex, hide]);

  const handlers = {
    onPointerMove(event) {
      if (event.pointerType === 'touch') return;
      let closestIndex = null;
      let closestDistance = Number.POSITIVE_INFINITY;
      const pointer = axis === 'x' ? event.clientX : event.clientY;
      for (const [index, element] of itemsRef.current) {
        if (!element || element.disabled) continue;
        const rect = element.getBoundingClientRect();
        const center = axis === 'x' ? rect.left + rect.width / 2 : rect.top + rect.height / 2;
        const distance = Math.abs(pointer - center);
        if (distance < closestDistance) {
          closestDistance = distance;
          closestIndex = index;
        }
      }
      if (closestIndex === skipIndexRef.current) {
        if (activeIndexRef.current !== null) hide();
        return;
      }
      if (closestIndex !== null && closestIndex !== activeIndexRef.current) setHovered(closestIndex);
    },
    onMouseLeave: hide,
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      if (activeIndexRef.current !== null) updatePosition(activeIndexRef.current);
    });
    resizeObserverRef.current = observer;
    observer.observe(container);
    itemsRef.current.forEach((element) => observer.observe(element));
    return () => {
      observer.disconnect();
      resizeObserverRef.current = null;
    };
  }, [containerRef, updatePosition]);

  return { style, activeIndex: activeIndexRef.current, setHovered, registerItem, handlers, hide };
}

export function useRegisterFluidHoverItem(registerItem, index, ref) {
  useEffect(() => {
    const element = ref.current;
    registerItem(index, element);
    return () => registerItem(index, null);
  }, [index, registerItem, ref]);
}

export function FluidHoverHighlight({ hover, className = '', insetX = 0, insetY = 0 }) {
  const { opacity, x, y, width, height, isFresh } = hover.style;
  const transition = opacity === 0
    ? 'opacity 90ms ease-out'
    : isFresh
      ? 'opacity 90ms ease-out'
      : 'transform 150ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 90ms ease-out';

  return (
    <div
      aria-hidden="true"
      className={`fluid-hover-highlight pointer-events-none absolute left-0 top-0 z-0 ${className}`}
      style={{
        width: Math.max(0, width - insetX * 2),
        height: Math.max(0, height - insetY * 2),
        opacity,
        transform: `translate3d(${x + insetX}px, ${y + insetY}px, 0)`,
        transition,
        willChange: 'transform, opacity',
      }}
    />
  );
}
