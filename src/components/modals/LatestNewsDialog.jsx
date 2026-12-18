import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ArrowUpRight, Check, X } from 'lucide-react';
import { DialogShell } from './DialogShell';
import { gameMediaUrl, handleGameImageError } from '../../lib/gameMedia';

const formatPublishedDate = (raw) => {
  if (!raw) return '';
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return raw;
  return new Date(parsed).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
};

export const LatestNewsDialog = ({
  open,
  item,
  backendApiUrl,
  initialDontShowAgain = false,
  onClose,
}) => {
  const [dontShowAgain, setDontShowAgain] = useState(initialDontShowAgain);
  const [imgFailed, setImgFailed] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const imgRef = useRef(null);

  useEffect(() => {
    if (open) {
      setDontShowAgain(Boolean(initialDontShowAgain));
      setImgFailed(false);
      const el = imgRef.current;
      setImgLoaded(Boolean(el && el.complete && el.naturalWidth > 0));
    }
  }, [open, initialDontShowAgain, item?.id]);

  if (!open || !item) return null;

  const mediaSrc = !imgFailed
    ? item.imageUrl || (item.appId ? gameMediaUrl(item, 'header', backendApiUrl) : null)
    : null;
  const formattedDate = formatPublishedDate(item.publishedAt);

  const handleDismiss = () => {
    onClose?.(dontShowAgain);
  };

  const handleOpenExternal = () => {
    if (!item.url) return;
    if (window.__TAURI_INTERNALS__) {
      invoke('open_external_url', { url: item.url }).catch(() => {
        window.open(item.url, '_blank', 'noopener,noreferrer');
      });
    } else {
      window.open(item.url, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <DialogShell
      open={open}
      onDismiss={handleDismiss}
      labelledBy="latest-news-title"
      describedBy="latest-news-summary"
      className="w-full max-w-[440px] overflow-hidden rounded-md border border-white/[0.1] bg-[#2B2C2E] p-0 shadow-[0_24px_80px_-12px_rgba(0,0,0,0.85)]"
    >
      {mediaSrc && (
        <div className="relative aspect-[16/9] w-full overflow-hidden bg-[#1b1c1e]">
          {!imgLoaded && (
            <div aria-hidden="true" className="absolute inset-0 animate-pulse bg-white/[0.04]" />
          )}
          <img
            ref={imgRef}
            src={mediaSrc}
            alt={item.title}
            decoding="async"
            onLoad={() => setImgLoaded(true)}
            onError={(event) => {
              if (item.appId && !item.imageUrl) {
                handleGameImageError(event, item, 'header', backendApiUrl);
                if (event.currentTarget.hidden) setImgFailed(true);
              } else {
                setImgFailed(true);
              }
            }}
            className={`h-full w-full object-cover transition-opacity duration-200 ${
              imgLoaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Close latest news"
            className="absolute right-3 top-3 flex h-7 w-7 items-center justify-center rounded-md bg-black/55 text-zinc-200 backdrop-blur-sm transition-colors hover:bg-black/75 hover:text-white"
          >
            <X size={15} />
          </button>
        </div>
      )}

      <div className="px-6 pt-5 pb-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-1.5 text-[11px] uppercase tracking-wider text-zinc-400">
            <span className="truncate text-zinc-300">{item.category}</span>
            {item.game && (
              <>
                <span className="text-zinc-600">&middot;</span>
                <span className="truncate">{item.game}</span>
              </>
            )}
            {formattedDate && (
              <>
                <span className="text-zinc-600">&middot;</span>
                <span className="shrink-0 normal-case tracking-normal text-zinc-500">
                  {formattedDate}
                </span>
              </>
            )}
          </div>
          {!mediaSrc && (
            <button
              type="button"
              onClick={handleDismiss}
              aria-label="Close latest news"
              className="-mr-1.5 -mt-1 rounded-md p-1.5 text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200"
            >
              <X size={15} />
            </button>
          )}
        </div>

        <h2
          id="latest-news-title"
          className="mt-2 text-[17px] font-medium leading-snug tracking-tight text-white"
        >
          {item.title}
        </h2>

        {item.summary && (
          <p
            id="latest-news-summary"
            className="mt-2 text-[13px] leading-relaxed text-zinc-300"
          >
            {item.summary}
          </p>
        )}
      </div>

      <div className="flex items-center justify-between gap-3 px-6 pb-5 pt-2">
        <button
          type="button"
          role="checkbox"
          aria-checked={dontShowAgain}
          onClick={() => setDontShowAgain((prev) => !prev)}
          className="group inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-400 transition-colors hover:text-zinc-200 select-none"
        >
          <span
            className={`flex h-4 w-4 items-center justify-center rounded-[4px] border transition-colors ${
              dontShowAgain
                ? 'border-white bg-white text-zinc-950'
                : 'border-white/20 bg-white/[0.04] text-transparent group-hover:border-white/35'
            }`}
          >
            <Check size={11} strokeWidth={2.5} />
          </span>
          <span>Don&apos;t show again</span>
        </button>

        <div className="flex items-center gap-2">
          {item.url && (
            <button
              type="button"
              onClick={handleOpenExternal}
              className="inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-xs font-normal text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-white"
            >
              <span>Read more</span>
              <ArrowUpRight size={13} />
            </button>
          )}
          <button
            type="button"
            onClick={handleDismiss}
            className="inline-flex h-8 items-center justify-center rounded-md bg-white px-3.5 text-[13px] font-normal text-zinc-950 transition-colors hover:bg-zinc-200 active:scale-[0.98]"
          >
            Close
          </button>
        </div>
      </div>
    </DialogShell>
  );
};
