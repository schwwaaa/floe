PolarLicenseUI.mount({
  appName: "Minimal",
  onReleased: () => polarLicense.quit(),
  onQuit: () => polarLicense.quit(),
});
document.getElementById("license").addEventListener("click", () => PolarLicenseUI.openPanel());
