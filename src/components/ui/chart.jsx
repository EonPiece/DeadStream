import * as React from "react";
import { ResponsiveContainer, Tooltip } from "recharts";

export function ChartContainer({
  id,
  className = "",
  children,
  config = {},
  style = {},
  ...props
}) {
  const chartId = React.useId();
  const uniqueId = id || `chart-${chartId.replace(/:/g, "")}`;

  // Generate color CSS variables from config
  const colorStyles = React.useMemo(() => {
    const vars = {};
    for (const [key, item] of Object.entries(config)) {
      if (item?.color) {
        vars[`--color-${key}`] = item.color;
      }
    }
    return vars;
  }, [config]);

  return (
    <div
      data-chart={uniqueId}
      className={`flex aspect-auto h-[180px] w-full text-xs [&_.recharts-cartesian-axis-tick_text]:fill-gray-400 [&_.recharts-cartesian-grid_line]:stroke-white/10 [&_.recharts-curve.recharts-tooltip-cursor]:stroke-white/20 [&_.recharts-dot]:stroke-transparent ${className}`}
      style={{ ...colorStyles, ...style }}
      {...props}
    >
      <ResponsiveContainer width="100%" height="100%">
        {children}
      </ResponsiveContainer>
    </div>
  );
}

export const ChartTooltip = Tooltip;

export function ChartTooltipContent({
  active,
  payload,
  label,
  className = "",
  indicator = "dot",
  hideLabel = false,
  hideIndicator = false,
  formatter,
  labelFormatter,
  nameKey,
  labelKey,
}) {
  if (!active || !payload?.length) {
    return null;
  }

  return (
    <div
      className={`grid min-w-[8rem] items-start gap-1.5 rounded-lg border border-white/10 bg-[#252627] px-3 py-2 text-xs text-gray-200 shadow-xl backdrop-blur-md ${className}`}
    >
      {!hideLabel && (
        <div className="font-medium text-gray-400">
          {labelFormatter ? labelFormatter(label, payload) : label}
        </div>
      )}
      <div className="grid gap-1.5">
        {payload.map((item, index) => {
          const key = `${item.name || item.dataKey || "value"}`;
          const color = item.color || item.payload?.fill || item.stroke || "currentColor";

          return (
            <div
              key={item.dataKey || index}
              className="flex w-full items-center justify-between gap-3 text-xs"
            >
              <div className="flex items-center gap-1.5">
                {!hideIndicator && (
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                )}
                <span className="capitalize text-gray-300">
                  {item.name || key}
                </span>
              </div>
              <span className="font-semibold text-white tabular-nums">
                {formatter ? formatter(item.value, item.name, item, index, payload) : item.value}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
