import { createContext, useContext } from 'react';

/**
 * Shared motion settings (plan 10.2 rubric: one easing family, springs with shared settings).
 * The storyboard slows everything with MotionScale (0.25× → four times longer).
 */
export const MotionScale = createContext(1);

export function useMotionScale(): number {
  return useContext(MotionScale);
}
