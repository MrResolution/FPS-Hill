/**
 * PostFX.ts — final-frame pipeline and adaptive resolution.
 *
 *  HIGH   : world + viewmodel → 4x MSAA HDR target → bloom → colour grade → tone map
 *  MEDIUM : world + viewmodel → 4x MSAA HDR target → colour grade → tone map
 *  LOW    : direct render to the canvas (no post-processing)
 *
 * Bloom picks up the HDR sun disc, muzzle flashes, lanterns and emissive
 * lenses; the grade adds mild saturation, split toning and a vignette.
 *
 * ResolutionScaler lowers the render resolution when frames run long and
 * raises it again once there is headroom, so the frame rate stays smooth.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export type PostQuality = 'LOW' | 'MEDIUM' | 'HIGH';

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uSaturation: { value: 1.08 },
    uVignette: { value: 0.55 },
    uShadowTint: { value: new THREE.Vector3(0.975, 1.0, 1.035) },
    uHighlightTint: { value: new THREE.Vector3(1.035, 1.0, 0.955) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uSaturation;
    uniform float uVignette;
    uniform vec3 uShadowTint;
    uniform vec3 uHighlightTint;
    varying vec2 vUv;
    void main() {
      vec4 src = texture2D(tDiffuse, vUv);
      vec3 c = src.rgb; // linear HDR, before tone mapping
      // Guard: a single NaN/Inf pixel would be smeared over the whole frame by
      // the bloom blur (black screen). Replace them and cap extreme HDR values.
      if (any(isnan(c)) || any(isinf(c))) c = vec3(0.0);
      c = min(c, vec3(64.0));
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, uSaturation);
      // Split toning: slightly cool shadows, warm sunlit highlights
      c *= mix(uShadowTint, uHighlightTint, smoothstep(0.04, 0.9, l));
      // Soft optical vignette
      vec2 d = vUv - 0.5;
      c *= clamp(1.0 - dot(d, d) * uVignette, 0.0, 1.0);
      gl_FragColor = vec4(c, src.a);
    }
  `,
};

export class PostFX {
  private composer: EffectComposer | null = null;
  private worldPass: RenderPass | null = null;
  private viewmodelPass: RenderPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private quality: PostQuality = 'HIGH';
  private width = 1;
  private height = 1;
  private pixelRatio = 1;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
    private readonly viewmodelScene: THREE.Scene,
    private readonly viewmodelCamera: THREE.Camera,
    private readonly enabled: boolean // false on software GL: always render directly
  ) {}

  public configure(quality: PostQuality, width: number, height: number, pixelRatio: number): void {
    this.quality = quality;
    this.width = width;
    this.height = height;
    this.pixelRatio = pixelRatio;
    this.disposeComposer();
    if (!this.enabled || quality === 'LOW') return;

    const target = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(width * pixelRatio)),
      Math.max(1, Math.floor(height * pixelRatio)),
      { type: THREE.HalfFloatType, samples: 4 }
    );
    const composer = new EffectComposer(this.renderer, target);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(width, height);

    this.worldPass = new RenderPass(this.scene, this.camera);
    composer.addPass(this.worldPass);

    // First-person arms + rifle drawn over the world with a fresh depth buffer
    this.viewmodelPass = new RenderPass(this.viewmodelScene, this.viewmodelCamera);
    this.viewmodelPass.clear = false;
    this.viewmodelPass.clearDepth = true;
    composer.addPass(this.viewmodelPass);

    // Grade first: it also sanitises NaN/Inf pixels before the bloom blur.
    composer.addPass(new ShaderPass(GradeShader));

    if (quality === 'HIGH') {
      // Half-resolution internally; only HDR values above ~1.35 bloom (sun, flashes, lanterns)
      this.bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.22, 0.4, 1.35);
      composer.addPass(this.bloomPass);
    }

    composer.addPass(new OutputPass()); // tone mapping + sRGB
    this.composer = composer;
  }

  public setSize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.composer?.setSize(width, height);
  }

  public setPixelRatio(pixelRatio: number): void {
    this.pixelRatio = pixelRatio;
    if (this.composer) {
      this.composer.setPixelRatio(pixelRatio);
      this.composer.setSize(this.width, this.height);
    }
  }

  public get isActive(): boolean {
    return this.composer !== null;
  }

  public render(viewmodelVisible: boolean): void {
    if (this.composer && this.viewmodelPass) {
      this.viewmodelPass.enabled = viewmodelVisible;
      this.composer.render();
      return;
    }
    // Direct path (LOW / software GL)
    this.renderer.clear(true, true, true);
    this.renderer.render(this.scene, this.camera);
    if (viewmodelVisible) {
      this.renderer.clearDepth();
      this.renderer.render(this.viewmodelScene, this.viewmodelCamera);
    }
  }

  private disposeComposer(): void {
    if (!this.composer) return;
    this.bloomPass?.dispose();
    this.composer.renderTarget1.dispose();
    this.composer.renderTarget2.dispose();
    this.composer.dispose();
    this.composer = null;
    this.worldPass = null;
    this.viewmodelPass = null;
    this.bloomPass = null;
  }

  public dispose(): void {
    this.disposeComposer();
  }

  public get currentQuality(): PostQuality {
    return this.quality;
  }
}

/**
 * Keeps the frame rate smooth by scaling render resolution between 55% and 100%.
 * Steps down quickly when frames run long, steps back up slowly when there is
 * headroom, and waits after each change so it doesn't oscillate.
 */
export class ResolutionScaler {
  public scale = 1;
  private avgMs = 16.7;
  private cooldown = 2;
  private headroomTime = 0;
  private readonly min = 0.55;
  private readonly max = 1;

  /** @returns true when `scale` changed */
  public update(frameSeconds: number): boolean {
    // Ignore stalls from tab switches, loading hitches, GC pauses
    if (frameSeconds <= 0 || frameSeconds > 0.25) return false;
    const ms = frameSeconds * 1000;
    this.avgMs += (ms - this.avgMs) * 0.06;
    if (this.cooldown > 0) {
      this.cooldown -= frameSeconds;
      return false;
    }

    // Below ~52 fps on average: drop resolution
    if (this.avgMs > 19.2 && this.scale > this.min) {
      this.scale = Math.max(this.min, this.scale * 0.88);
      this.cooldown = 1.0;
      this.headroomTime = 0;
      return true;
    }

    // Sustained 58+ fps (or a high-refresh display with time to spare): try going back up
    if (this.avgMs < 17.4 && this.scale < this.max) {
      this.headroomTime += frameSeconds;
      if (this.headroomTime > 3) {
        this.scale = Math.min(this.max, this.scale * 1.06);
        this.cooldown = 2.5;
        this.headroomTime = 0;
        return true;
      }
    } else {
      this.headroomTime = 0;
    }
    return false;
  }

  /** Smoothed frame time in milliseconds. */
  public get averageMs(): number {
    return this.avgMs;
  }

  public reset(): void {
    this.scale = 1;
    this.avgMs = 16.7;
    this.cooldown = 2;
    this.headroomTime = 0;
  }
}
