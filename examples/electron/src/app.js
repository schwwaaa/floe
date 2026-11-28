// Tauri: window.__TAURI__.core.invoke. Electron: the same call, exposed by
// electron/preload.js. Nothing else in this file changed for Electron except
// the settings-file path in openGate().
const invoke = window.native.invoke;
// Licensing calls go to the package's window.polarLicense (added by the
// electron-polar-license-package npm package's own preload), which
// rejects with { kind, message }. errText() shows the message.
const license = window.polarLicense;
const errText = (e) => (e && e.message) || String(e);
const byId = (id) => document.getElementById(id);
let paused = false;
const DEFAULTS = {render_scale:1,retention:.992,diffusion:.12,erosion:.08,injection:1.2,advection:.75,swirl:1.1,simulation_speed:1,density:2.2,ray_steps:160,exposure:1.05,bloom:.48,fog:.055,threshold:.1,hue_shift:.4,camera_yaw:28,camera_pitch:12,camera_distance:3.25,camera_fov:52,auto_orbit:2,slice_depth:.5,slice_thickness:.04};
function status(message,error=false){byId("status").textContent=message;byId("status").classList.toggle("error",error);byId("error").textContent=error?message:"";}
async function call(command,args={}){try{const value=await invoke(command,args);status("Renderer connected");return value;}catch(error){status(String(error),true);throw error;}}
function formatControl(input){const value=Number(input.value);if(input.dataset.format==="percent")return `${Math.round(value*100)}%`;return value.toFixed(Number(input.dataset.decimals??2));}
function number(value,digits=1){return Number(value??0).toLocaleString(undefined,{maximumFractionDigits:digits});}
function updateInfo(info){const values={backend:info.backend,adapter:info.adapter,volumeResolution:`${info.volumeSize}³`,performance:`${number(info.fps,1)} FPS · ${number(info.frameTimeMs,2)} ms`,sceneName:info.sceneName,viewName:info.viewName,voxelCount:number(info.voxelCount,0),volumeMemory:`${number(info.volumeMemoryMegabytes,1)} MiB`,outputMemory:`${number(info.outputMemoryMegabytes,1)} MiB`,totalMemory:`${number(info.estimatedTotalMegabytes,1)} MiB`,dispatch:`${info.workgroupsPerAxis}³ workgroups`,voxelRate:`${number(info.voxelUpdatesPerSecond/1e9,2)} Gvox/s`,max3d:`${info.maxTextureDimension3d}³`,outputResolution:`${info.outputWidth} × ${info.outputHeight}`};for(const [id,value] of Object.entries(values)){const node=byId(id);if(node)node.textContent=value;}
 document.querySelectorAll('[data-volume-size]').forEach(b=>b.classList.toggle('active',Number(b.dataset.volumeSize)===Number(info.volumeSize)));document.querySelectorAll('[data-resolution]').forEach(b=>b.classList.toggle('active',b.dataset.resolution===info.resolutionPreset));document.querySelectorAll('[data-scene]').forEach(b=>b.classList.toggle('active',Number(b.dataset.scene)===Number(info.scene)));document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',Number(b.dataset.view)===Number(info.viewMode)));paused=Boolean(info.paused);byId('paused').textContent=paused?'Resume':'Pause';byId('paused').classList.toggle('active',paused);byId('burst').classList.toggle('active',Boolean(info.burstActive));if(info.lastError)status(info.lastError,true);}
async function poll(){try{updateInfo(await call('get_renderer_info'));}catch{}}
for(const input of document.querySelectorAll('[data-param]')){const output=input.nextElementSibling;output.value=formatControl(input);input.addEventListener('input',()=>{output.value=formatControl(input);call('set_param',{name:input.dataset.param,value:Number(input.value)});});}
document.querySelectorAll('[data-volume-size]').forEach(b=>b.addEventListener('click',()=>call('set_volume_size',{size:Number(b.dataset.volumeSize)})));
document.querySelectorAll('[data-resolution]').forEach(b=>b.addEventListener('click',()=>call('set_resolution_preset',{preset:b.dataset.resolution})));
document.querySelectorAll('[data-scene]').forEach(b=>b.addEventListener('click',()=>call('set_scene',{scene:Number(b.dataset.scene)})));
document.querySelectorAll('[data-view]').forEach(b=>b.addEventListener('click',()=>call('set_view_mode',{mode:Number(b.dataset.view)})));
byId('burst').addEventListener('click',()=>call('trigger_burst'));byId('paused').addEventListener('click',async()=>{paused=!paused;await call('set_paused',{paused});});byId('clearVolume').addEventListener('click',()=>call('clear_volume'));byId('fullscreen').addEventListener('click',()=>call('toggle_renderer_fullscreen'));
byId('resetParams').addEventListener('click',async()=>{await call('reset_params');for(const [id,value] of Object.entries(DEFAULTS)){const input=byId(id);input.value=value;input.nextElementSibling.value=formatControl(input);}paused=false;});

// ── License gate ─────────────────────────────────────────────────────────
// The renderer window only exists once Rust says the license is good, so
// the 750 ms poll loop must not start before that — it would just report
// "state not managed" errors.

let polling = null;
function startPolling() { if (polling) return; poll(); polling = setInterval(poll, 750); }

// The license calls: the package's window.polarLicense (they reject with
// { kind, message }). app_info is this app's own command (electron/main.js).
const L = {
  status: () => license.getStatus(),
  activate: (key) => license.activate(key),
  release: () => license.release(),
  /** The launch check's sentence, or null while it's still running. */
  checkResult: async () => { const c = await license.getLaunchCheck(); return c.state !== 'pending' ? c.message : null; },
  info: () => invoke('app_info'),
};
const CONFIG_MESSAGE = (s) => `This build has no Polar IDs for ${s.environment}. Fill in the ${s.environment.toUpperCase()} block in electron/license-config.js and restart.`;

function showLicense(s) {
  byId('licenseLabel').textContent = s.label ?? '—';
  byId('licenseKey').textContent = s.displayKey ?? '—';
  byId('licenseDate').textContent = s.activatedAt ? new Date(s.activatedAt).toLocaleString() : '—';
  byId('licenseEnv').textContent = s.environment;
  const kind = byId('licenseKind');
  kind.textContent = kindText(s);
  kind.className = s.kind ? `kind-${s.kind}` : '';
  byId('licenseExpires').textContent = expiresText(s);
}

// ── Paid or trial ────────────────────────────────────────────────────────
// The licensing code decides the kind from the key's Polar benefit (never
// from the key's text) and reports it as s.kind: "paid" or "trial". A trial
// also has s.expiresAt (Polar's date) and s.trialDaysLeft.

function fmtDay(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(d) ? iso : d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}
function daysText(n) {
  if (n == null) return '';
  if (n === 0) return 'ended (keeps working until you quit)';
  return n === 1 ? '1 day left' : `${n} days left`;
}
/** "Full license" · "Trial — 9 days left" · "—" */
function kindText(s) {
  if (s.kind === 'paid') return 'Full license';
  if (s.kind === 'trial') return `Trial${s.trialDaysLeft != null ? ` — ${daysText(s.trialDaysLeft)}` : ''}`;
  return '—';
}
/** "Never" for a full license, the end date for a trial. */
function expiresText(s) {
  if (!s.licensed) return '—';
  if (s.expiresAt) return fmtDay(s.expiresAt);
  return 'Never';
}

// ── "Activated" popup ────────────────────────────────────────────────────
// Shown once after a key is accepted (in the License required window or in
// the About window), saying whether it's a full license or a trial.

function showActivated(s) {
  const trial = s.kind === 'trial';
  byId('activatedEyebrow').textContent = trial ? 'Trial started' : 'Activated';
  byId('activatedTitle').textContent = trial
    ? (s.trialDaysLeft ? `Your ${s.trialDaysLeft}-day trial has started` : 'Your trial has started')
    : 'Thank you!';
  byId('activatedBody').textContent = trial
    ? `You can use the app until ${fmtDay(s.expiresAt)}. When the trial ends, it asks for a license key the next time it opens. Bought the full version? Enter its key in About & license any time.`
    : 'The app is activated on this computer with a full license. From now on it starts without needing the internet.';
  const kind = byId('activatedKind');
  kind.textContent = kindText(s);
  kind.className = s.kind ? `kind-${s.kind}` : '';
  byId('activatedEndsLabel').hidden = !trial;
  byId('activatedEnds').hidden = !trial;
  byId('activatedEnds').textContent = fmtDay(s.expiresAt);
  byId('activatedKey').textContent = s.displayKey ?? '—';
  byId('activatedComputer').textContent = s.label ?? '—';
  byId('activatedPopup').hidden = false;
  byId('activatedOk').focus();
}
byId('activatedOk').addEventListener('click', () => { byId('activatedPopup').hidden = true; });

// ── About window (app menu → About…, or the License card button) ────────

let lastCheck = 'Checking with Polar in the background…';

async function showAbout() {
  let s;
  try { s = await L.status(); } catch (error) { status(errText(error), true); return; }
  try {
    const info = await L.info();
    byId('aboutTitle').textContent = info.name;
    byId('aboutVersion').textContent = `Version ${info.version}`;
  } catch {}
  const st = byId('aboutStatus');
  st.textContent = s.licensed ? 'Activated' : s.trialEnded ? 'Trial ended' : s.deactivated ? 'Deactivated' : 'Not activated';
  st.classList.toggle('bad', !s.licensed);
  const kind = byId('aboutKind');
  kind.textContent = kindText(s);
  kind.className = s.kind ? `kind-${s.kind}` : '';
  byId('aboutExpires').textContent = expiresText(s);
  byId('aboutKey').textContent = s.displayKey ?? s.previousKey ?? '—';
  byId('aboutComputer').textContent = s.label ?? s.thisComputer ?? '—';
  byId('aboutActivated').textContent = s.activatedAt ? new Date(s.activatedAt).toLocaleString() : '—';
  byId('aboutServer').textContent = s.environment === 'sandbox' ? 'Polar sandbox (test)' : 'Polar';
  byId('aboutCheck').textContent = s.licensed ? lastCheck : '—';
  // On a trial: a field for the full license key.
  byId('aboutUpgrade').hidden = !(s.licensed && s.kind === 'trial');
  byId('aboutUpgradeKey').value = '';
  aboutMessage('');
  byId('aboutDialog').hidden = false;
  byId('aboutClose').focus();
}
// The native menu item calls this (Tauri: webview eval; Electron: executeJavaScript).
window.showAbout = showAbout;

function aboutMessage(text, kind = '') {
  const node = byId('aboutUpgradeMessage');
  node.textContent = text;
  node.className = `gate-message ${kind}`;
}
function closeAbout() { byId('aboutDialog').hidden = true; }
byId('openAbout').addEventListener('click', showAbout);
byId('aboutClose').addEventListener('click', closeAbout);
byId('aboutDialog').addEventListener('click', (event) => { if (event.target === byId('aboutDialog')) closeAbout(); });
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (!byId('activatedPopup').hidden) byId('activatedPopup').hidden = true;
  else if (!byId('aboutDialog').hidden) closeAbout();
});
byId('aboutUpgradeKey').addEventListener('input', () => aboutMessage(''));
byId('aboutUpgrade').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = byId('aboutUpgradeActivate');
  if (button.dataset.busy) return;
  button.dataset.busy = '1';
  button.textContent = 'Activating…';
  aboutMessage('Contacting Polar…', 'busy');
  try {
    const s = await L.activate(byId('aboutUpgradeKey').value);
    closeAbout();
    showLicense(s);
    showActivated(s);
  } catch (error) {
    aboutMessage(errText(error), 'error');
  } finally {
    delete button.dataset.busy;
    button.textContent = 'Activate full license';
  }
});

function gateMessage(text, kind = '') {
  const node = byId('gateMessage');
  node.textContent = text;
  node.className = `gate-message ${kind}`;
}

// The details block in the "License required" window.
function showGateDetails(s) {
  const ended = Boolean(s.trialEnded);
  const bad = ended || Boolean(s.deactivated);
  const st = byId('gateStatus');
  st.textContent = ended ? 'Trial ended' : s.deactivated ? 'Deactivated' : 'Not activated';
  st.classList.toggle('bad', bad);
  byId('gateComputer').textContent = s.thisComputer || '—';
  byId('gateKeyShown').textContent = s.previousKey ?? '—';
  byId('gateActivated').textContent = s.previousActivatedAt ? new Date(s.previousActivatedAt).toLocaleString() : '—';
  byId('gateServer').textContent = s.environment === 'sandbox' ? 'Polar sandbox (test)' : 'Polar';
  const check = byId('gateLastCheck');
  check.textContent = ended
    ? 'The trial period for this key is over. Paste your full license key below.'
    : s.deactivated
      ? 'Polar reported this license key as deactivated. Paste a new key below.'
      : 'Not activated on this computer yet.';
  check.classList.toggle('bad', bad);
  // An ended trial says so, instead of "License required".
  byId('gateEyebrow').textContent = ended ? 'Trial ended' : 'License required';
  byId('gateTitle').textContent = ended ? 'Your trial has ended' : 'Activate this machine';
  byId('gateBody').textContent = ended
    ? 'Thanks for trying the app. To keep using it, paste the license key from your purchase email.'
    : 'Paste the license key from your Polar receipt email. This is a one-time check — after it passes, the app starts with no internet needed.';
}

function openGate(s) {
  showGateDetails(s);
  byId('licenseGate').hidden = false;
  byId('gateEnv').textContent = s.environment === 'sandbox'
    ? 'Test build — talking to the Polar sandbox.'
    : '';
  if (!s.configured) {
    gateMessage(CONFIG_MESSAGE(s), 'error');
  }
  byId('gateKey').focus();
}

// The launch re-check runs in the background; just show its result on the
// License card (and in About) when it arrives. Nothing here blocks or locks.
function watchRecheck() {
  const node = byId('licenseCheck');
  node.textContent = lastCheck;
  let tries = 0;
  const timer = setInterval(async () => {
    tries += 1;
    let result = null;
    try { result = await L.checkResult(); } catch {}
    if (result) { lastCheck = result; node.textContent = result; clearInterval(timer); }
    else if (tries >= 20) { lastCheck = 'No answer from Polar yet. Nothing changed — the app keeps working.'; node.textContent = lastCheck; clearInterval(timer); }
  }, 1500);
}

async function bootLicense() {
  let s;
  try { s = await L.status(); }
  catch (error) { status(errText(error), true); return; }
  showLicense(s);
  if (s.licensed) { startPolling(); watchRecheck(); return; }
  status('Waiting for license');
  openGate(s);
}

byId('gateForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = byId('gateActivate');
  if (button.dataset.busy) return;
  button.dataset.busy = '1';
  button.textContent = 'Activating…';
  gateMessage('Contacting Polar…', 'busy');
  try {
    const s = await L.activate(byId('gateKey').value);
    showLicense(s);
    byId('licenseGate').hidden = true;
    startPolling();
    lastCheck = 'Activated with Polar.';
    byId('licenseCheck').textContent = lastCheck;
    showActivated(s);
  } catch (error) {
    gateMessage(errText(error), 'error');
  } finally {
    delete button.dataset.busy;
    button.textContent = 'Activate';
  }
});
byId('gateKey').addEventListener('input', () => gateMessage(''));
byId('gateQuit').addEventListener('click', () => invoke('quit_app'));

// Two clicks to release, so a stray click mid-show can't do it.
let releaseArmed = null;
byId('releaseLicense').addEventListener('click', async () => {
  const button = byId('releaseLicense');
  const msg = byId('releaseMessage');
  if (!releaseArmed) {
    button.textContent = 'Click again to release';
    button.classList.add('confirm');
    releaseArmed = setTimeout(() => { releaseArmed = null; button.textContent = 'Release this machine'; button.classList.remove('confirm'); }, 4000);
    return;
  }
  clearTimeout(releaseArmed); releaseArmed = null;
  button.textContent = 'Releasing…';
  try {
    await L.release();
    msg.textContent = 'Released. Quitting…';
    setTimeout(() => invoke('quit_app'), 1200);
  } catch (error) {
    msg.textContent = errText(error);
    button.textContent = 'Release this machine';
    button.classList.remove('confirm');
  }
});

bootLicense();
