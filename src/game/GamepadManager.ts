/**
 * GamepadManager.ts
 * Robust, cross-platform Gamepad normalization, detection, and haptic feedback
 * for modern browsers on Linux, macOS, and Windows.
 *
 * Handles:
 * 1. Active polling & background detection without requiring gamepadconnected events.
 * 2. Automatic normalization of W3C 'standard' vs Linux evdev / joydev raw layouts:
 *    - Standard: LX=axes[0], LY=axes[1], RX=axes[2], RY=axes[3], LT=b6, RT=b7.
 *    - Linux Raw (Linux desktop only): LX=axes[0], LY=axes[1], LT=axes[2], RX=axes[3], RY=axes[4],
 *      RT=axes[5], Hat=axes[6..7]; buttons Back=6, Start=7, Guide=8, L3=9, R3=10.
 *    - Custom (any other non-standard pad): sticks/triggers told apart by rest value.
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
  /**
   * Per-pad axis roles for the 'custom' layout, learned from the first poll.
   * Axes resting far from 0 (around -1) are triggers; the rest are sticks.
   * Keyed by `${index}|${id}` so a different pad in the same slot is re-learned.
   */
  private customAxisRoles: Record<string, { sticks: number[]; triggers: number[] }> = {};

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
    //
    // That layout only exists on Linux. On other OSes a non-standard pad with 5+
    // axes is laid out differently (e.g. DualShock 4 in Firefox on macOS is
    // [LX, LY, RX, L2, R2, RY]), and reading it as Linux made the camera spin.
    if (pad.axes.length >= 5 && GamepadManager.isLinuxDesktop()) {
      return 'linux-raw';
    }
    return 'custom';
  }

  /** True when the player is actually touching the pad (not just that it is plugged in). */
  public static isActivelyUsed(pad: NormalizedGamepad): boolean {
    if (pad.leftStick.magnitude > 0.35 || pad.rightStick.magnitude > 0.35) return true;
    if (pad.leftTrigger > 0.3 || pad.rightTrigger > 0.3) return true;
    const b = pad.buttons;
    for (const key in b) {
      if (b[key as keyof ButtonStates]) return true;
    }
    return false;
  }

  private static isLinuxDesktop(): boolean {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    return /Linux/i.test(ua) && !/Android/i.test(ua);
  }

  /**
   * Learn which axes are sticks and which are triggers for a non-standard pad.
   * Called on the first poll of a pad, when it is normally at rest: sticks rest
   * near 0 and analog triggers rest near -1.
   */
  private learnCustomAxisRoles(key: string, axes: readonly number[]): { sticks: number[]; triggers: number[] } {
    const sticks: number[] = [];
    const triggers: number[] = [];
    for (let i = 0; i < axes.length; i++) {
      // Axes 0/1 are the left stick on every known layout.
      if (i >= 2 && Math.abs(axes[i] ?? 0) > 0.5) {
        triggers.push(i);
      } else {
        sticks.push(i);
      }
    }
    const roles = { sticks, triggers };
    this.customAxisRoles[key] = roles;
    return roles;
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

    // Switch to another pad as soon as it has a button pressed, so a virtual
    // pad (e.g. Steam Input) or an idle flight stick in slot 0 doesn't hide
    // the controller the player is actually using.
    if (gamepads.length > 1) {
      for (const other of gamepads) {
        if (other === pad) continue;
        if (other.buttons.some((b) => b.pressed)) {
          pad = other;
          this.activeIndex = other.index;
          this.prevButtons = { ...DEFAULT_BUTTONS };
          break;
        }
      }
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

      // On evdev, buttons 6/7 are Back/Start (not triggers), so the triggers
      // come from the axes only.
      rawLt = ltNorm;
      rawRt = rtNorm;
    } else {
      // Custom / fallback layout: sticks are the axes that rest near 0, and
      // triggers are the ones that rest near -1 (learned on first sight).
      const key = `${padIdx}|${pad.id}`;
      const roles = this.customAxisRoles[key] ?? this.learnCustomAxisRoles(key, rawAxes);
      rawLx = rawAxes[roles.sticks[0]] ?? 0;
      rawLy = rawAxes[roles.sticks[1]] ?? 0;
      rawRx = rawAxes[roles.sticks[2]] ?? 0;
      rawRy = rawAxes[roles.sticks[3]] ?? 0;

      const axisTrigger = (slot: number): number => {
        const idx = roles.triggers[slot];
        if (idx === undefined) return 0;
        return Math.max(0, ((rawAxes[idx] ?? -1) + 1) / 2);
      };
      rawLt = Math.max(rawButtons[6]?.value ?? 0, axisTrigger(0));
      rawRt = Math.max(rawButtons[7]?.value ?? 0, axisTrigger(1));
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

    // Linux evdev numbers buttons differently from the W3C standard mapping:
    // 0 A, 1 B, 2 X, 3 Y, 4 LB, 5 RB, 6 Back, 7 Start, 8 Guide, 9 L3, 10 R3.
    // Using standard indices there made Start fire the rifle, Back aim, and
    // left no way to pause.
    const isLinuxRaw = layout === 'linux-raw';
    const curButtons: ButtonStates = {
      a: btnPressed(0),
      b: btnPressed(1),
      x: btnPressed(2),
      y: btnPressed(3),
      lb: btnPressed(4),
      rb: btnPressed(5),
      lt: leftTrigger >= 0.22 || (!isLinuxRaw && btnPressed(6, 0.22)),
      rt: rightTrigger >= 0.22 || (!isLinuxRaw && btnPressed(7, 0.22)),
      back: btnPressed(isLinuxRaw ? 6 : 8),
      start: btnPressed(isLinuxRaw ? 7 : 9),
      ls: btnPressed(isLinuxRaw ? 9 : 10),
      rs: btnPressed(isLinuxRaw ? 10 : 11),
      dpadUp,
      dpadDown,
      dpadLeft,
      dpadRight,
      guide: btnPressed(isLinuxRaw ? 8 : 16),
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
