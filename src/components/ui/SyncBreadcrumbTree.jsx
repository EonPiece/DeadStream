import { ChevronDown, ChevronRight } from 'lucide-react';
import { ToggleSwitch } from './ToggleSwitch';
import { bindInert } from '../../lib/dom';

export const SyncBreadcrumbBar = ({
  segments = [],
  summary = '',
  expanded,
  onToggleExpand,
  presets = [],
}) => (
  <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-[#1c1d1e]/75 px-4 py-2.5">
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px]">
      {segments.map((seg, idx) => (
        <span key={`${seg}-${idx}`} className="inline-flex min-w-0 items-center gap-1.5">
          {idx > 0 && <ChevronRight size={11} className="shrink-0 text-gray-500" aria-hidden="true" />}
          <span
            className={`truncate ${
              idx === segments.length - 1
                ? 'font-semibold text-white'
                : 'font-medium text-gray-400'
            }`}
          >
            {seg}
          </span>
        </span>
      ))}
      {summary && (
        <span className="ml-1 rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-[10px] text-gray-200">
          {summary}
        </span>
      )}
    </div>

    <div className="flex flex-wrap items-center gap-1.5">
      {presets.map((preset) => (
        <button
          key={preset.label}
          type="button"
          aria-pressed={Boolean(preset.active)}
          onClick={preset.onClick}
          className={`inline-flex h-6 items-center rounded border px-2 text-[10px] font-medium transition-colors ${
            preset.active
              ? 'border-white/30 bg-white/[0.14] text-white'
              : 'border-white/10 bg-white/[0.03] text-gray-300 hover:border-white/20 hover:bg-white/[0.08] hover:text-white'
          }`}
        >
          {preset.label}
        </button>
      ))}
      {typeof expanded === 'boolean' && onToggleExpand && (
        <button
          type="button"
          onClick={onToggleExpand}
          aria-expanded={expanded}
          className="inline-flex h-6 items-center gap-1 rounded border border-white/10 bg-white/[0.04] px-2 text-[10px] font-medium text-gray-300 transition-colors hover:border-white/20 hover:bg-white/[0.09] hover:text-white"
        >
          <span>{expanded ? 'Hide options' : 'Customize'}</span>
          <ChevronDown
            size={11}
            style={{ transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
            className={`transition-transform duration-300 ${expanded ? 'rotate-180' : ''}`}
          />
        </button>
      )}
    </div>
  </div>
);

export const SyncCollapsibleBody = ({ expanded, children }) => (
  <div
    aria-hidden={!expanded}
    ref={bindInert(!expanded)}
    style={{ transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
    className={`grid transition-[grid-template-rows,opacity] duration-300 ${
      expanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
    }`}
  >
    <div className="min-h-0 overflow-hidden">
      <div
        style={{ transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
        className={`transition-transform duration-300 ${
          expanded ? 'translate-y-0' : '-translate-y-2'
        }`}
      >
        {children}
      </div>
    </div>
  </div>
);

export const SyncBranchNode = ({
  title,
  description,
  badge = '',
  checked,
  disabled = false,
  onChange,
  level = 0,
  last = false,
  children,
}) => {
  const containerBg =
    level >= 2
      ? 'bg-[#101112] border-white/[0.05] mx-3 mb-2.5 rounded-md'
      : 'bg-[#141516] border-white/[0.06] mx-3.5 mb-3 rounded-lg';

  return (
    <div className={last ? '' : 'border-b border-white/[0.05]'}>
      <div
        className={`flex min-w-0 items-center justify-between gap-3 px-4 transition-colors ${
          level > 0 ? 'py-2.5' : 'py-3'
        } ${disabled ? 'opacity-45' : 'hover:bg-white/[0.02]'}`}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium leading-tight text-white">{title}</span>
            {badge && (
              <span className="rounded bg-white/[0.07] px-1.5 py-0.5 font-mono text-[10px] text-gray-300">
                {badge}
              </span>
            )}
          </div>
          {description && (
            <p className="mt-0.5 max-w-2xl text-[11px] leading-relaxed text-gray-400">{description}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center">
          <ToggleSwitch
            label={title}
            checked={Boolean(checked)}
            disabled={disabled}
            onChange={onChange}
          />
        </div>
      </div>

      {children && (
        <div
          aria-disabled={!checked || disabled}
          ref={bindInert(!checked || disabled)}
          className={`overflow-hidden border transition-opacity duration-200 ${containerBg} ${
            !checked || disabled ? 'pointer-events-none select-none opacity-45' : ''
          }`}
        >
          {children}
        </div>
      )}
    </div>
  );
};
