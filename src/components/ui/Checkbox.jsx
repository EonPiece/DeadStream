import { Check } from 'lucide-react';

const CHECKBOX_SIZES = {
  sm: { box: 'h-4 w-4', icon: 11, stroke: 3 },
  md: { box: 'h-5 w-5', icon: 13, stroke: 3 },
  lg: { box: 'h-6 w-6', icon: 15, stroke: 2.75 },
};

/**
 * Monochrome checkbox matching the DeadStream surface theme (white fill + dark checkmark).
 */
export const Checkbox = ({
  checked = false,
  onChange,
  disabled = false,
  size = 'sm',
  ariaLabel,
  ariaLabelledBy,
  className = '',
}) => {
  const { box, icon, stroke } = CHECKBOX_SIZES[size] || CHECKBOX_SIZES.sm;

  return (
    <span
      className={`relative inline-flex ${box} flex-shrink-0 items-center justify-center rounded border transition-colors focus-within:ring-2 focus-within:ring-white/60 ${
        checked
          ? 'border-white bg-white text-[#18191a]'
          : 'border-white/25 bg-[#1c1d1e] text-transparent hover:border-white/45 group-hover:border-white/45'
      } ${disabled ? 'cursor-not-allowed opacity-50' : ''} ${className}`}
    >
      <input
        type="checkbox"
        checked={Boolean(checked)}
        onChange={(event) => onChange?.(event.target.checked)}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        className="absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
      <Check size={icon} strokeWidth={stroke} className="pointer-events-none" aria-hidden="true" />
    </span>
  );
};
