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

type LinuxRawOrder = 'xpad' | 'hid-microsoft';

interface AxisStats {
  initial: number;
  min: number;
  max: number;
  nearNegCount: number;
  nearZeroCount: number;
  seenPositive: boolean;
  samples: number;
}

interface CustomPadCalibration {
  axes: Record<number, AxisStats>;
  allZeroInitial: boolean;
}

export class GamepadManager {
  private activeIndex: number | null = null;
  private activePadKey: string | null = null;
  private prevButtons: ButtonStates = { ...DEFAULT_BUTTONS };
  private linuxRawOrder: Record<string, LinuxRawOrder> = {};
  private triggerCalibratedLtNegative: Record<string, boolean> = {};
  private triggerCalibratedRtNegative: Record<string, boolean> = {};
  private hid15Gapped: Record<string, boolean> = {};
  private lastNormalizedState: NormalizedGamepad | null = null;
  /**
   * Per-pad axis statistics for the 'custom' layout, tracked over time so
   * sticks, -1-resting triggers, and 0-resting triggers are never misclassified
   * by a single startup frame. Keyed by `${index}|${id}`.
   */
  private customCalibration: Record<string, CustomPadCalibration> = {};

  private static finiteOr(value: unknown, fallback = 0): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }

  public static formatGamepadName(rawId: string): string {
    const id = typeof rawId === 'string' ? rawId : '';
    const lower = id.toLowerCase();
    if (
      lower.includes('dualsense') ||
      lower.includes('dualshock') ||
      lower.includes('playstation') ||
      lower.includes('054c')
    ) {
      return 'PlayStation Controller';
    }
    if (
      lower.includes('xbox') ||
      lower.includes('xinput') ||
      lower.includes('045e') ||
      lower.includes('microsoft') ||
      lower.includes('0b12') ||
      lower.includes('0b13') ||
      lower.includes('02ea') ||
      lower.includes('02dd') ||
      lower.includes('02ff')
    ) {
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
    const clean = id.replace(/\s*\(.*?\)\s*/g, '').trim();
    return clean.length > 0 && clean.length <= 26 ? clean : 'Gamepad Controller';
  }

  /**
   * Retrieves all real, active gamepads from the browser, filtering out
   * empty dummy devices (such as Linux USB composite nodes with 0 axes and 0 buttons).
   */
  public static getValidGamepads(): Gamepad[] {
    if (typeof navigator === 'undefined') {
      return [];
    }
    const nav = navigator as Navigator & {
      webkitGetGamepads?: () => (Gamepad | null)[];
    };
    const hasStandard = typeof nav.getGamepads === 'function';
    const hasWebkit = typeof nav.webkitGetGamepads === 'function';
    if (!hasStandard && !hasWebkit) {
      return [];
    }
    try {
      const raw = hasStandard ? nav.getGamepads() : nav.webkitGetGamepads!();
      if (!raw) return [];
      const list: Gamepad[] = [];
      for (let i = 0; i < raw.length; i++) {
        const p = raw[i];
        if (!p || !p.connected) continue;
        // Skip dummy/composite interfaces that have no inputs
        const btnLen = p.buttons?.length ?? 0;
        const axisLen = p.axes?.length ?? 0;
        if (btnLen === 0 && axisLen === 0) continue;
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
    if ((pad.axes?.length ?? 0) >= 5 && GamepadManager.isLinuxDesktop()) {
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
   * Distinguishes Linux `xpad`/`xpadneo` (`[LX, LY, LT, RX, RY, RT]`) from
   * `hid-microsoft` / Xbox Series|One Bluetooth (`[LX, LY, RX, RY, LT, RT]`)
   * on first sight using resting axis values, keyed by `${index}|${id}`.
   */
  private resolveLinuxRawOrder(key: string, axes: readonly number[]): LinuxRawOrder {
    const existing = this.linuxRawOrder[key];
    if (existing) return existing;

    const a2 = axes[2] ?? 0;
    const a3 = axes[3] ?? 0;
    const a4 = axes[4] ?? 0;
    const a5 = axes[5] ?? 0;

    let order: LinuxRawOrder;
    if (a2 < -0.5 && Math.abs(a3) < 0.5 && Math.abs(a4) < 0.5) {
      order = 'xpad';
    } else if (Math.abs(a2) < 0.5 && Math.abs(a3) < 0.5) {
      order = 'hid-microsoft';
    } else if (a2 < -0.5 && a5 < -0.5) {
      order = 'xpad';
    } else if (a4 < -0.5 && a5 < -0.5) {
      order = 'hid-microsoft';
    } else {
      order = a2 < -0.5 ? 'xpad' : 'hid-microsoft';
    }

    this.linuxRawOrder[key] = order;
    return order;
  }

  private static isRestNegative(stats: AxisStats, allZeroInitial: boolean): boolean {
    if (stats.min >= -0.5) return false;
    if (stats.initial < -0.5) {
      // Started near -1: stays negative-resting unless it spends more frames
      // resting near 0 than near -1 (e.g. a stick held left on frame 1 and released).
      return stats.nearNegCount >= stats.nearZeroCount;
    }
    // Started near 0: only treat as negative-resting if all candidate axes
    // started near 0 (browser init delay) and it settled near -1 without going positive.
    return (
      allZeroInitial &&
      stats.nearNegCount >= 2 &&
      stats.nearNegCount >= stats.nearZeroCount &&
      stats.samples <= 15 &&
      !stats.seenPositive
    );
  }

  /**
   * Updates per-axis baseline/min/max stats over time and derives stick and
   * trigger indices for a 'custom' (non-standard) pad.
   */
  private updateCustomCalibration(
    key: string,
    srcAxes: readonly number[] | undefined,
    rawAxes: readonly number[]
  ): { sticks: number[]; triggers: number[]; cal: CustomPadCalibration } {
    let cal = this.customCalibration[key];
    if (!cal) {
      const candidateCount = Math.min(rawAxes.length, 6);
      let allZeroInitial = candidateCount >= 4;
      for (let i = 0; i < candidateCount; i++) {
        const raw = srcAxes?.[i];
        const v = GamepadManager.finiteOr(raw, 0);
        if (Math.abs(v) >= 0.25) {
          allZeroInitial = false;
          break;
        }
      }
      cal = { axes: {}, allZeroInitial };
      this.customCalibration[key] = cal;
    }

    const limit = Math.min(rawAxes.length, 6);
    for (let i = 0; i < limit; i++) {
      const raw = srcAxes?.[i];
      if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;

      const existing = cal.axes[i];
      if (!existing) {
        cal.axes[i] = {
          initial: raw,
          min: raw,
          max: raw,
          nearNegCount: raw < -0.5 ? 1 : 0,
          nearZeroCount: Math.abs(raw) < 0.25 ? 1 : 0,
          seenPositive: raw > 0.25,
          samples: 1,
        };
      } else {
        existing.min = Math.min(existing.min, raw);
        existing.max = Math.max(existing.max, raw);
        if (raw < -0.5) existing.nearNegCount += 1;
        if (Math.abs(raw) < 0.25) existing.nearZeroCount += 1;
        if (raw > 0.25) existing.seenPositive = true;
        existing.samples += 1;
      }
    }

    const sticks: number[] = [];
    if (limit > 0) sticks.push(0);
    if (limit > 1) sticks.push(1);

    const negTriggers: number[] = [];
    const other: number[] = [];

    for (let i = 2; i < limit; i++) {
      const st = cal.axes[i];
      if (st && GamepadManager.isRestNegative(st, cal.allZeroInitial)) {
        negTriggers.push(i);
      } else {
        other.push(i);
      }
    }

    // If more than 2 axes currently look negative-resting (e.g. stick held left
    // on frame 1), keep the 2 that spent fewest frames near 0 and have lowest max.
    if (negTriggers.length > 2) {
      negTriggers.sort((a, b) => {
        const zDiff = (cal.axes[a]?.nearZeroCount ?? 0) - (cal.axes[b]?.nearZeroCount ?? 0);
        if (zDiff !== 0) return zDiff;
        return (cal.axes[a]?.max ?? 0) - (cal.axes[b]?.max ?? 0);
      });
      const demoted = negTriggers.splice(2);
      other.push(...demoted);
    }

    // Prefer axes that have moved negative (bidirectional [-1, 1] sticks) over
    // axes that stay >= 0 (0-resting triggers) when selecting RX/RY.
    other.sort((a, b) => {
      const aStick = (cal.axes[a]?.min ?? 0) < -0.35 ? 0 : 1;
      const bStick = (cal.axes[b]?.min ?? 0) < -0.35 ? 0 : 1;
      if (aStick !== bStick) return aStick - bStick;
      return a - b;
    });

    while (sticks.length < 4 && other.length > 0) {
      sticks.push(other.shift()!);
    }

    const triggers = [...negTriggers, ...other];
    sticks.sort((a, b) => a - b);
    triggers.sort((a, b) => a - b);

    return { sticks, triggers, cal };
  }

  /**
   * Active polling routine to be called every frame (even when paused or loading).
   * Returns normalized gamepad state, or null if no controller is active.
   */
  public poll(): NormalizedGamepad | null {
    const gamepads = GamepadManager.getValidGamepads();
    if (gamepads.length === 0) {
      this.activeIndex = null;
      this.activePadKey = null;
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
        if (other.buttons?.some((b) => Boolean(b?.pressed))) {
          pad = other;
          this.activeIndex = other.index;
          break;
        }
      }
    }

    // If active gamepad was unplugged or not yet set, pick the first valid gamepad
    if (!pad) {
      pad = gamepads[0];
      this.activeIndex = pad.index;
    }

    const padIdx = pad.index;
    const padId = typeof pad.id === 'string' ? pad.id : '';
    const key = `${padIdx}|${padId}`;
    if (this.activePadKey !== key) {
      this.activePadKey = key;
      this.prevButtons = { ...DEFAULT_BUTTONS };
    }

    const layout = GamepadManager.detectLayout(pad);

    // 1. RAW AXES & BUTTONS EXTRACTION (NaN / non-finite guarded)
    const srcAxes = pad.axes ?? [];
    const rawAxes: number[] = [];
    for (let i = 0; i < srcAxes.length; i++) {
      rawAxes.push(GamepadManager.finiteOr(srcAxes[i], 0));
    }

    const srcButtons = pad.buttons ?? [];
    const rawButtons: { pressed: boolean; value: number }[] = [];
    for (let i = 0; i < srcButtons.length; i++) {
      const b = srcButtons[i];
      if (!b) {
        rawButtons.push({ pressed: false, value: 0 });
        continue;
      }
      const pressed = Boolean(b.pressed);
      const value = GamepadManager.finiteOr(b.value, pressed ? 1 : 0);
      rawButtons.push({ pressed, value });
    }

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
      const order = this.resolveLinuxRawOrder(key, rawAxes);
      rawLx = rawAxes[0] ?? 0;
      rawLy = rawAxes[1] ?? 0;

      let axisLt = 0;
      let axisRt = 0;
      if (order === 'xpad') {
        axisLt = rawAxes[2] ?? 0;
        rawRx = rawAxes[3] ?? 0;
        rawRy = rawAxes[4] ?? 0;
        axisRt = rawAxes[5] ?? 0;
      } else {
        rawRx = rawAxes[2] ?? 0;
        rawRy = rawAxes[3] ?? 0;
        axisLt = rawAxes[4] ?? 0;
        axisRt = rawAxes[5] ?? 0;
      }

      // Auto-calibrate trigger ranges per pad key (adapt between [-1, 1] and [0, 1])
      if (axisLt < -0.2) {
        this.triggerCalibratedLtNegative[key] = true;
      }
      if (axisRt < -0.2) {
        this.triggerCalibratedRtNegative[key] = true;
      }

      const ltNorm = this.triggerCalibratedLtNegative[key]
        ? Math.max(0, (axisLt + 1) / 2)
        : Math.max(0, axisLt);

      const rtNorm = this.triggerCalibratedRtNegative[key]
        ? Math.max(0, (axisRt + 1) / 2)
        : Math.max(0, axisRt);

      // On Linux evdev/hid-microsoft, buttons 6/7 are Back/Start or LB/RB (not triggers).
      rawLt = ltNorm;
      rawRt = rtNorm;
    } else {
      const { sticks, triggers, cal } = this.updateCustomCalibration(key, srcAxes, rawAxes);
      rawLx = rawAxes[sticks[0]] ?? 0;
      rawLy = rawAxes[sticks[1]] ?? 0;
      rawRx = rawAxes[sticks[2]] ?? 0;
      rawRy = rawAxes[sticks[3]] ?? 0;

      const axisTrigger = (slot: number): number => {
        const idx = triggers[slot];
        if (idx === undefined) return 0;
        const v = rawAxes[idx] ?? 0;
        const st = cal.axes[idx];
        if (st && GamepadManager.isRestNegative(st, cal.allZeroInitial)) {
          return Math.max(0, (v + 1) / 2);
        }
        return Math.max(0, v);
      };
      const allowBtnTriggers = rawButtons.length >= 16;
      rawLt = Math.max(allowBtnTriggers ? (rawButtons[6]?.value ?? 0) : 0, axisTrigger(0));
      rawRt = Math.max(allowBtnTriggers ? (rawButtons[7]?.value ?? 0) : 0, axisTrigger(1));
    }

    // 3. APPLY RADIAL DEADZONES & PRECISION RESPONSE CURVES
    const leftStick = this.applyStickDeadzone(rawLx, rawLy, 0.12, 1.0);
    // Aiming stick uses 1.45 power curve for micro-adjustments + snappy turns
    const rightStick = this.applyStickDeadzone(rawRx, rawRy, 0.09, 1.45);

    const leftTrigger = Number.isFinite(rawLt) ? Math.max(0, Math.min(1, rawLt)) : 0;
    const rightTrigger = Number.isFinite(rawRt) ? Math.max(0, Math.min(1, rawRt)) : 0;

    // 4. BUTTONS MAPPING & DPAD HAT FALLBACK
    const btnPressed = (idx: number, threshold = 0.5): boolean => {
      const b = rawButtons[idx];
      return b ? b.pressed || b.value >= threshold : false;
    };

    const btnCount = rawButtons.length;
    const isStandard = layout === 'standard';
    const hasStandardDigitalLayout = isStandard || btnCount >= 16;

    // D-Pad from digital buttons (standard or >=16 button non-standard pads)
    let dpadUp = hasStandardDigitalLayout ? btnPressed(12) : false;
    let dpadDown = hasStandardDigitalLayout ? btnPressed(13) : false;
    let dpadLeft = hasStandardDigitalLayout ? btnPressed(14) : false;
    let dpadRight = hasStandardDigitalLayout ? btnPressed(15) : false;

    if (!isStandard) {
      // 2-axis hat (axes[6], axes[7])
      if (rawAxes.length >= 8) {
        const hatX = rawAxes[6];
        const hatY = rawAxes[7];
        if (hatX < -0.5) dpadLeft = true;
        if (hatX > 0.5) dpadRight = true;
        if (hatY < -0.5) dpadUp = true;
        if (hatY > 0.5) dpadDown = true;
      }

      // Single-axis POV hat (axes[9] in DirectInput/Firefox: [-1, 1] encodes
      // 8 directions clockwise from Up=-1.0; > 1.0 or < -1.1 or non-finite is centered)
      if (rawAxes.length >= 10) {
        const rawPov = srcAxes[9];
        if (typeof rawPov === 'number' && Number.isFinite(rawPov) && rawPov <= 1.0 && rawPov >= -1.1) {
          const clampedPov = Math.max(-1, Math.min(1, rawPov));
          const step = Math.round(((clampedPov + 1) / 2) * 7);
          if (step === 0 || step === 1 || step === 7) dpadUp = true;
          if (step === 1 || step === 2 || step === 3) dpadRight = true;
          if (step === 3 || step === 4 || step === 5) dpadDown = true;
          if (step === 5 || step === 6 || step === 7) dpadLeft = true;
        }
      }
    }

    let xBtn: boolean;
    let yBtn: boolean;
    let lbBtn: boolean;
    let rbBtn: boolean;
    let backBtn: boolean;
    let startBtn: boolean;
    let lsBtn: boolean;
    let rsBtn: boolean;
    let guideBtn: boolean;

    if (hasStandardDigitalLayout) {
      // W3C standard & >=16-button Firefox/WebKit non-standard pads:
      // 8=Back, 9=Start, 10=L3, 11=R3, 16=Guide
      xBtn = btnPressed(2);
      yBtn = btnPressed(3);
      lbBtn = btnPressed(4);
      rbBtn = btnPressed(5);
      backBtn = btnPressed(8);
      startBtn = btnPressed(9);
      lsBtn = btnPressed(10);
      rsBtn = btnPressed(11);
      guideBtn = btnPressed(16);
    } else if (btnCount >= 14) {
      // 15-button hid-microsoft: Back=10, Start=11, Guide=12, L3=13, R3=14.
      // Face/bumper indices can either have HID gaps (0=A, 1=B, 3=X, 4=Y, 6=LB, 7=RB)
      // or be sequential (0=A, 1=B, 2=X, 3=Y, 4=LB, 5=RB).
      if (btnPressed(2) || btnPressed(5)) {
        this.hid15Gapped[key] = false;
      } else if (btnPressed(6) || btnPressed(7)) {
        this.hid15Gapped[key] = true;
      }
      const gapped =
        this.hid15Gapped[key] ??
        (layout === 'linux-raw' && this.linuxRawOrder[key] === 'hid-microsoft');

      if (gapped) {
        xBtn = btnPressed(3);
        yBtn = btnPressed(4);
        lbBtn = btnPressed(6);
        rbBtn = btnPressed(7);
      } else {
        xBtn = btnPressed(2);
        yBtn = btnPressed(3);
        lbBtn = btnPressed(4);
        rbBtn = btnPressed(5);
      }
      backBtn = btnPressed(10);
      startBtn = btnPressed(11);
      guideBtn = btnPressed(12);
      lsBtn = btnPressed(13);
      rsBtn = btnPressed(14);
    } else {
      // 11-13 button Linux evdev:
      // 0=A, 1=B, 2=X, 3=Y, 4=LB, 5=RB, 6=Back, 7=Start, 8=Guide, 9=L3, 10=R3
      xBtn = btnPressed(2);
      yBtn = btnPressed(3);
      lbBtn = btnPressed(4);
      rbBtn = btnPressed(5);
      backBtn = btnPressed(6);
      startBtn = btnPressed(7);
      guideBtn = btnPressed(8);
      lsBtn = btnPressed(9);
      rsBtn = btnPressed(10);
    }

    const curButtons: ButtonStates = {
      a: btnPressed(0),
      b: btnPressed(1),
      x: xBtn,
      y: yBtn,
      lb: lbBtn,
      rb: rbBtn,
      lt: leftTrigger >= 0.22 || (hasStandardDigitalLayout && btnPressed(6, 0.22)),
      rt: rightTrigger >= 0.22 || (hasStandardDigitalLayout && btnPressed(7, 0.22)),
      back: backBtn,
      start: startBtn,
      ls: lsBtn,
      rs: rsBtn,
      dpadUp,
      dpadDown,
      dpadLeft,
      dpadRight,
      guide: guideBtn,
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
      index: padIdx,
      id: padId,
      name: GamepadManager.formatGamepadName(padId),
      layout,
      connected: true,
      timestamp: GamepadManager.finiteOr(pad.timestamp, 0),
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
    const sx = GamepadManager.finiteOr(rawX, 0);
    const sy = GamepadManager.finiteOr(rawY, 0);
    const magnitude = Math.hypot(sx, sy);
    if (!Number.isFinite(magnitude) || magnitude <= deadzone || magnitude === 0) {
      return {
        x: 0,
        y: 0,
        magnitude: 0,
        rawX: sx,
        rawY: sy,
      };
    }

    const normalizedMag = Math.max(0, Math.min(1.0, (magnitude - deadzone) / (1.0 - deadzone)));
    const curvedMag = curvePower === 1.0 ? normalizedMag : Math.pow(normalizedMag, curvePower);

    const nx = (sx / magnitude) * curvedMag;
    const ny = (sy / magnitude) * curvedMag;

    return {
      x: Number.isFinite(nx) ? nx : 0,
      y: Number.isFinite(ny) ? ny : 0,
      magnitude: Number.isFinite(curvedMag) ? curvedMag : 0,
      rawX: sx,
      rawY: sy,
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
    const safeDuration = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
    if (safeDuration <= 0) return false;

    const safeStrong = Number.isFinite(strongMagnitude)
      ? Math.max(0, Math.min(1, strongMagnitude))
      : 0;
    const safeWeak = Number.isFinite(weakMagnitude)
      ? Math.max(0, Math.min(1, weakMagnitude))
      : 0;

    const gamepads = GamepadManager.getValidGamepads();
    const pad = gamepads.find((p) => p.index === this.activeIndex);
    if (!pad) return false;

    const actuator = pad as unknown as {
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
      } | null;
      hapticActuators?: ArrayLike<{
        pulse?: (value: number, duration: number) => Promise<unknown>;
      }> | null;
    };

    if (typeof actuator.vibrationActuator?.playEffect === 'function') {
      try {
        const result = await actuator.vibrationActuator.playEffect('dual-rumble', {
          startDelay: 0,
          duration: safeDuration,
          weakMagnitude: safeWeak,
          strongMagnitude: safeStrong,
        });
        if (result !== 'unsupported' && result !== false) {
          return true;
        }
      } catch {
        // Fall through to hapticActuators if available
      }
    }

    const haptics = actuator.hapticActuators;
    if (haptics && typeof haptics.length === 'number' && haptics.length > 0) {
      const haptic = haptics[0];
      if (typeof haptic?.pulse === 'function') {
        try {
          const ok = await haptic.pulse(Math.max(safeWeak, safeStrong), safeDuration);
          if (ok !== false) {
            return true;
          }
        } catch {
          // Haptic not supported or permission denied
        }
      }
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
