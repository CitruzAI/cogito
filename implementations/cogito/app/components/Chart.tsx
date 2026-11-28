"use client";

import { useId } from "react";
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, LabelList, Legend, Line, LineChart, Pie, PieChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import type { ChartSpec } from "@/lib/bindings";

// System palette (health/stocks style); each var has a light and a dark value in globals.css.
const COLORS = Array.from({ length: 8 }, (_, i) => `var(--c${i + 1})`);
const color = (i: number) => COLORS[i % COLORS.length];
const fmt = (v: unknown) => (typeof v === "number" ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : String(v));
const compact = (v: unknown) => (typeof v === "number" ? Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(v) : String(v));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2013-04" -> "Apr" (or "Apr 13" when the data spans years); anything else is returned as is. */
function shortLabel(raw: string, multiYear: boolean) {
  const m = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(raw);
  if (!m) return raw;
  const name = MONTHS[Number(m[2]) - 1] ?? raw;
  return multiYear ? `${name} ${m[1].slice(2)}` : name;
}
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, Math.max(1, max - 1)).trimEnd()}…` : s);

type TickProps = { x?: number | string; y?: number | string; payload?: { value: unknown }; width?: number | string; visibleTicksCount?: number };

/**
 * X-axis tick that never collides with its neighbours: the label is cut to the width of its own band
 * (axis width / visible ticks) and the full text stays available as a tooltip.
 */
function makeTick(multiYear: boolean) {
  return function Tick({ x = 0, y = 0, payload, width, visibleTicksCount }: TickProps) {
    const full = shortLabel(String(payload?.value ?? ""), multiYear);
    const band = Number(width) && visibleTicksCount ? Number(width) / visibleTicksCount : 80;
    const text = clip(full, Math.max(3, Math.floor((band - 6) / 6.2)));
    return (
      <text x={Number(x)} y={Number(y) + 12} textAnchor="middle" className="chart-tick">
        {text !== full && <title>{full}</title>}
        {text}
      </text>
    );
  };
}

const tooltip = (
  <Tooltip
    formatter={fmt}
    cursor={{ fill: "var(--fill-2)", stroke: "var(--sep)" }}
    contentStyle={{
      background: "var(--material-thick)", backdropFilter: "blur(20px) saturate(180%)", WebkitBackdropFilter: "blur(20px) saturate(180%)",
      border: "0.5px solid var(--sep)", borderRadius: 12, fontSize: 12, color: "var(--label)", boxShadow: "var(--shadow-3)", padding: "8px 12px",
    }}
    labelStyle={{ color: "var(--label-2)", fontWeight: 500, marginBottom: 2 }}
    itemStyle={{ padding: 0, color: "var(--label)", fontWeight: 600 }}
  />
);

export function Chart({ spec }: { spec: ChartSpec }) {
  const gid = useId().replace(/:/g, "");
  const keys = spec.series ?? [spec.y!];
  const labels = spec.data.map((r) => String(r[spec.x] ?? ""));
  const years = new Set(labels.map((l) => /^(\d{4})-\d{2}/.exec(l)?.[1]).filter(Boolean));
  const longest = Math.max(0, ...labels.map((l) => l.length));
  // Long or many category names read better as horizontal bars than as squeezed or tilted ticks.
  const horizontal = spec.type === "bar" && (longest > 14 || (spec.data.length > 6 && longest > 8));
  const height = horizontal ? Math.max(180, spec.data.length * 34 + 24) : 280;
  const legend = keys.length > 1 || spec.type === "pie"
    ? <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, paddingTop: 12 }} /> : null;
  const grid = <CartesianGrid vertical={false} stroke="var(--sep)" strokeDasharray="2 4" />;
  const xAxis = (
    <XAxis dataKey={spec.x} tick={makeTick(years.size > 1)} tickFormatter={(v) => shortLabel(String(v), years.size > 1)} tickLine={false} axisLine={false} height={28}
      // Bars keep one label per bar (cut to fit); lines and areas drop labels that would touch.
      interval={spec.type === "bar" && spec.data.length <= 12 ? 0 : "preserveStartEnd"} minTickGap={14}
      padding={spec.type === "bar" ? undefined : { left: 14, right: 14 }} />
  );
  const yAxis = <YAxis orientation="right" tick={{ fontSize: 11, fill: "var(--label-2)" }} tickFormatter={compact} width={44} tickLine={false} axisLine={false} tickCount={4} />;
  const gradients = (
    <defs>
      {keys.map((k, i) => (
        <linearGradient key={k} id={`${gid}-${i}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color(i)} stopOpacity={0.28} />
          <stop offset="100%" stopColor={color(i)} stopOpacity={0} />
        </linearGradient>
      ))}
    </defs>
  );
  const margin = { top: 8, right: 0, left: 4, bottom: 0 };

  let chart;
  if (horizontal) {
    chart = (
      <BarChart data={spec.data} layout="vertical" margin={{ top: 0, right: 48, left: 0, bottom: 0 }} barCategoryGap={8}>
        <XAxis type="number" hide />
        <YAxis type="category" dataKey={spec.x} width={Math.min(150, longest * 7 + 8)} tick={{ fontSize: 12, fill: "var(--label-2)" }} tickLine={false} axisLine={false}
          tickFormatter={(v: string) => clip(String(v), 22)} />
        {tooltip}
        {legend}
        {keys.map((k, i) => (
          <Bar key={k} dataKey={k} fill={keys.length > 1 ? color(i) : "var(--c1)"} radius={[0, 6, 6, 0]} maxBarSize={20}>
            {keys.length === 1 && <LabelList dataKey={k} position="right" formatter={fmt} className="chart-value" fill="var(--label-2)" />}
          </Bar>
        ))}
      </BarChart>
    );
  } else {
    switch (spec.type) {
      case "bar":
        chart = <BarChart data={spec.data} margin={margin} barCategoryGap="24%">{grid}{xAxis}{yAxis}{tooltip}{legend}{keys.map((k, i) => <Bar key={k} dataKey={k} fill={color(i)} radius={[6, 6, 0, 0]} maxBarSize={36} />)}</BarChart>;
        break;
      case "line":
        chart = keys.length === 1
          // One series: a line over a soft fade, like a stocks chart.
          ? <AreaChart data={spec.data} margin={margin}>{gradients}{grid}{xAxis}{yAxis}{tooltip}<Area type="monotone" dataKey={keys[0]} stroke={color(0)} strokeWidth={2.5} fill={`url(#${gid}-0)`} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--surface)" }} /></AreaChart>
          : <LineChart data={spec.data} margin={margin}>{grid}{xAxis}{yAxis}{tooltip}{legend}{keys.map((k, i) => <Line key={k} type="monotone" dataKey={k} stroke={color(i)} strokeWidth={2.5} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--surface)" }} />)}</LineChart>;
        break;
      case "area":
        chart = <AreaChart data={spec.data} margin={margin}>{gradients}{grid}{xAxis}{yAxis}{tooltip}{legend}{keys.map((k, i) => <Area key={k} type="monotone" dataKey={k} stroke={color(i)} strokeWidth={2.5} fill={`url(#${gid}-${i})`} />)}</AreaChart>;
        break;
      case "pie":
        chart = (
          <PieChart>
            {tooltip}
            {legend}
            <Pie data={spec.data} dataKey={keys[0]} nameKey={spec.x} innerRadius="58%" outerRadius="84%" paddingAngle={2} cornerRadius={5} stroke="none">
              {spec.data.map((_, i) => <Cell key={i} fill={color(i)} />)}
            </Pie>
          </PieChart>
        );
        break;
    }
  }
  return (
    <figure className="chart">
      {spec.title ? <figcaption>{spec.title}</figcaption> : null}
      <div className="chart-body" style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">{chart}</ResponsiveContainer>
      </div>
    </figure>
  );
}
