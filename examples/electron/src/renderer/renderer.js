// The voxel feedback volume renderer — renderer.rs, ported to JavaScript.
//
// Same GPU work, same order, same numbers. Rust's wgpu and the browser's
// WebGPU are the same API (wgpu implements WebGPU), so the port is mostly
// renaming:
//
//   wgpu (Rust)                         WebGPU (JavaScript)
//   ───────────────────────────────────  ───────────────────────────────────
//   instance.request_adapter / device   navigator.gpu.requestAdapter / requestDevice
//   surface.configure(config)           canvas.getContext("webgpu").configure(...)
//   device.create_texture(&Descriptor)  device.createTexture({...})
//   #[repr(C)] struct Uniforms + bytemuck  one 144-byte ArrayBuffer (u32/f32 views)
//   queue.write_buffer                  device.queue.writeBuffer
//   the render thread loop + sleep(16ms) requestAnimationFrame (the display's refresh)
//   mpsc command channel                window.rendererHost.onCommand (from main.js)
//   Arc<RwLock<RendererInfo>>           window.rendererHost.info(...) every 500 ms
//
// The three .wgsl shaders are byte-for-byte the files the Rust app used.
// Licensing: this window is only ever created by electron/main.js, and only
// after the license check passed — the same gate as Tauri's start_renderer.

"use strict";

const VOLUME_FORMAT = "rgba16float";
const HDR_FORMAT = "rgba16float";
const WORKGROUP = 4;
const DEFAULT_VOLUME_SIZE = 128;
const DEG = Math.PI / 180;
const host = window.rendererHost; // from electron/renderer-preload.js

// ── Uniforms: the same 144-byte layout as the Rust #[repr(C)] struct ──────
//   8 × vec4<f32> (volume_time, behavior, motion, camera, render, look,
//   output, slice) then 1 × vec4<u32> (flags).
const U = { volume_time: 0, behavior: 4, motion: 8, camera: 12, render: 16, look: 20, output: 24, slice: 28 };
const FLAGS_OFFSET_U32 = 32;
const UNIFORM_BYTES = 144;

function defaultUniforms(w, h) {
  const f = new Float32Array(UNIFORM_BYTES / 4);
  const flags = new Uint32Array(f.buffer, FLAGS_OFFSET_U32 * 4, 4);
  f.set([DEFAULT_VOLUME_SIZE, 1.0, 0.0, 0.0], U.volume_time);
  f.set([0.992, 0.12, 0.08, 1.2], U.behavior);
  f.set([0.75, 1.1, 0.035, 0.0], U.motion);
  f.set([28 * DEG, 12 * DEG, 3.25, 52 * DEG], U.camera);
  f.set([2.2, 160.0, 1.05, 0.48], U.render);
  f.set([0.4, 0.0, 0.055, 0.10], U.look);
  f.set([w, h, w, h], U.output);
  f.set([0.5, 0.04, 0.0, 0.0], U.slice);
  flags.set([0, 0, 1, 0]);
  return { f, flags };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const SCENES = ["Memory cloud", "Eroding sculpture", "Voxel tunnel", "Cellular bloom"];
const VIEWS = ["Volume raymarch", "XY slice", "XZ slice", "Maximum intensity", "Threshold surface"];

class Renderer {
  static async create(canvas) {
    if (!navigator.gpu) throw new Error("WebGPU isn't available in this window.");
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("No WebGPU adapter: this computer's GPU or driver isn't supported.");
    // Like the Rust app: no extra features, default limits.
    const device = await adapter.requestDevice({ label: "junkpile voxel feedback device" });
    const shaders = await host.getShaders();
    return new Renderer(canvas, adapter, device, shaders);
  }

  constructor(canvas, adapter, device, shaders) {
    this.canvas = canvas;
    this.device = device;
    this.adapterInfo = adapter.info || {};
    this.maxTextureDimension3d = device.limits.maxTextureDimension3D;
    this.maxTextureDimension2d = device.limits.maxTextureDimension2D;
    this.context = canvas.getContext("webgpu");
    // Rust used the surface's default format: Bgra8Unorm on Metal, not sRGB.
    // present.wgsl applies gamma itself (pow 1/2.2), so a non-sRGB format is
    // right; this is the same format on a Mac.
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({ device, format: this.format, alphaMode: "opaque" });
    device.lost.then((info) => { this.lastError = `GPU device lost: ${info.message}`; this.running = false; });
    device.onuncapturederror = (e) => { this.lastError = e.error.message; };

    this.windowWidth = Math.max(1, canvas.width);
    this.windowHeight = Math.max(1, canvas.height);
    const u = defaultUniforms(this.windowWidth, this.windowHeight);
    this.uniforms = u.f; this.flags = u.flags;
    this.uniformBuffer = device.createBuffer({ label: "voxel feedback uniforms", size: UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    const ubo = (visibility) => ({ binding: 0, visibility, buffer: { type: "uniform" } });
    this.computeLayout = device.createBindGroupLayout({ label: "voxel compute layout", entries: [
      ubo(GPUShaderStage.COMPUTE),
      { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float", viewDimension: "3d" } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: "write-only", format: VOLUME_FORMAT, viewDimension: "3d" } },
    ] });
    this.renderLayout = device.createBindGroupLayout({ label: "voxel render layout", entries: [
      ubo(GPUShaderStage.FRAGMENT),
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float", viewDimension: "3d" } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
    ] });
    this.presentLayout = device.createBindGroupLayout({ label: "voxel present layout", entries: [
      ubo(GPUShaderStage.FRAGMENT),
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float", viewDimension: "2d" } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
    ] });
    this.sampler = device.createSampler({ label: "voxel linear sampler", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", addressModeW: "clamp-to-edge", magFilter: "linear", minFilter: "linear", mipmapFilter: "nearest" });

    const computeModule = device.createShaderModule({ label: "voxel feedback compute WGSL", code: shaders.volume });
    const renderModule = device.createShaderModule({ label: "voxel feedback render WGSL", code: shaders.render });
    const presentModule = device.createShaderModule({ label: "voxel feedback present WGSL", code: shaders.present });
    this.computePipeline = device.createComputePipeline({ label: "voxel evolution pipeline", layout: device.createPipelineLayout({ bindGroupLayouts: [this.computeLayout] }), compute: { module: computeModule, entryPoint: "evolve" } });
    const renderPipeline = (module, layout, entry, format, label) => device.createRenderPipeline({
      label, layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: "vs_main" },
      fragment: { module, entryPoint: entry, targets: [{ format }] }, // REPLACE blend = no blend
      primitive: { topology: "triangle-list" },
    });
    this.volumePipeline = renderPipeline(renderModule, this.renderLayout, "fs_volume", HDR_FORMAT, "voxel volume raymarch pipeline");
    this.presentPipeline = renderPipeline(presentModule, this.presentLayout, "fs_present", this.format, "voxel surface present pipeline");

    this.volumes = this.createVolumes(Math.min(DEFAULT_VOLUME_SIZE, this.maxTextureDimension3d));
    this.volumeIsA = true;
    this.target = this.createTarget(this.windowWidth, this.windowHeight);
    this.resolutionPreset = "window"; this.renderScale = 1.0; this.scene = 0; this.viewMode = 0;
    this.paused = false; this.minimized = false; this.simulationTime = 0; this.lastTick = performance.now();
    this.frameCount = 0; this.measuredFps = 0; this.measuredFrameTimeMs = 0; this.lastError = "";
    this.clearFrames = 2; this.burstFrames = 0; this.running = true;
  }

  // VolumeTextures::new — two 3D textures, ping-ponged by the compute pass.
  createVolumes(size) {
    const d = this.device;
    const make = (label) => d.createTexture({ label, size: [size, size, size], dimension: "3d", format: VOLUME_FORMAT, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING });
    if (this.volumes) { this.volumes.a.destroy(); this.volumes.b.destroy(); }
    const a = make("voxel volume A"), b = make("voxel volume B");
    const viewA = a.createView(), viewB = b.createView();
    const computeBg = (src, dst, label) => d.createBindGroup({ label, layout: this.computeLayout, entries: [
      { binding: 0, resource: { buffer: this.uniformBuffer } }, { binding: 1, resource: src }, { binding: 2, resource: dst }] });
    const renderBg = (view, label) => d.createBindGroup({ label, layout: this.renderLayout, entries: [
      { binding: 0, resource: { buffer: this.uniformBuffer } }, { binding: 1, resource: view }, { binding: 2, resource: this.sampler }] });
    return {
      a, b, size,
      computeAtoB: computeBg(viewA, viewB, "voxel A to B"), computeBtoA: computeBg(viewB, viewA, "voxel B to A"),
      renderA: renderBg(viewA, "render voxel A"), renderB: renderBg(viewB, "render voxel B"),
    };
  }

  // create_target — the HDR image the raymarch draws into.
  createTarget(width, height) {
    const w = Math.max(1, width), h = Math.max(1, height);
    if (this.target) this.target.texture.destroy();
    const texture = this.device.createTexture({ label: "voxel HDR output", size: [w, h], format: HDR_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const view = texture.createView();
    const sampleBind = this.device.createBindGroup({ label: "voxel output present bind", layout: this.presentLayout, entries: [
      { binding: 0, resource: { buffer: this.uniformBuffer } }, { binding: 1, resource: view }, { binding: 2, resource: this.sampler }] });
    return { texture, view, sampleBind, width: w, height: h };
  }

  info() {
    const s = this.volumes.size, voxels = s * s * s;
    const volumeMb = voxels * 8 * 2 / (1024 * 1024);
    const outputMb = this.target.width * this.target.height * 8 / (1024 * 1024);
    const f = this.uniforms, a = this.adapterInfo;
    return {
      backend: "WebGPU", adapter: [a.vendor, a.architecture, a.description].filter(Boolean).join(" · ") || "WebGPU adapter",
      deviceType: a.architecture || "", driver: a.description || "", surfaceFormat: this.format,
      windowWidth: this.windowWidth, windowHeight: this.windowHeight, outputWidth: this.target.width, outputHeight: this.target.height,
      resolutionPreset: this.resolutionPreset, renderScale: this.renderScale,
      volumeSize: s, voxelCount: voxels, volumeMemoryMegabytes: volumeMb, outputMemoryMegabytes: outputMb, estimatedTotalMegabytes: volumeMb + outputMb,
      workgroupsPerAxis: Math.ceil(s / WORKGROUP), scene: this.scene, sceneName: SCENES[this.scene] || SCENES[0], viewMode: this.viewMode, viewName: VIEWS[this.viewMode] || VIEWS[0],
      retention: f[U.behavior], diffusion: f[U.behavior + 1], erosion: f[U.behavior + 2], injection: f[U.behavior + 3],
      advection: f[U.motion], swirl: f[U.motion + 1], simulationSpeed: f[U.volume_time + 1],
      density: f[U.render], raySteps: f[U.render + 1], exposure: f[U.render + 2], bloom: f[U.render + 3],
      fog: f[U.look + 2], threshold: f[U.look + 3], hueShift: f[U.look],
      cameraYawDegrees: f[U.camera] / DEG, cameraPitchDegrees: f[U.camera + 1] / DEG, cameraDistance: f[U.camera + 2], cameraFovDegrees: f[U.camera + 3] / DEG,
      autoOrbitDegrees: f[U.motion + 2] / DEG, sliceDepth: f[U.slice], sliceThickness: f[U.slice + 1],
      paused: this.paused, burstActive: this.burstFrames > 0,
      maxTextureDimension3d: this.maxTextureDimension3d, maxTextureDimension2d: this.maxTextureDimension2d,
      fps: this.measuredFps, frameTimeMs: this.measuredFrameTimeMs, voxelUpdatesPerSecond: this.measuredFps * voxels,
      frameCount: this.frameCount, running: this.running, lastError: this.lastError,
    };
  }

  outputDims(preset, scale) {
    const sizes = { "1080p": [1920, 1080], "4k": [3840, 2160], "8k": [7680, 4320] };
    const [w, h] = sizes[preset] || [Math.max(1, this.windowWidth), Math.max(1, this.windowHeight)];
    const s = clamp(scale, 0.125, 1.0);
    return [Math.round(w * s), Math.round(h * s)];
  }

  rebuildTarget(preset, scale) {
    const [w, h] = this.outputDims(preset, scale);
    if (w > this.maxTextureDimension2d || h > this.maxTextureDimension2d) {
      this.lastError = `requested target ${w}x${h} exceeds max 2D texture dimension ${this.maxTextureDimension2d}`;
      return;
    }
    this.target = this.createTarget(w, h);
    this.resolutionPreset = preset;
    this.renderScale = clamp(scale, 0.125, 1.0);
  }

  rebuildVolume(size) {
    const s = Math.min(size, this.maxTextureDimension3d);
    this.volumes = this.createVolumes(s);
    this.volumeIsA = true; this.clearFrames = 2; this.uniforms[U.volume_time] = s;
  }

  render() {
    if (this.minimized) return;
    const now = performance.now();
    const dt = clamp((now - this.lastTick) / 1000, 1 / 500, 1 / 20);
    this.lastTick = now;
    const f = this.uniforms;
    if (!this.paused) this.simulationTime += dt * f[U.volume_time + 1];
    f.set([this.volumes.size, f[U.volume_time + 1], this.simulationTime, this.paused ? 0 : dt * f[U.volume_time + 1]], U.volume_time);
    f[U.motion + 3] = this.burstFrames > 0 ? 1 : 0;
    f.set([this.target.width, this.target.height, this.windowWidth, this.windowHeight], U.output);
    this.flags.set([this.scene, this.viewMode, this.clearFrames > 0 ? 1 : 0, this.paused ? 1 : 0]);
    this.device.queue.writeBuffer(this.uniformBuffer, 0, f.buffer);

    const encoder = this.device.createCommandEncoder({ label: "voxel feedback frame encoder" });
    if (!this.paused || this.clearFrames > 0) {
      const pass = encoder.beginComputePass({ label: "voxel evolution pass" });
      pass.setPipeline(this.computePipeline);
      pass.setBindGroup(0, this.volumeIsA ? this.volumes.computeAtoB : this.volumes.computeBtoA);
      const groups = Math.ceil(this.volumes.size / WORKGROUP);
      pass.dispatchWorkgroups(groups, groups, groups);
      pass.end();
      this.volumeIsA = !this.volumeIsA;
    }
    {
      const pass = encoder.beginRenderPass({ label: "voxel HDR raymarch pass", colorAttachments: [{ view: this.target.view, clearValue: [0, 0, 0, 1], loadOp: "clear", storeOp: "store" }] });
      pass.setPipeline(this.volumePipeline);
      pass.setBindGroup(0, this.volumeIsA ? this.volumes.renderA : this.volumes.renderB);
      pass.draw(3);
      pass.end();
    }
    {
      const pass = encoder.beginRenderPass({ label: "voxel surface presentation pass", colorAttachments: [{ view: this.context.getCurrentTexture().createView(), clearValue: [0, 0, 0, 1], loadOp: "clear", storeOp: "store" }] });
      pass.setPipeline(this.presentPipeline);
      pass.setBindGroup(0, this.target.sampleBind);
      pass.draw(3);
      pass.end();
    }
    this.device.queue.submit([encoder.finish()]);
    if (this.clearFrames > 0) this.clearFrames--;
    if (this.burstFrames > 0) this.burstFrames--;
  }

  apply(cmd) {
    switch (cmd.type) {
      case "Resize": this.resize(cmd.width, cmd.height); break;
      case "SetVolumeSize": this.rebuildVolume(cmd.size); break;
      case "SetResolutionPreset": this.rebuildTarget(cmd.preset, this.renderScale); break;
      case "SetScene": this.scene = Math.min(cmd.scene, 3); this.clearFrames = 1; break;
      case "SetViewMode": this.viewMode = Math.min(cmd.mode, 4); break;
      case "SetParam": this.setParam(cmd.name, cmd.value); break;
      case "SetPaused": this.paused = cmd.paused; this.lastTick = performance.now(); break;
      case "ClearVolume": this.clearFrames = 2; break;
      case "ResetParams": this.resetParams(); break;
      case "TriggerBurst": this.burstFrames = 30; break;
    }
  }

  setParam(name, value) {
    const f = this.uniforms;
    switch (name) {
      case "render_scale": this.rebuildTarget(this.resolutionPreset, value); break;
      case "retention": f[U.behavior] = clamp(value, 0.8, 1.0); break;
      case "diffusion": f[U.behavior + 1] = clamp(value, 0, 1); break;
      case "erosion": f[U.behavior + 2] = clamp(value, 0, 1); break;
      case "injection": f[U.behavior + 3] = clamp(value, 0, 4); break;
      case "advection": f[U.motion] = clamp(value, 0, 3); break;
      case "swirl": f[U.motion + 1] = clamp(value, 0, 4); break;
      case "simulation_speed": f[U.volume_time + 1] = clamp(value, 0, 4); break;
      case "density": f[U.render] = clamp(value, 0, 8); break;
      case "ray_steps": f[U.render + 1] = Math.round(clamp(value, 16, 512)); break;
      case "exposure": f[U.render + 2] = clamp(value, 0, 4); break;
      case "bloom": f[U.render + 3] = clamp(value, 0, 2); break;
      case "fog": f[U.look + 2] = clamp(value, 0, 0.5); break;
      case "threshold": f[U.look + 3] = clamp(value, 0, 2); break;
      case "hue_shift": f[U.look] = clamp(value, -2, 2); break;
      case "camera_yaw": f[U.camera] = value * DEG; break;
      case "camera_pitch": f[U.camera + 1] = clamp(value, -85, 85) * DEG; break;
      case "camera_distance": f[U.camera + 2] = clamp(value, 1.5, 10); break;
      case "camera_fov": f[U.camera + 3] = clamp(value, 20, 110) * DEG; break;
      case "auto_orbit": f[U.motion + 2] = clamp(value, -45, 45) * DEG; break;
      case "slice_depth": f[U.slice] = clamp(value, 0, 1); break;
      case "slice_thickness": f[U.slice + 1] = clamp(value, 0.002, 0.5); break;
    }
  }

  resetParams() {
    const size = this.volumes.size;
    const u = defaultUniforms(this.windowWidth, this.windowHeight);
    this.uniforms = u.f; this.flags = u.flags;
    this.uniforms[U.volume_time] = size;
    this.scene = 0; this.viewMode = 0; this.paused = false; this.simulationTime = 0; this.clearFrames = 2;
    this.rebuildTarget("window", 1.0);
  }

  resize(w, h) {
    this.windowWidth = w; this.windowHeight = h; this.minimized = w === 0 || h === 0;
    if (this.minimized) return;
    this.canvas.width = w; this.canvas.height = h; // the canvas is the surface
    if (this.resolutionPreset === "window") this.rebuildTarget("window", this.renderScale);
  }
}

// ── Start-up and the frame loop (Renderer::run) ─────────────────────────

(async () => {
  const canvas = document.getElementById("surface");
  // The canvas's pixel size = the window's physical pixels (Tauri's
  // inner_size()); CSS stretches it over the window.
  const physical = () => [Math.max(1, Math.round(innerWidth * devicePixelRatio)), Math.max(1, Math.round(innerHeight * devicePixelRatio))];
  [canvas.width, canvas.height] = physical();

  let r;
  try {
    r = await Renderer.create(canvas);
  } catch (e) {
    host.fatal(e.message || String(e));
    return;
  }

  const pending = [];
  host.onCommand((cmd) => pending.push(cmd));
  addEventListener("resize", () => { const [w, h] = physical(); pending.push({ type: "Resize", width: w, height: h }); });

  host.ready(r.info());
  let metricsStarted = performance.now(), metricsFrames = 0;
  // Back-pressure: at most 2 frames queued on the GPU. wgpu's Fifo present
  // mode did this for the Rust app (get_current_texture waited). Without it,
  // a GPU slower than the display (8K output, a 256³ volume) gets an ever
  // growing queue: rising latency and memory, and controls that lag.
  let inFlight = 0;
  const MAX_IN_FLIGHT = 2;
  const frame = () => {
    if (!r.running) { host.info({ ...r.info(), running: false }); return; }
    if (inFlight >= MAX_IN_FLIGHT) { requestAnimationFrame(frame); return; }
    const frameStarted = performance.now();
    while (pending.length) r.apply(pending.shift());
    try { r.render(); } catch (e) { r.lastError = e.message || String(e); }
    inFlight++;
    r.device.queue.onSubmittedWorkDone().then(() => { inFlight--; }, () => { inFlight--; });
    metricsFrames++; r.frameCount++;
    const elapsed = performance.now() - metricsStarted;
    if (elapsed >= 500) {
      r.measuredFps = metricsFrames / (elapsed / 1000);
      r.measuredFrameTimeMs = performance.now() - frameStarted;
      host.info(r.info());
      metricsFrames = 0; metricsStarted = performance.now();
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
})();
