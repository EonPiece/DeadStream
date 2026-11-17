import { useState, useRef, useEffect, useCallback } from 'react';
import { X, ZoomIn, ZoomOut, RotateCcw, RotateCw, Check, Loader2 } from 'lucide-react';

export const ImageCropModal = ({
  isOpen,
  onClose,
  imageSrc,
  targetKind = 'cover', // 'cover' (2:3) or 'header' (16:9)
  gameTitle = '',
  onApply,
}) => {
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1.0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [rotation, setRotation] = useState(0); // 0, 90, 180, 270
  const [isDragging, setIsDragging] = useState(false);
  const [isApplying, setIsApplying] = useState(false);

  const containerRef = useRef(null);
  const dragStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const imageElementRef = useRef(null);

  const isPortrait = targetKind === 'cover';
  const targetAspect = isPortrait ? 2 / 3 : 16 / 9;
  const outWidth = isPortrait ? 600 : 920;
  const outHeight = isPortrait ? 900 : 518;

  // Reset state when a new image is loaded
  useEffect(() => {
    if (!imageSrc || !isOpen) return;
    setImageLoaded(false);
    setZoom(1.0);
    setPan({ x: 0, y: 0 });
    setRotation(0);
    setIsApplying(false);

    const img = new Image();
    img.onload = () => {
      imageElementRef.current = img;
      setImageSize({ width: img.naturalWidth, height: img.naturalHeight });
      setImageLoaded(true);
    };
    img.src = imageSrc;
  }, [imageSrc, isOpen]);

  // Compute container bounds and max allowable pan
  const getContainerDimensions = useCallback(() => {
    if (!containerRef.current) return { width: 300, height: 300 / targetAspect };
    const rect = containerRef.current.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  }, [targetAspect]);

  // Clamp pan so image always covers the crop frame
  const clampPan = useCallback(
    (newX, newY, currentZoom = zoom, currentRot = rotation) => {
      if (!imageSize.width || !imageSize.height) return { x: 0, y: 0 };
      const { width: boxW, height: boxH } = getContainerDimensions();
      const isSwapped = currentRot % 180 !== 0;
      const naturalW = isSwapped ? imageSize.height : imageSize.width;
      const naturalH = isSwapped ? imageSize.width : imageSize.height;

      const baseScale = Math.max(boxW / naturalW, boxH / naturalH);
      const currentW = naturalW * baseScale * currentZoom;
      const currentH = naturalH * baseScale * currentZoom;

      const maxPanX = Math.max(0, (currentW - boxW) / 2);
      const maxPanY = Math.max(0, (currentH - boxH) / 2);

      return {
        x: Math.min(maxPanX, Math.max(-maxPanX, newX)),
        y: Math.min(maxPanY, Math.max(-maxPanY, newY)),
      };
    },
    [getContainerDimensions, imageSize, rotation, zoom]
  );

  // Drag interaction
  const handlePointerDown = (event) => {
    if (event.button !== 0 || !imageLoaded) return;
    event.preventDefault();
    setIsDragging(true);
    dragStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      panX: pan.x,
      panY: pan.y,
    };
  };

  const handlePointerMove = (event) => {
    if (!isDragging) return;
    event.preventDefault();
    const deltaX = event.clientX - dragStartRef.current.x;
    const deltaY = event.clientY - dragStartRef.current.y;
    const nextPan = clampPan(
      dragStartRef.current.panX + deltaX,
      dragStartRef.current.panY + deltaY
    );
    setPan(nextPan);
  };

  const handlePointerUp = () => {
    setIsDragging(false);
  };

  // Wheel zoom
  const handleWheel = (event) => {
    event.preventDefault();
    const zoomFactor = event.deltaY < 0 ? 0.12 : -0.12;
    setZoom((prev) => {
      const nextZoom = Math.min(3.5, Math.max(1.0, Number((prev + zoomFactor).toFixed(2))));
      setPan((currentPan) => clampPan(currentPan.x, currentPan.y, nextZoom));
      return nextZoom;
    });
  };

  // Slider zoom
  const handleSliderZoom = (newZoom) => {
    const val = Number(newZoom);
    setZoom(val);
    setPan((currentPan) => clampPan(currentPan.x, currentPan.y, val));
  };

  // Rotate 90° clockwise
  const handleRotate = () => {
    setRotation((prev) => {
      const nextRot = (prev + 90) % 360;
      setPan({ x: 0, y: 0 });
      return nextRot;
    });
  };

  // Reset to default scale and center
  const handleReset = () => {
    setZoom(1.0);
    setPan({ x: 0, y: 0 });
    setRotation(0);
  };

  // Export cropped canvas
  const handleApplyCrop = async () => {
    const img = imageElementRef.current;
    if (!img || !imageLoaded || isApplying) return;
    setIsApplying(true);

    try {
      const canvas = document.createElement('canvas');
      canvas.width = outWidth;
      canvas.height = outHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas context unavailable');

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      const { width: boxW, height: boxH } = getContainerDimensions();
      const isSwapped = rotation % 180 !== 0;
      const naturalW = isSwapped ? img.naturalHeight : img.naturalWidth;
      const naturalH = isSwapped ? img.naturalWidth : img.naturalHeight;

      const baseScale = Math.max(boxW / naturalW, boxH / naturalH);
      const currentW = naturalW * baseScale * zoom;
      const currentH = naturalH * baseScale * zoom;

      const scaleToOutput = outWidth / boxW;
      const destW = currentW * scaleToOutput;
      const destH = currentH * scaleToOutput;
      const destX = (outWidth - destW) / 2 + pan.x * scaleToOutput;
      const destY = (outHeight - destH) / 2 + pan.y * scaleToOutput;

      ctx.save();
      const centerX = destX + destW / 2;
      const centerY = destY + destH / 2;
      ctx.translate(centerX, centerY);
      ctx.rotate((rotation * Math.PI) / 180);

      const drawW = isSwapped ? destH : destW;
      const drawH = isSwapped ? destW : destH;
      ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
      ctx.restore();

      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Export failed'))),
          'image/webp',
          0.92
        );
      });

      const arrayBuffer = await blob.arrayBuffer();
      const uint8Bytes = new Uint8Array(arrayBuffer);
      const dataUrl = canvas.toDataURL('image/webp', 0.92);

      await onApply({
        blob,
        bytes: uint8Bytes,
        extension: 'webp',
        dataUrl,
      });

      onClose();
    } catch (err) {
      console.error('Failed to crop artwork:', err);
    } finally {
      setIsApplying(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Crop ${isPortrait ? 'portrait cover' : 'header banner'}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm select-none"
    >
      <div className="relative flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-white/[0.08] bg-[#161616] text-gray-200 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#1a1b1c] px-5 py-3">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-white">
              {isPortrait ? 'Crop portrait cover' : 'Crop header banner'}
            </h3>
            <span className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-gray-400">
              {isPortrait ? '2:3' : '16:9'}
            </span>
            {gameTitle && (
              <span className="max-w-[200px] truncate text-xs text-gray-400">
                • {gameTitle}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isApplying}
            aria-label="Close"
            className="flex h-7 w-7 items-center justify-center rounded text-gray-400 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X size={15} />
          </button>
        </div>

        {/* Viewport Workspace */}
        <div className="flex flex-1 flex-col items-center justify-center overflow-hidden bg-[#0d0e0f] p-6">
          <div
            ref={containerRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onWheel={handleWheel}
            style={{
              width: isPortrait ? '220px' : '400px',
              maxWidth: '100%',
              aspectRatio: `${targetAspect}`,
            }}
            className={`group relative overflow-hidden rounded border border-white/20 bg-black ${
              isDragging ? 'cursor-grabbing' : 'cursor-grab'
            }`}
          >
            {/* Image Layer */}
            {imageLoaded && (
              <img
                src={imageSrc}
                alt="Source preview"
                draggable={false}
                style={{
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotation}deg)`,
                  transformOrigin: 'center center',
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  transition: isDragging ? 'none' : 'transform 0.08s ease-out',
                }}
                className="pointer-events-none absolute inset-0 block select-none"
              />
            )}

            {/* Subtle alignment guide (visible on drag or hover) */}
            <div
              className={`pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3 transition-opacity duration-150 ${
                isDragging ? 'opacity-25' : 'opacity-0 group-hover:opacity-15'
              }`}
            >
              <div className="border-b border-r border-white/40" />
              <div className="border-b border-r border-white/40" />
              <div className="border-b border-r border-white/40" />
              <div className="border-b border-r border-white/40" />
              <div className="border-b border-r border-white/40" />
              <div className="border-b border-r border-white/40" />
              <div className="border-r border-white/40" />
              <div className="border-r border-white/40" />
              <div />
            </div>

            {!imageLoaded && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/60 text-xs text-gray-400">
                <Loader2 size={16} className="mr-2 animate-spin text-gray-400" />
                <span>Loading…</span>
              </div>
            )}
          </div>

          <p className="mt-3 text-[11px] text-gray-500">
            Drag to pan • Mouse wheel or slider to zoom
          </p>
        </div>

        {/* Toolbar */}
        <div className="flex items-center justify-between border-t border-white/[0.06] bg-[#1a1b1c] px-5 py-2.5">
          {/* Zoom Controls */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleSliderZoom(Math.max(1.0, zoom - 0.15))}
              className="text-gray-400 hover:text-white"
              title="Zoom out"
            >
              <ZoomOut size={13} />
            </button>
            <input
              type="range"
              min="1.0"
              max="3.5"
              step="0.05"
              value={zoom}
              onChange={(e) => handleSliderZoom(e.target.value)}
              className="h-1 w-28 cursor-pointer appearance-none rounded bg-white/20 accent-white"
            />
            <button
              type="button"
              onClick={() => handleSliderZoom(Math.min(3.5, zoom + 0.15))}
              className="text-gray-400 hover:text-white"
              title="Zoom in"
            >
              <ZoomIn size={13} />
            </button>
            <span className="w-9 font-mono text-[11px] text-gray-400">
              {Math.round(zoom * 100)}%
            </span>
          </div>

          {/* Tools */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleRotate}
              className="inline-flex h-7 items-center gap-1 rounded border border-white/10 bg-white/[0.03] px-2 text-xs text-gray-300 transition-colors hover:bg-white/[0.08] hover:text-white"
              title="Rotate 90 degrees"
            >
              <RotateCw size={11} />
              <span>Rotate</span>
            </button>

            <button
              type="button"
              onClick={handleReset}
              className="inline-flex h-7 items-center gap-1 rounded border border-white/10 bg-white/[0.03] px-2 text-xs text-gray-300 transition-colors hover:bg-white/[0.08] hover:text-white"
              title="Reset position and zoom"
            >
              <RotateCcw size={11} />
              <span>Reset</span>
            </button>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-white/[0.06] bg-[#161616] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={isApplying}
            className="h-8 rounded-md border border-white/10 bg-transparent px-3.5 text-xs font-medium text-gray-300 transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-40"
          >
            Cancel
          </button>

          <button
            type="button"
            onClick={handleApplyCrop}
            disabled={!imageLoaded || isApplying}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-white px-4 text-xs font-semibold text-black transition-colors hover:bg-neutral-200 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isApplying ? (
              <>
                <Loader2 size={12} className="animate-spin text-black" />
                <span>Applying…</span>
              </>
            ) : (
              <>
                <Check size={13} strokeWidth={2.5} />
                <span>Apply</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
