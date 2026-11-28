PolarLicenseUI.mount({
  appName: "Test App",
  onReleased: () => polarLicense.quit(),
  onQuit: () => polarLicense.quit(),
});
document.getElementById("license").addEventListener("click", () => PolarLicenseUI.openPanel());
