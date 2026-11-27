/** Lightweight bridge so UI components can trigger Web Audio cues through AudioManager. */
export type UiSoundType =
  | 'hover'
  | 'click'
  | 'confirm'
  | 'back'
  | 'toggleOn'
  | 'toggleOff'
  | 'tab'
  | 'slider';

let handler: ((type: UiSoundType) => void) | null = null;

export function setUiAudioHandler(fn: ((type: UiSoundType) => void) | null): void {
  handler = fn;
}

export function playUiSound(type: UiSoundType): void {
  handler?.(type);
}
