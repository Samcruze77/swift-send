import * as React from "react";
import { cn } from "../../lib/utils";

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link" | "emerald";
  size?: "default" | "sm" | "lg" | "icon";
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "default", size = "default", ...props }, ref) => {
    const baseClasses =
      "inline-flex items-center justify-center whitespace-nowrap rounded-lg text-xs font-semibold ring-offset-slate-950 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 active:scale-[0.98]";

    const variantClasses = {
      default: "bg-slate-100 text-slate-900 hover:bg-white shadow-sm",
      emerald: "bg-emerald-500 text-slate-950 hover:bg-emerald-400 shadow-sm shadow-emerald-500/10",
      destructive: "bg-rose-500 text-white hover:bg-rose-600 shadow-sm",
      outline: "border border-slate-800 bg-transparent text-slate-200 hover:bg-slate-900 hover:border-slate-700",
      secondary: "bg-slate-800 text-slate-100 hover:bg-slate-750 border border-slate-750",
      ghost: "text-slate-400 hover:text-slate-100 hover:bg-slate-850",
      link: "text-emerald-400 underline-offset-4 hover:underline",
    }[variant];

    const sizeClasses = {
      default: "h-9 px-4 py-2",
      sm: "h-8 rounded-md px-3 text-[11px]",
      lg: "h-11 rounded-xl px-6 text-sm",
      icon: "h-9 w-9 p-0",
    }[size];

    return (
      <button
        className={cn(baseClasses, variantClasses, sizeClasses, className)}
        ref={ref}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";

export { Button };
