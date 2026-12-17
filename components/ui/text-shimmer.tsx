// Adapted from motion-primitives' TextShimmer (MIT, (c) 2024 ibelick):
// https://github.com/ibelick/motion-primitives/blob/main/components/core/text-shimmer.tsx
// Changes: always a <span> (upstream calls `motion.create` on every render,
// which hands React a new component type each time and restarts the sweep),
// colors from bb's theme tokens instead of fixed zinc/black/white, and the
// caller's className sets layout (upstream forces inline-block, which drops
// the ellipsis of a truncated parent).
import { memo, type CSSProperties } from "react";
import { motion } from "motion/react";
import { cn } from "@/lib/utils";

export interface TextShimmerProps {
  children: string;
  className?: string;
  /** Seconds per sweep. */
  duration?: number;
  /** Half-width of the highlight band, in px per character of `children`. */
  spread?: number;
}

/**
 * Text painted muted with a foreground-coloured band sweeping right to left,
 * looping. The text itself is transparent; two backgrounds clipped to it draw
 * it: the band over a flat base.
 */
export const TextShimmer = memo(function TextShimmer({
  children,
  className,
  duration = 2,
  spread = 2,
}: TextShimmerProps) {
  return (
    <motion.span
      className={cn(
        "bg-[length:250%_100%,auto] bg-clip-text text-transparent [background-repeat:no-repeat,padding-box]",
        className,
      )}
      initial={{ backgroundPosition: "100% center" }}
      animate={{ backgroundPosition: "0% center" }}
      transition={{ repeat: Infinity, duration, ease: "linear" }}
      style={
        {
          "--spread": `${children.length * spread}px`,
          backgroundImage:
            "linear-gradient(90deg, transparent calc(50% - var(--spread)), var(--foreground), transparent calc(50% + var(--spread))), linear-gradient(var(--muted-foreground), var(--muted-foreground))",
        } as CSSProperties
      }
    >
      {children}
    </motion.span>
  );
});
