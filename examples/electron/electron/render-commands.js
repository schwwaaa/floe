// The renderer commands' validation — the #[tauri::command] functions in
// the Tauri app's main.rs, with the same rules and the same error text.
// No Electron in this file, so `npm test` can check it in plain Node.

"use strict";

const PARAMS = new Set([
  "render_scale", "retention", "diffusion", "erosion", "injection",
  "advection", "swirl", "simulation_speed", "density", "ray_steps",
  "exposure", "bloom", "fog", "threshold", "hue_shift",
  "camera_yaw", "camera_pitch", "camera_distance", "camera_fov",
  "auto_orbit", "slice_depth", "slice_thickness",
]);

/** The Tauri commands' validation. Returns the RenderCommand, or throws the
 *  same error string the Rust command returned. */
function toRenderCommand(cmd, a) {
  switch (cmd) {
    case "set_param": {
      const name = String(a.name);
      const value = Number(a.value);
      if (!PARAMS.has(name)) throw `unknown parameter: ${name}`;
      if (!Number.isFinite(value)) throw "parameter must be finite";
      return { type: "SetParam", name, value };
    }
    case "set_volume_size": {
      const size = Number(a.size);
      if (![64, 96, 128, 160, 192, 256].includes(size)) throw "volume size must be 64, 96, 128, 160, 192, or 256";
      return { type: "SetVolumeSize", size };
    }
    case "set_resolution_preset": {
      const preset = String(a.preset);
      if (!["window", "1080p", "4k", "8k"].includes(preset)) throw `unknown resolution preset: ${preset}`;
      return { type: "SetResolutionPreset", preset };
    }
    case "set_scene": {
      const scene = Number(a.scene);
      if (!Number.isInteger(scene) || scene < 0 || scene > 3) throw "scene must be between 0 and 3";
      return { type: "SetScene", scene };
    }
    case "set_view_mode": {
      const mode = Number(a.mode);
      if (!Number.isInteger(mode) || mode < 0 || mode > 4) throw "view mode must be between 0 and 4";
      return { type: "SetViewMode", mode };
    }
    case "set_paused": return { type: "SetPaused", paused: Boolean(a.paused) };
    case "clear_volume": return { type: "ClearVolume" };
    case "reset_params": return { type: "ResetParams" };
    case "trigger_burst": return { type: "TriggerBurst" };
    default: throw `command ${cmd} not found`;
  }
}

module.exports = { toRenderCommand };
