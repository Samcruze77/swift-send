import * as React from "react";
import { cn } from "../../lib/utils";

export interface BadgeProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: "default" | "secondary" | "destructive" | "outline" | "emerald" | "amber" | "sky" | "purple";
}

function Badge({
  className,
  variant = "default",
  ...props
}: BadgeProps) {
  const variantClasses = {
    default: "border-transparent bg-slate-100 text-slate-900 shadow",
    secondary: "border-slate-800 bg-slate-800/80 text-slate-300",
    destructive: "border-transparent bg-rose-500/15 border border-rose-500/30 text-rose-400",
    outline: "text-slate-300 border-slate-750",
    emerald: "border-emerald-500/30 bg-emerald-500/10 text-emerald-400",
    amber: "border-amber-500/30 bg-amber-500/10 text-amber-400",
    sky: "border-sky-500/30 bg-sky-500/10 text-sky-400",
    purple: "border-purple-500/30 bg-purple-500/10 text-purple-400",
  }[variant];

  return (
    <div
      className={cn(
        "inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-400 focus:ring-offset-2",
        variantClasses,
        className
      )}
      {...props}
    />
  );
}

export { Badge };
