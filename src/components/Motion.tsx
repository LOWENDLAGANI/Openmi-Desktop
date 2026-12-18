import React from "react";
import {
  AnimatePresence,
  motion,
  type HTMLMotionProps,
  type Transition,
  type Variants,
} from "motion/react";

/**
 * Shared spring physics presets for Openmi Desktop.
 * All components automatically respect <MotionConfig reducedMotion={...}>.
 */
export const SPRING_SNAPPY: Transition = {
  type: "spring",
  stiffness: 520,
  damping: 34,
  mass: 0.8,
};

export const SPRING_SMOOTH: Transition = {
  type: "spring",
  stiffness: 380,
  damping: 32,
  mass: 0.9,
};

export const SPRING_GENTLE: Transition = {
  type: "spring",
  stiffness: 280,
  damping: 28,
  mass: 1,
};

export const SPRING_BOUNCY: Transition = {
  type: "spring",
  stiffness: 460,
  damping: 24,
  mass: 0.85,
};

/**
 * Stagger container & item variants for cards, grids, and list rows.
 */
export const staggerContainerVariants: Variants = {
  hidden: {},
  visible: {
    transition: {
      staggerChildren: 0.035,
      delayChildren: 0.02,
    },
  },
};

export const staggerItemVariants: Variants = {
  hidden: { opacity: 0, y: 10, scale: 0.985 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: SPRING_SMOOTH,
  },
};

interface StaggerGridProps extends HTMLMotionProps<"div"> {
  children: React.ReactNode;
}

export const StaggerGroup: React.FC<StaggerGridProps> = ({
  children,
  className,
  ...rest
}) => (
  <motion.div
    variants={staggerContainerVariants}
    initial="hidden"
    animate="visible"
    className={className}
    {...rest}
  >
    {children}
  </motion.div>
);

export const StaggerItem: React.FC<StaggerGridProps> = ({
  children,
  className,
  ...rest
}) => (
  <motion.div variants={staggerItemVariants} className={className} {...rest}>
    {children}
  </motion.div>
);

/**
 * Shared-element sliding highlight pill for nav bars, tabs, and segmented controls.
 */
interface SharedPillProps {
  layoutId: string;
  className?: string;
}

export const SharedPill: React.FC<SharedPillProps> = ({
  layoutId,
  className = "absolute inset-0 rounded-lg bg-[var(--surface-elevated)]",
}) => (
  <motion.span
    layoutId={layoutId}
    transition={SPRING_SNAPPY}
    className={`pointer-events-none ${className}`}
    aria-hidden="true"
  />
);

/**
 * Odometer-style rolling number display.
 * Accepts any formatted numeric string (e.g. "14.820M", "RM 29", "$7.49", "85%", "+12").
 * Digits 0-9 roll vertically on a spring reel; prefixes/symbols crossfade cleanly.
 */
const DIGIT_REEL = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

interface RollingDigitProps {
  digit: number;
}

const RollingDigit: React.FC<RollingDigitProps> = ({ digit }) => (
  <span
    className="relative inline-block h-[1.15em] leading-[1.15em] overflow-hidden align-top"
    aria-hidden="true"
  >
    <motion.span
      className="flex flex-col leading-[1.15em]"
      animate={{ y: `${-digit * 1.15}em` }}
      transition={{
        type: "spring",
        stiffness: 340,
        damping: 30,
        mass: 0.75,
      }}
    >
      {DIGIT_REEL.map((d) => (
        <span key={d} className="block h-[1.15em] leading-[1.15em] shrink-0 text-center">
          {d}
        </span>
      ))}
    </motion.span>
  </span>
);

interface RollingNumberProps {
  value: string | number;
  className?: string;
}

export const RollingNumber: React.FC<RollingNumberProps> = ({
  value,
  className = "",
}) => {
  const text = String(value);
  const chars = Array.from(text);

  // Assign stable keys from the right for digits so adding a leading digit
  // (e.g. 9 -> 10) keeps the ones-place reel intact instead of remounting it.
  let digitOffsetFromRight = 0;
  const keyed = new Array<{ ch: string; key: string; isDigit: boolean }>(chars.length);
  for (let i = chars.length - 1; i >= 0; i--) {
    const ch = chars[i];
    const isDigit = ch >= "0" && ch <= "9";
    if (isDigit) {
      keyed[i] = { ch, key: `d-${digitOffsetFromRight++}`, isDigit: true };
    } else {
      keyed[i] = { ch, key: `s-${i}-${ch}`, isDigit: false };
    }
  }

  return (
    <span
      className={`inline-flex items-center leading-[1.15em] tabular-nums ${className}`}
      aria-label={text}
    >
      {keyed.map(({ ch, key, isDigit }) =>
        isDigit ? (
          <RollingDigit key={key} digit={Number(ch)} />
        ) : (
          <span key={key} className="inline-block h-[1.15em] leading-[1.15em] whitespace-pre" aria-hidden="true">
            {ch}
          </span>
        ),
      )}
    </span>
  );
};

/**
 * Morphing icon/content swapper with spring scale + subtle rotation.
 */
interface MorphSwapProps {
  activeKey: string;
  children: React.ReactNode;
  className?: string;
}

export const MorphSwap: React.FC<MorphSwapProps> = ({
  activeKey,
  children,
  className = "inline-flex items-center justify-center",
}) => (
  <AnimatePresence mode="popLayout" initial={false}>
    <motion.span
      key={activeKey}
      initial={{ opacity: 0, scale: 0.72, rotate: -14 }}
      animate={{ opacity: 1, scale: 1, rotate: 0 }}
      exit={{ opacity: 0, scale: 0.72, rotate: 14 }}
      transition={SPRING_SNAPPY}
      className={className}
    >
      {children}
    </motion.span>
  </AnimatePresence>
);
