import { useRef, useState, useEffect } from 'react';
import { Plus, Check, Minus, LoaderCircle } from 'lucide-react';
import { Button } from '../ui/Button';

export const LibraryActionButton = ({ game, isInLibrary, onToggle, compact = false }) => {
  const [actionState, setActionState] = useState('idle');
  const [isHovered, setIsHovered] = useState(false);
  const timersRef = useRef({ action: null, reset: null });
  const isBusy = actionState === 'adding' || actionState === 'removing';
  const visibleState = actionState === 'idle' ? (isInLibrary ? 'in-library' : 'idle') : actionState;
  const isHoverRemove = isHovered && visibleState === 'in-library' && !isBusy;
  const isChecked = (visibleState === 'added' || visibleState === 'in-library') && !isHoverRemove;
  const showMinus = visibleState === 'removed' || isHoverRemove;

  useEffect(() => () => {
    window.clearTimeout(timersRef.current.action);
    window.clearTimeout(timersRef.current.reset);
  }, []);

  const handleClick = async () => {
    if (isBusy) return;
    window.clearTimeout(timersRef.current.action);
    window.clearTimeout(timersRef.current.reset);
    const adding = !isInLibrary;
    setActionState(adding ? 'adding' : 'removing');
    try {
      await onToggle?.();
      setActionState(adding ? 'added' : 'removed');
    } catch {
      setActionState('idle');
    } finally {
      timersRef.current.reset = window.setTimeout(() => setActionState('idle'), 1100);
    }
  };

  const accessibleLabel = visibleState === 'adding'
    ? `Adding ${game.title} to your library`
    : visibleState === 'added'
      ? `${game.title} added to your library`
      : visibleState === 'removing'
        ? `Removing ${game.title} from your library`
        : visibleState === 'removed'
          ? `${game.title} removed from your library`
          : isInLibrary
            ? `Remove ${game.title} from your library`
            : `Add ${game.title} to your library`;

  const icon = (
    <span className="library-action-icon-wrap" aria-hidden="true">
      <Plus size={17} strokeWidth={2.3} className={`library-action-icon ${visibleState === 'idle' ? 'is-visible' : ''}`} />
      <LoaderCircle size={17} strokeWidth={2.1} className={`library-action-icon ${isBusy ? 'is-visible library-action-spinner' : ''}`} />
      <Check size={17} strokeWidth={2.4} className={`library-action-icon ${isChecked ? 'is-visible' : ''}`} />
      <Minus size={16} strokeWidth={2.5} className={`library-action-icon ${showMinus ? 'is-visible' : ''}`} />
    </span>
  );

  if (compact) {
    const compactStateClass = visibleState === 'adding' || visibleState === 'removing'
      ? 'bg-[#343638]/95 text-white'
      : visibleState === 'added'
        ? 'bg-[#5c9145] text-white'
        : isHoverRemove
          ? 'bg-[#a94242]/95 text-white'
          : visibleState === 'in-library'
            ? 'bg-[#3a3c3e] text-gray-100 hover:bg-[#a94242]/95'
            : visibleState === 'removed'
              ? 'bg-[#a94242]/95 text-white'
              : 'bg-[#242628]/85 text-gray-200 hover:bg-[#343638]/95';
    return (
      <button
        type="button"
        onClick={handleClick}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        disabled={isBusy}
        aria-label={accessibleLabel}
        aria-busy={isBusy}
        title={accessibleLabel}
        className={`absolute right-2 top-2 z-10 flex h-8 w-8 items-center justify-center rounded-sm shadow-md transition-[background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:cursor-wait ${compactStateClass}`}
      >
        {icon}
        <span className="sr-only" aria-live="polite">{accessibleLabel}</span>
      </button>
    );
  }

  const bannerStateClass = visibleState === 'adding' || visibleState === 'removing'
    ? '!bg-[#343638] !text-white'
    : visibleState === 'added'
      ? '!bg-[#5c9145] !text-white'
      : isHoverRemove
        ? '!bg-[#a94242] !text-white'
        : visibleState === 'in-library'
          ? '!bg-[#3a3c3e] !text-white hover:!bg-[#a94242]'
          : visibleState === 'removed'
            ? '!bg-[#a94242] !text-white'
            : '!bg-white !text-black hover:!bg-gray-200';
  const bannerLabel = visibleState === 'adding' ? 'Adding…'
    : visibleState === 'added' ? 'Added to Library'
      : isHoverRemove ? 'Remove from Library'
        : visibleState === 'in-library' ? 'In Library'
          : visibleState === 'removing' ? 'Removing…'
            : visibleState === 'removed' ? 'Removed'
              : 'Add to Library';

  return (
    <Button
      variant="primary"
      disabled={isBusy}
      aria-label={accessibleLabel}
      aria-busy={isBusy}
      onClick={handleClick}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      className={`shadow-lg pointer-events-auto gap-2 ${bannerStateClass}`}
    >
      {icon}
      {bannerLabel}
      <span className="sr-only" aria-live="polite">{accessibleLabel}</span>
    </Button>
  );
};
