"use client";

import { motion, useReducedMotion } from "framer-motion";

const EASE_OUT_QUINT: [number, number, number, number] = [0.22, 1, 0.36, 1];

export const Greeting = () => {
  const prefersReducedMotion = useReducedMotion();

  return (
    <div
      aria-label="OI is ready"
      className="flex flex-col items-center gap-2 px-4 text-center"
      key="overview"
    >
      <motion.h1
        animate={{ opacity: 1, y: 0 }}
        className="font-display text-[clamp(2rem,5vw,3rem)] leading-[1.05] tracking-[-0.02em] text-foreground"
        initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
        transition={{
          delay: prefersReducedMotion ? 0 : 0.2,
          duration: prefersReducedMotion ? 0 : 0.45,
          ease: EASE_OUT_QUINT,
        }}
      >
        What needs doing?
      </motion.h1>
      <motion.p
        animate={{ opacity: 1, y: 0 }}
        className="text-[13px] leading-relaxed text-muted-foreground/75"
        initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
        transition={{
          delay: prefersReducedMotion ? 0 : 0.32,
          duration: prefersReducedMotion ? 0 : 0.45,
          ease: EASE_OUT_QUINT,
        }}
      >
        Describe the task. OI takes it from there.
      </motion.p>
    </div>
  );
};
