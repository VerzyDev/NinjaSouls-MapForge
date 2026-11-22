import type { Thing } from '~/domain/thing';
import type { ThingType, FrameDuration, ThingCategory } from '~/domain/tibia';

export const AnimationMode = {
  SYNCHRONOUS: 1,
  ASYNCHRONOUS: 0
} as const;

export const AnimationDirection = {
  FORWARD: 0,
  BACKWARD: 1
} as const;

export const FrameControl = {
  RANDOM: 0xfe,
  AUTOMATIC: -1,
  ASYNCHRONOUS: 0xff
} as const;

export function getFrameDuration(frameDuration: FrameDuration): number {
  if (frameDuration.minimum === frameDuration.maximum) {
    return frameDuration.minimum;
  }

  return frameDuration.minimum + Math.round(Math.random() * (frameDuration.maximum - frameDuration.minimum));
}

export function getDefaultDuration(category: ThingCategory): number {
  switch (category) {
    case 'outfit':
      return 300;
    case 'effect':
      return 100;
    case 'missile':
      return 75;
    default:
      return 500;
  }
}

export function generateDefaultDurations(thing: ThingType, category: ThingCategory): FrameDuration[] {
  if (thing.frameDurations && thing.frameDurations.length === thing.frames) {
    return thing.frameDurations;
  }

  const duration = getDefaultDuration(category);
  const durations: FrameDuration[] = [];
  for (let i = 0; i < thing.frames; i++) {
    durations.push({ minimum: duration, maximum: duration });
  }

  return durations;
}

export function shouldSkipFirstFrame(thing: ThingType, category: ThingCategory): boolean {
  return category === 'outfit' && !thing.animateAlways;
}

export function getStartFrame(thing: ThingType): number {
  if (thing.startFrame > -1) {
    return thing.startFrame;
  }

  return Math.floor(Math.random() * thing.frames);
}

export function getLoopFrame(currentFrame: number, frames: number, loopCount: number, currentLoop: number): number {
  const nextFrame = currentFrame + 1;

  if (nextFrame < frames) {
    return nextFrame;
  }

  if (loopCount === 0) {
    return 0;
  }

  if (currentLoop < loopCount - 1) {
    return 0;
  }

  return currentFrame;
}

export function getPingPongFrame(
  currentFrame: number,
  frames: number,
  direction: number
): { frame: number; newDirection: number } {
  const count = direction === AnimationDirection.FORWARD ? 1 : -1;
  let nextFrame = currentFrame + count;

  let newDirection = direction;

  if (nextFrame < 0 || nextFrame >= frames) {
    newDirection = direction === AnimationDirection.FORWARD ? AnimationDirection.BACKWARD : AnimationDirection.FORWARD;
    nextFrame = currentFrame - count;
  }

  return { newDirection, frame: nextFrame };
}

export const MAX_ANIMATION_STEPS = 128;
const ITEM_TICKS_PER_FRAME = 500;

export interface ItemAnimation {
  steps: number[];
  durations: number[];
  async: boolean;
}

const itemAnimations = new WeakMap<Thing, ItemAnimation | null>();

function buildItemAnimation(thing: Thing): ItemAnimation | null {
  if (thing.frames <= 1) return null;
  const durations = thing.frameDurations;
  const enhanced = !!thing.isAnimation && durations?.length === thing.frames;
  const steps = Array.from({ length: thing.frames }, (_, f) => f);
  if (enhanced && (thing.loopCount ?? 0) < 0) for (let f = thing.frames - 2; f > 0; f--) steps.push(f);
  if (steps.length > MAX_ANIMATION_STEPS) return null;
  const frameMs = (f: number) =>
    enhanced ? Math.max(1, (durations![f].minimum + durations![f].maximum) / 2) : ITEM_TICKS_PER_FRAME;
  return {
    steps,
    durations: steps.map(frameMs),
    async: enhanced && thing.animationMode === AnimationMode.ASYNCHRONOUS
  };
}

export function itemAnimation(thing: Thing): ItemAnimation | null {
  let anim = itemAnimations.get(thing);
  if (anim === undefined) {
    anim = buildItemAnimation(thing);
    itemAnimations.set(thing, anim);
  }
  return anim;
}

export function animationPhase(x: number, y: number, seed: number): number {
  return (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(seed, 83492791)) & 0xffff;
}
