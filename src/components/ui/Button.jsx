import React from 'react';

 const typeScale = {
  default: {
    display: "text-4xl leading-tight font-bold",
    title: "text-2xl leading-snug font-bold",
    subtitle: "text-[16px] leading-snug font-bold",
    body: "text-base leading-normal font-normal",
    caption: "text-[14px] leading-tight font-medium",
    micro: "text-[12px] leading-tight font-normal",
  },
  compact: {
    display: "text-3xl leading-tight font-bold",
    title: "text-xl leading-snug font-bold",
    subtitle: "text-[15px] leading-snug font-semibold",
    body: "text-[14px] leading-normal font-normal",
    caption: "text-[13px] leading-tight font-medium",
    micro: "text-[11px] leading-tight font-normal",
  }
};

export function typeClass(role, variant = "default") {
  return typeScale[variant]?.[role] || typeScale.default[role];
}

export const Button = React.forwardRef(({
  className = "",
  variant = "primary",
  size = "default",
  loading = false,
  active = false,
  leadingIcon: LeadingIcon,
  trailingIcon: TrailingIcon,
  asChild = false,
  disabled,
  children,
  ...props
}, ref) => {
  const baseStyles = "inline-flex items-center justify-center transition-[color,background-color,border-color,transform,opacity] duration-150 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 whitespace-nowrap";

  const variants = {
    primary: "bg-white text-black hover:bg-gray-200 active:scale-95",
    secondary: "bg-white/10 text-white hover:bg-white/20 active:scale-95",
    tertiary: "bg-transparent text-white hover:bg-white/10 active:scale-95",
    ghost: "bg-transparent text-white hover:bg-white/5 active:scale-95",
  };

  const sizes = {
    default: "h-9 px-4 rounded-md text-[14px] font-normal",
    compact: "h-7 px-3 rounded-md text-[13px] font-normal",
    icon: "h-9 w-9 rounded-md",
    "icon-compact": "h-7 w-7 rounded-md",
  };

  const variantClass = variants[variant] || variants.primary;
  const sizeClass = sizes[size] || sizes.default;
  const activeClass = active ? "brightness-90 scale-95" : "";

  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={`${baseStyles} ${variantClass} ${sizeClass} ${activeClass} ${className}`}
      {...props}
    >
      {loading && (
        <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-current" fill="none" viewBox="0 0 24 24">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
        </svg>
      )}
      {!loading && LeadingIcon && <LeadingIcon size={16} strokeWidth={2.5} className="mr-2" />}
      {children}
      {!loading && TrailingIcon && <TrailingIcon size={16} strokeWidth={2.5} className="ml-2" />}
    </button>
  );
});

Button.displayName = "Button";
