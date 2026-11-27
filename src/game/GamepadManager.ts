/**
 * GamepadManager.ts
 * Robust, cross-platform Gamepad normalization, detection, and haptic feedback
 * for modern browsers on Linux, macOS, and Windows.
 *
 * Handles:
 * 1. Active polling & background detection without requiring gamepadconnected events.
 * 2. Automatic normalization of W3C 'standard' vs Linux evdev / joydev raw layouts:
 *    - Standard: LX=axes[0], LY=axes[1], RX=axes[2], RY=axes[3], LT=b6, RT=b7.
 *    - Linux Raw: LX=axes[0], LY=axes[1], LT=axes[2], RX=axes[3], RY=axes[4], RT=axes[5], Hat=axes[6..7].
 *    - Prevents classic Linux bug where axis[2] (ABS_Z) triggers infinite camera spin!
 * 3. Dynamic trigger range calibration (auto-adapts between [-1, 1] and [0, 1]).
 * 4. Radial deadzones and precision response curves for analog aiming.
 * 5. Button edge-detection (justPressed) for jump, reload, pause, menus, and zoom.
 * 6. Dummy device filtering (skips composite USB devices with 0 axes and 0 buttons).
 * 7. Dual-motor haptic rumble with fallback to hapticActuators.
 */

export type GamepadLayout = 'standard' | 'linux-raw' | 'custom';

export interface StickState {
  x: number;
  y: number;
  magnitude: number;
  rawX: number;
  rawY: number;
}

export interface ButtonStates {
  a: boolean; // South: A / Cross
  b: boolean; // East: B / Circle
  x: boolean; // West: X / Square
  y: boolean; // North: Y / Triangle
  lb: boolean; // Left Bumper / L1
  rb: boolean; // Right Bumper / R1
  lt: boolean; // Left Trigger / L2
  rt: boolean; // Right Trigger / R2
  back: boolean; // Select / Back / View / Share
  start: boolean; // Start / Menu / Options
  ls: boolean; // Left Stick Click / L3
  rs: boolean; // Right Stick Click / R3
  dpadUp: boolean;
  dpadDown: boolean;
  dpadLeft: boolean;
  dpadRight: boolean;
  guide: boolean; // Home / Xbox / PS button
}

export interface NormalizedGamepad {
  index: number;
  id: string;
  name: string;
  layout: GamepadLayout;
  connected: boolean;
  timestamp: number;
  leftStick: StickState;
  rightStick: StickState;
  leftTrigger: number; // 0.0 to 1.0
  rightTrigger: number; // 0.0 to 1.0
  buttons: ButtonStates;
  justPressed: ButtonStates;
  rawAxes: number[];
  rawButtons: { pressed: boolean; value: number }[];
}

export interface GamepadTelemetry {
  connected: boolean;
  index: number | null;
  id: string | null;
  name: string | null;
  layout: GamepadLayout | null;
  leftStick: StickState;
  rightStick: StickState;
  leftTrigger: number;
  rightTrigger: number;
  buttons: ButtonStates;
  rawAxes: number[];
  rawButtonCount: number;
}

const DEFAULT_BUTTONS: ButtonStates = {
  a: false,
  b: false,
  x: false,
  y: false,
  lb: false,
  rb: false,
  lt: false,
  rt: false,
  back: false,
  start: false,
  ls: false,
  rs: false,
  dpadUp: false,
  dpadDown: false,
  dpadLeft: false,
  dpadRight: false,
  guide: false,
};

const DEFAULT_STICK: StickState = {
  x: 0,
  y: 0,
  magnitude: 0,
  rawX: 0,
  rawY: 0,
};

export class GamepadManager {
  private activeIndex: number | null = null;
  private prevButtons: ButtonStates = { ...DEFAULT_BUTTONS };
  private triggerCalibratedLtNegative: Record<number, boolean> = {};
  private triggerCalibratedRtNegative: Record<number, boolean> = {};
  private lastNormalizedState: NormalizedGamepad | null = null;

  public static formatGamepadName(rawId: string): string {
    const lower = rawId.toLowerCase();
    if (
      lower.includes('dualsense') ||
      lower.includes('dualshock') ||
      lower.includes('playstation') ||
      lower.includes('054c')
    ) {
      return 'PlayStation Controller';
    }
    if (lower.includes('xbox') || lower.includes('xinput') || lower.includes('045e')) {
      return 'Xbox Controller';
    }
    if (
      lower.includes('nintendo') ||
      lower.includes('pro controller') ||
      lower.includes('joy-con') ||
      lower.includes('057e')
    ) {
      return 'Pro Controller';
    }
    if (lower.includes('stadia')) {
      return 'Stadia Controller';
    }
    if (lower.includes('logitech')) {
      return 'Logitech Controller';
    }
    const clean = rawId.replace(/\s*\(.*?\)\s*/g, '').trim();
    return clean.length > 0 && clean.length <= 26 ? clean : 'Gamepad Controller';
  }

  /**
   * Retrieves all real, active gamepads from the browser, filtering out
   * empty dummy devices (such as Linux USB composite nodes with 0 axes and 0 buttons).
   */
  public static getValidGamepads(): Gamepad[] {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      return [];
    }
    try {
      const raw = navigator.getGamepads();
      if (!raw) return [];
      const list: Gamepad[] = [];
      for (let i = 0; i < raw.length; i++) {
        const p = raw[i];
        if (!p || !p.connected) continue;
        // Skip dummy/composite interfaces that have no inputs
        if (p.buttons.length === 0 && p.axes.length === 0) continue;
        list.push(p);
      }
      return list;
    } catch {
      return [];
    }
  }

  /**
   * Detects whether the gamepad uses standard W3C mapping, Linux evdev raw mapping,
   * or a custom/fallback mapping.
   */
  public static detectLayout(pad: Gamepad): GamepadLayout {
    if (pad.mapping === 'standard') {
      return 'standard';
    }
    // On Linux evdev/joydev, unmapped controllers expose:
    // Axis 0 = ABS_X (LX)
    // Axis 1 = ABS_Y (LY)
    // Axis 2 = ABS_Z (Left Trigger)
    // Axis 3 = ABS_RX (Right Stick X)
    // Axis 4 = ABS_RY (Right Stick Y)
    // Axis 5 = ABS_RZ (Right Trigger)
    // Axis 6 = ABS_HAT0X (D-Pad X)
    // Axis 7 = ABS_HAT0Y (D-Pad Y)
    if (pad.axes.length >= 5) {
      return 'linux-raw';
    }
    return 'custom';
  }

  /**
   * Active polling routine to be called every frame (even when paused or loading).
   * Returns normalized gamepad state, or null if no controller is active.
   */
  public poll(): NormalizedGamepad | null {
    const gamepads = GamepadManager.getValidGamepads();
    if (gamepads.length === 0) {
      this.activeIndex = null;
      this.prevButtons = { ...DEFAULT_BUTTONS };
      this.lastNormalizedState = null;
      return null;
    }

    // Pick active gamepad
    let pad: Gamepad | null = null;
    if (this.activeIndex !== null) {
      pad = gamepads.find((p) => p.index === this.activeIndex) ?? null;
    }

    // If active gamepad was unplugged or not yet set, pick the first valid gamepad
    if (!pad) {
      pad = gamepads[0];
      this.activeIndex = pad.index;
    }

    const layout = GamepadManager.detectLayout(pad);
    const padIdx = pad.index;

    // 1. RAW AXES & BUTTONS EXTRACTION
    const rawAxes = pad.axes.slice();
    const rawButtons = pad.buttons.map((b) => ({
      pressed: Boolean(b.pressed),
      value: typeof b.value === 'number' ? b.value : b.pressed ? 1 : 0,
    }));

    // 2. STICK AXES EXTRACTION & NORMALIZATION
    let rawLx = 0;
    let rawLy = 0;
    let rawRx = 0;
    let rawRy = 0;

    let rawLt = 0;
    let rawRt = 0;

    if (layout === 'standard') {
      rawLx = rawAxes[0] ?? 0;
      rawLy = rawAxes[1] ?? 0;
      rawRx = rawAxes[2] ?? 0;
      rawRy = rawAxes[3] ?? 0;

      rawLt = rawButtons[6]?.value ?? 0;
      rawRt = rawButtons[7]?.value ?? 0;
    } else if (layout === 'linux-raw') {
      rawLx = rawAxes[0] ?? 0;
      rawLy = rawAxes[1] ?? 0;

      // CRITICAL FIX FOR LINUX:
      // Axis 2 is Left Trigger (ABS_Z) which idles at -1.0.
      // Axis 3 is Right Stick X (ABS_RX).
      // Axis 4 is Right Stick Y (ABS_RY).
      // Axis 5 is Right Trigger (ABS_RZ).
      const axisLt = rawAxes[2] ?? 0;
      rawRx = rawAxes[3] ?? 0;
      rawRy = rawAxes[4] ?? 0;
      const axisRt = rawAxes[5] ?? 0;

      // Auto-calibrate trigger ranges (adapt between [-1, 1] and [0, 1])
      if (axisLt < -0.2) {
        this.triggerCalibratedLtNegative[padIdx] = true;
      }
      if (axisRt < -0.2) {
        this.triggerCalibratedRtNegative[padIdx] = true;
      }

      const ltNorm = this.triggerCalibratedLtNegative[padIdx]
        ? Math.max(0, (axisLt + 1) / 2)
        : Math.max(0, axisLt);

      const rtNorm = this.triggerCalibratedRtNegative[padIdx]
        ? Math.max(0, (axisRt + 1) / 2)
        : Math.max(0, axisRt);

      const btnLt = rawButtons[6]?.value ?? 0;
      const btnRt = rawButtons[7]?.value ?? 0;

      rawLt = Math.max(btnLt, ltNorm);
      rawRt = Math.max(btnRt, rtNorm);
    } else {
      // Custom / Fallback layout
      rawLx = rawAxes[0] ?? 0;
      rawLy = rawAxes[1] ?? 0;
      rawRx = rawAxes[2] ?? 0;
      rawRy = rawAxes[3] ?? 0;
      rawLt = rawButtons[6]?.value ?? 0;
      rawRt = rawButtons[7]?.value ?? 0;
    }

    // 3. APPLY RADIAL DEADZONES & PRECISION RESPONSE CURVES
    const leftStick = this.applyStickDeadzone(rawLx, rawLy, 0.12, 1.0);
    // Aiming stick uses 1.45 power curve for micro-adjustments + snappy turns
    const rightStick = this.applyStickDeadzone(rawRx, rawRy, 0.09, 1.45);

    const leftTrigger = Math.max(0, Math.min(1, rawLt));
    const rightTrigger = Math.max(0, Math.min(1, rawRt));

    // 4. BUTTONS MAPPING & DPAD HAT FALLBACK
    const btnPressed = (idx: number, threshold = 0.5): boolean => {
      const b = rawButtons[idx];
      return b ? b.pressed || b.value >= threshold : false;
    };

    // D-Pad from digital buttons or Linux Hat axes
    let dpadUp = btnPressed(12);
    let dpadDown = btnPressed(13);
    let dpadLeft = btnPressed(14);
    let dpadRight = btnPressed(15);

    if (layout === 'linux-raw') {
      const hatX = rawAxes[6];
      const hatY = rawAxes[7];
      if (hatX !== undefined) {
        if (hatX < -0.5) dpadLeft = true;
        if (hatX > 0.5) dpadRight = true;
      }
      if (hatY !== undefined) {
        if (hatY < -0.5) dpadUp = true;
        if (hatY > 0.5) dpadDown = true;
      }
    }

    const curButtons: ButtonStates = {
      a: btnPressed(0),
      b: btnPressed(1),
      x: btnPressed(2),
      y: btnPressed(3),
      lb: btnPressed(4),
      rb: btnPressed(5),
      lt: leftTrigger >= 0.22 || btnPressed(6, 0.22),
      rt: rightTrigger >= 0.22 || btnPressed(7, 0.22),
      back: btnPressed(8),
      start: btnPressed(9),
      ls: btnPressed(10),
      rs: btnPressed(11),
      dpadUp,
      dpadDown,
      dpadLeft,
      dpadRight,
      guide: btnPressed(16),
    };

    // 5. EDGE-TRIGGERED JUST-PRESSED CALCULATION
    const justPressed: ButtonStates = {
      a: curButtons.a && !this.prevButtons.a,
      b: curButtons.b && !this.prevButtons.b,
      x: curButtons.x && !this.prevButtons.x,
      y: curButtons.y && !this.prevButtons.y,
      lb: curButtons.lb && !this.prevButtons.lb,
      rb: curButtons.rb && !this.prevButtons.rb,
      lt: curButtons.lt && !this.prevButtons.lt,
      rt: curButtons.rt && !this.prevButtons.rt,
      back: curButtons.back && !this.prevButtons.back,
      start: curButtons.start && !this.prevButtons.start,
      ls: curButtons.ls && !this.prevButtons.ls,
      rs: curButtons.rs && !this.prevButtons.rs,
      dpadUp: curButtons.dpadUp && !this.prevButtons.dpadUp,
      dpadDown: curButtons.dpadDown && !this.prevButtons.dpadDown,
      dpadLeft: curButtons.dpadLeft && !this.prevButtons.dpadLeft,
      dpadRight: curButtons.dpadRight && !this.prevButtons.dpadRight,
      guide: curButtons.guide && !this.prevButtons.guide,
    };

    this.prevButtons = { ...curButtons };

    const normalized: NormalizedGamepad = {
      index: pad.index,
      id: pad.id,
      name: GamepadManager.formatGamepadName(pad.id),
      layout,
      connected: true,
      timestamp: pad.timestamp,
      leftStick,
      rightStick,
      leftTrigger,
      rightTrigger,
      buttons: curButtons,
      justPressed,
      rawAxes,
      rawButtons,
    };

    this.lastNormalizedState = normalized;
    return normalized;
  }

  /**
   * Applies radial deadzone and response curvature to an analog stick.
   */
  private applyStickDeadzone(
    rawX: number,
    rawY: number,
    deadzone: number,
    curvePower = 1.0
  ): StickState {
    const magnitude = Math.hypot(rawX, rawY);
    if (magnitude <= deadzone) {
      return {
        x: 0,
        y: 0,
        magnitude: 0,
        rawX,
        rawY,
      };
    }

    const normalizedMag = Math.min(1.0, (magnitude - deadzone) / (1.0 - deadzone));
    const curvedMag = curvePower === 1.0 ? normalizedMag : Math.pow(normalizedMag, curvePower);

    const nx = (rawX / magnitude) * curvedMag;
    const ny = (rawY / magnitude) * curvedMag;

    return {
      x: nx,
      y: ny,
      magnitude: curvedMag,
      rawX,
      rawY,
    };
  }

  /**
   * Triggers dual-motor haptic rumble on the active controller.
   */
  public async triggerRumble(
    durationMs = 120,
    strongMagnitude = 0.5,
    weakMagnitude = 0.5
  ): Promise<boolean> {
    if (this.activeIndex === null) return false;
    const gamepads = GamepadManager.getValidGamepads();
    const pad = gamepads.find((p) => p.index === this.activeIndex);
    if (!pad) return false;

    try {
      const actuator = (pad as unknown as {
        vibrationActuator?: {
          playEffect?: (
            type: string,
            params: {
              startDelay: number;
              duration: number;
              weakMagnitude: number;
              strongMagnitude: number;
            }
          ) => Promise<unknown>;
        };
        hapticActuators?: Array<{
          pulse?: (value: number, duration: number) => Promise<unknown>;
        }>;
      });

      if (actuator.vibrationActuator?.playEffect) {
        await actuator.vibrationActuator.playEffect('dual-rumble', {
          startDelay: 0,
          duration: durationMs,
          weakMagnitude: Math.max(0, Math.min(1, weakMagnitude)),
          strongMagnitude: Math.max(0, Math.min(1, strongMagnitude)),
        });
        return true;
      }

      if (actuator.hapticActuators && actuator.hapticActuators.length > 0) {
        const haptic = actuator.hapticActuators[0];
        if (typeof haptic?.pulse === 'function') {
          await haptic.pulse(Math.max(weakMagnitude, strongMagnitude), durationMs);
          return true;
        }
      }
    } catch {
      // Haptic not supported or permission denied
    }
    return false;
  }

  /**
   * Returns telemetry snapshot for HUD & Settings diagnostics.
   */
  public getTelemetry(): GamepadTelemetry {
    if (this.lastNormalizedState) {
      return {
        connected: true,
        index: this.lastNormalizedState.index,
        id: this.lastNormalizedState.id,
        name: this.lastNormalizedState.name,
        layout: this.lastNormalizedState.layout,
        leftStick: this.lastNormalizedState.leftStick,
        rightStick: this.lastNormalizedState.rightStick,
        leftTrigger: this.lastNormalizedState.leftTrigger,
        rightTrigger: this.lastNormalizedState.rightTrigger,
        buttons: this.lastNormalizedState.buttons,
        rawAxes: this.lastNormalizedState.rawAxes,
        rawButtonCount: this.lastNormalizedState.rawButtons.length,
      };
    }

    return {
      connected: false,
      index: null,
      id: null,
      name: null,
      layout: null,
      leftStick: { ...DEFAULT_STICK },
      rightStick: { ...DEFAULT_STICK },
      leftTrigger: 0,
      rightTrigger: 0,
      buttons: { ...DEFAULT_BUTTONS },
      rawAxes: [],
      rawButtonCount: 0,
    };
  }
}
