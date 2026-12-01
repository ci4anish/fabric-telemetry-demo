import { motion, type Transition } from 'motion/react';
import { createContext, useContext, type ReactNode } from 'react';

/**
 * Shared motion settings (plan 10.2 rubric): one easing family, springs with shared settings.
 * Enters and exits ~0.28 s, travel ~0.55 s, a cell flash ~0.6 s. The storyboard slows all of it
 * with MotionScale (0.25 → four times longer).
 */
export const MotionScale = createContext(1);

const SPRING = { type: 'spring', bounce: 0.15 } as const;

export function useSprings() {
  const scale = useContext(MotionScale);
  const d = (s: number) => s / scale;
  return {
    enter: { ...SPRING, visualDuration: d(0.28) } satisfies Transition,
    travel: { ...SPRING, bounce: 0.1, visualDuration: d(0.55) } satisfies Transition,
    flash: { type: 'spring', bounce: 0, visualDuration: d(0.6) } satisfies Transition,
    pulse: {
      type: 'spring',
      bounce: 0,
      visualDuration: d(0.9),
      repeat: Infinity,
      repeatType: 'mirror',
    } satisfies Transition,
    stagger: d(0.06),
  };
}

const FLASH_FROM = 'rgba(230, 238, 251, 1)';
const FLASH_TO = 'rgba(230, 238, 251, 0)';

/**
 * Something the server just changed (rubric 5: motion in the product starts only from a server
 * push). Re-keyed by the row's version, so each push flashes it once; the first render does not.
 */
export function Flash({
  version,
  as = 'div',
  className,
  children,
  ...rest
}: {
  version: number;
  as?: 'div' | 'tr';
  className?: string;
  children: ReactNode;
} & Record<`data-${string}`, string>) {
  const springs = useSprings();
  const Tag = as === 'tr' ? motion.tr : motion.div;
  return (
    <Tag
      key={version}
      className={className}
      initial={version > 1 ? { backgroundColor: FLASH_FROM } : false}
      animate={{ backgroundColor: FLASH_TO }}
      transition={springs.flash}
      {...rest}
    >
      {children}
    </Tag>
  );
}
