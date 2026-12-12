// The drop-in UI shows the "activate" window until the license is good and
// handles every message. You only say what happens around it.
const close = () => window.__TAURI__.window.getCurrentWindow().close();

PolarLicenseUI.mount({
  appName: 'Minimal',
  // Licensed at launch, or just activated (the Rust side already ran start_app).
  onLicensed: () => { document.getElementById('state').textContent = 'Licensed. The app is running.'; },
  // After "Release this machine": this computer no longer holds the license.
  onReleased: close,
  onQuit: close,
});

document.getElementById('license').addEventListener('click', () => PolarLicenseUI.openPanel());
