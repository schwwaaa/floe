/*!
 * electron-polar-license-package — drop-in UI
 * (the tauri-plugin-polar-license UI, talking to window.polarLicense)
 *
 * Three components, no framework, no build step:
 *   • the activation GATE: a full-window overlay shown until the app is licensed
 *     (it says "Your trial has ended" when that's why it's showing)
 *   • the ACTIVATED popup: shown once after a key is accepted, saying whether
 *     it's a full license or a trial (and when the trial ends)
 *   • the license PANEL: license type (full / trial + days left), computer,
 *     key, last check, "Release this machine"; on a trial, a field to enter
 *     the full license key. Open it from your app's About menu item.
 *
 * Usage (classic script; works with a strict CSP). `window.polarLicense` is
 * provided by the preload that setupPolarLicense() registers:
 *
 *   <link rel="stylesheet" href="polar-license.css">
 *   <script src="polar-license.js"></script>
 *   <script>
 *     PolarLicenseUI.mount({
 *       appName: 'Voxel Feedback Volume',
 *       onLicensed: (status) => startApp(),        // after activation or at launch
 *       onReleased: () => quitApp(),               // after "Release this machine"
 *       appVersion: '1.2.0',                       // shown in the panel (optional)
 *       // confirmActivation: false,               // skip the "Activated" popup
 *       onQuit: () => polarLicense.quit(),         // gate's Quit button (optional)
 *     });
 *     document.querySelector('#gear').addEventListener('click', () => PolarLicenseUI.openPanel());
 *   </script>
 *
 * To use a different bridge, pass mount({ api }) with the same five
 * methods as window.polarLicense.
 *
 * Everything is built with textContent (never innerHTML), so no value from
 * Polar or the user can inject markup. Styling: see polar-license.css.
 */
(function (global) {
  'use strict';

  // Tauri invoke names → window.polarLicense methods.
  var CMD = {
    status: 'getStatus',
    activate: 'activate',
    release: 'release',
    launchCheck: 'getLaunchCheck',
  };

  var opts = null;
  var gateEl = null;
  var panelEl = null;
  var doneEl = null;
  var releaseTimer = null;

  // ── helpers ───────────────────────────────────────────────────────────
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function invoke(cmd, args) {
    return cmd === CMD.activate ? opts.api.activate(args.key) : opts.api[cmd]();
  }
  function errorText(e) {
    if (e && typeof e === 'object' && e.message) return e.message;
    return String(e);
  }
  function fmtDate(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    return isNaN(d) ? iso : d.toLocaleString();
  }
  function t(key, fallback) {
    return (opts.text && opts.text[key]) || fallback;
  }
  function fmtDay(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    return isNaN(d) ? iso : d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  }
  function daysText(n) {
    if (n == null) return '';
    if (n === 0) return 'ended (keeps working until you quit)';
    return n === 1 ? '1 day left' : n + ' days left';
  }
  // "Full license" · "Trial — 9 days left" · "—"
  function kindText(s) {
    if (s.kind === 'paid') return t('kindPaid', 'Full license');
    if (s.kind === 'trial') {
      var left = daysText(s.trialDaysLeft);
      return t('kindTrial', 'Trial') + (left ? ' — ' + left : '');
    }
    return '—';
  }
  function appLabel() { return opts.appName || 'the app'; }
  function confirmWanted() { return opts.confirmActivation !== false; }

  // ── gate ──────────────────────────────────────────────────────────────
  function buildGate(status) {
    var overlay = el('div', 'pl-overlay pl-gate');
    var dialog = el('div', 'pl-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'pl-gate-title');

    var ended = Boolean(status.trialEnded);
    dialog.appendChild(el('p', 'pl-eyebrow', ended ? t('trialEndedEyebrow', 'Trial ended') : t('gateEyebrow', 'License required')));
    var title = el('h2', 'pl-title', ended
      ? t('trialEndedTitle', 'Your trial has ended')
      : t('gateTitle', opts.appName ? 'Activate ' + opts.appName : 'Activate this computer'));
    title.id = 'pl-gate-title';
    dialog.appendChild(title);
    dialog.appendChild(el('p', 'pl-text', ended
      ? t('trialEndedBody', 'Thanks for trying ' + appLabel() + '. To keep using it, paste the license key from your purchase email.')
      : t('gateBody', 'Paste the license key from your purchase email. This is a one-time step on this computer; after that, the app starts without needing the internet.')));

    // The details block from the voxel app's License required window.
    var details = el('dl', 'pl-details');
    var bad = status.deactivated || ended;
    var st = detailRow(details, 'Status', ended ? 'Trial ended' : status.deactivated ? 'Deactivated' : 'Not activated');
    if (bad) st.className = 'pl-bad';
    detailRow(details, 'This computer', status.thisComputer || '—');
    detailRow(details, 'Key', status.previousKey || '—');
    detailRow(details, 'Activated', fmtDate(status.previousActivatedAt));
    detailRow(details, 'Server', status.environment === 'sandbox' ? 'Polar sandbox (test)' : 'Polar');
    var last = detailRow(details, 'Last check', ended
      ? 'The trial period for this key is over. Paste your full license key below.'
      : status.deactivated
        ? 'Polar reported this license key as deactivated. Paste a new key below.'
        : 'Not activated on this computer yet.');
    if (bad) last.className = 'pl-bad';
    dialog.appendChild(details);

    var form = el('form', 'pl-form');
    var input = el('input', 'pl-input');
    input.type = 'text';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = 'XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX';
    input.setAttribute('aria-label', 'License key');
    var message = el('p', 'pl-message');
    message.setAttribute('aria-live', 'polite');
    var row = el('div', 'pl-row');
    var activateBtn = el('button', 'pl-button pl-primary', t('activate', 'Activate'));
    activateBtn.type = 'submit';
    row.appendChild(activateBtn);
    if (opts.onBuy) {
      var buy = el('button', 'pl-button', t('buy', 'Get a key'));
      buy.type = 'button';
      buy.addEventListener('click', function () { opts.onBuy(); });
      row.appendChild(buy);
    }
    if (opts.onQuit) {
      var quit = el('button', 'pl-button', t('quit', 'Quit'));
      quit.type = 'button';
      quit.addEventListener('click', function () { opts.onQuit(); });
      row.appendChild(quit);
    }
    form.appendChild(input);
    form.appendChild(message);
    form.appendChild(row);
    dialog.appendChild(form);

    if (status.environment === 'sandbox') {
      dialog.appendChild(el('p', 'pl-note', 'Test build — using the Polar sandbox.'));
    }
    if (!status.configured) {
      message.className = 'pl-message pl-error';
      message.textContent = 'This build has no Polar IDs yet. Add them to setupPolarLicense() and restart.';
    }

    input.addEventListener('input', function () { message.textContent = ''; message.className = 'pl-message'; });
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (activateBtn.disabled) return;
      activateBtn.disabled = true;
      activateBtn.textContent = t('activating', 'Activating…');
      message.className = 'pl-message pl-busy';
      message.textContent = t('contacting', 'Contacting the license server…');
      invoke(CMD.activate, { key: input.value })
        .then(function (s) {
          closeGate();
          if (opts.onLicensed) opts.onLicensed(s);
          if (confirmWanted()) showActivated(s);
        })
        .catch(function (e) {
          message.className = 'pl-message pl-error';
          message.textContent = errorText(e);
        })
        .then(function () {
          activateBtn.disabled = false;
          activateBtn.textContent = t('activate', 'Activate');
        });
    });

    overlay.appendChild(dialog);
    setTimeout(function () { input.focus(); }, 0);
    return overlay;
  }

  function closeGate() {
    if (gateEl) { gateEl.remove(); gateEl = null; }
  }

  // ── activated popup ───────────────────────────────────────────────────
  function closeActivated() {
    if (doneEl) { doneEl.remove(); doneEl = null; }
    document.removeEventListener('keydown', onDoneKey);
  }
  function onDoneKey(ev) { if (ev.key === 'Escape' || ev.key === 'Enter') { ev.preventDefault(); closeActivated(); } }

  /** "Thank you! Activated with a full license" or "Your 14-day trial has
   *  started". Shown after a key is accepted; call it yourself with a status
   *  if you use your own gate. */
  function showActivated(s) {
    if (!opts) throw new Error('PolarLicenseUI.mount() must be called first');
    closeActivated();
    var trial = s.kind === 'trial';
    var overlay = el('div', 'pl-overlay pl-activated');
    var dialog = el('div', 'pl-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'pl-done-title');
    dialog.appendChild(el('p', 'pl-eyebrow', trial ? t('trialStartedEyebrow', 'Trial started') : t('activatedEyebrow', 'Activated')));
    var title = el('h2', 'pl-title', trial
      ? (s.trialDaysLeft ? 'Your ' + s.trialDaysLeft + '-day trial has started' : t('trialStartedTitle', 'Your trial has started'))
      : t('activatedTitle', 'Thank you!'));
    title.id = 'pl-done-title';
    dialog.appendChild(title);
    dialog.appendChild(el('p', 'pl-text', trial
      ? t('trialStartedBody', 'You can use ' + appLabel() + ' until ' + fmtDay(s.expiresAt) + '. When the trial ends, the app asks for a license key the next time it opens. Bought the full version? Enter its key in the License window any time.')
      : t('activatedBody', appLabel().charAt(0).toUpperCase() + appLabel().slice(1) + ' is activated on this computer with a full license. From now on it starts without needing the internet.')));
    var dl = el('dl', 'pl-details');
    var kindDd = row(dl, 'License', kindText(s));
    kindDd.className = trial ? 'pl-kind pl-kind-trial' : 'pl-kind pl-kind-paid';
    if (trial) row(dl, 'Trial ends', fmtDay(s.expiresAt));
    row(dl, 'Key', s.displayKey || '—');
    row(dl, 'This computer', s.label || '—');
    dialog.appendChild(dl);
    var actions = el('div', 'pl-row');
    var ok = el('button', 'pl-button pl-primary', t('continue', 'Continue'));
    ok.type = 'button';
    ok.addEventListener('click', closeActivated);
    actions.appendChild(ok);
    dialog.appendChild(actions);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    doneEl = overlay;
    document.addEventListener('keydown', onDoneKey);
    ok.focus();
  }

  // ── panel ─────────────────────────────────────────────────────────────
  // (buildGate has a local `row` variable, so the gate calls detailRow.)
  function detailRow(dl, label, value) { return row(dl, label, value); }
  function row(dl, label, value) {
    dl.appendChild(el('dt', null, label));
    var dd = el('dd', null, value);
    dl.appendChild(dd);
    return dd;
  }

  function closePanel() {
    if (releaseTimer) { clearTimeout(releaseTimer); releaseTimer = null; }
    if (panelEl) { panelEl.remove(); panelEl = null; }
    document.removeEventListener('keydown', onKey);
  }
  function onKey(ev) { if (ev.key === 'Escape') closePanel(); }

  function openPanel() {
    if (!opts) throw new Error('PolarLicenseUI.mount() must be called first');
    closePanel();
    Promise.all([invoke(CMD.status), invoke(CMD.launchCheck)]).then(function (res) {
      var s = res[0], check = res[1];
      var overlay = el('div', 'pl-overlay pl-panel');
      overlay.addEventListener('click', function (ev) { if (ev.target === overlay) closePanel(); });
      var dialog = el('div', 'pl-dialog');
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-labelledby', 'pl-panel-title');
      dialog.appendChild(el('p', 'pl-eyebrow', opts.appName || 'About'));
      var title = el('h2', 'pl-title', t('panelTitle', 'License'));
      title.id = 'pl-panel-title';
      dialog.appendChild(title);

      var dl = el('dl', 'pl-details');
      if (opts.appVersion) row(dl, 'Version', String(opts.appVersion));
      row(dl, 'Status', s.licensed ? 'Activated' : (s.trialEnded ? 'Trial ended' : 'Not activated'));
      if (s.licensed) {
        var kindDd = row(dl, 'License', kindText(s));
        kindDd.className = s.kind === 'trial' ? 'pl-kind pl-kind-trial' : 'pl-kind pl-kind-paid';
      }
      if (s.kind === 'trial') row(dl, 'Trial ends', fmtDay(s.expiresAt));
      row(dl, 'This computer', s.label || '—');
      row(dl, 'Key', s.displayKey || '—');
      row(dl, 'Activated', fmtDate(s.activatedAt));
      row(dl, 'Server', s.environment === 'sandbox' ? 'Polar sandbox (test)' : 'Polar');
      var checkDd = row(dl, 'Last check', check.message);
      checkDd.className = 'pl-check pl-check-' + check.state;
      dialog.appendChild(dl);

      // On a trial: enter the full license key here (upgrades in place).
      if (s.licensed && s.kind === 'trial') {
        var up = el('form', 'pl-form pl-upgrade');
        up.appendChild(el('p', 'pl-text', t('upgradeBody',
          'Bought the full version? Paste its license key here. It replaces the trial on this computer.')));
        var upInput = el('input', 'pl-input');
        upInput.type = 'text';
        upInput.autocomplete = 'off';
        upInput.spellcheck = false;
        upInput.placeholder = 'XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX';
        upInput.setAttribute('aria-label', 'Full license key');
        var upMsg = el('p', 'pl-message');
        upMsg.setAttribute('aria-live', 'polite');
        var upRow = el('div', 'pl-row');
        var upBtn = el('button', 'pl-button pl-primary', t('upgrade', 'Activate full license'));
        upBtn.type = 'submit';
        upRow.appendChild(upBtn);
        up.appendChild(upInput);
        up.appendChild(upMsg);
        up.appendChild(upRow);
        upInput.addEventListener('input', function () { upMsg.textContent = ''; upMsg.className = 'pl-message'; });
        up.addEventListener('submit', function (ev) {
          ev.preventDefault();
          if (upBtn.disabled) return;
          upBtn.disabled = true;
          upBtn.textContent = t('activating', 'Activating…');
          upMsg.className = 'pl-message pl-busy';
          upMsg.textContent = t('contacting', 'Contacting the license server…');
          invoke(CMD.activate, { key: upInput.value }).then(function (ns) {
            closePanel();
            if (opts.onUpgraded) opts.onUpgraded(ns);
            if (confirmWanted()) showActivated(ns);
          }).catch(function (e) {
            upMsg.className = 'pl-message pl-error';
            upMsg.textContent = errorText(e);
          }).then(function () {
            upBtn.disabled = false;
            upBtn.textContent = t('upgrade', 'Activate full license');
          });
        });
        dialog.appendChild(up);
      }

      var message = el('p', 'pl-message');
      message.setAttribute('aria-live', 'polite');
      var actions = el('div', 'pl-row');
      if (s.licensed) {
        var releaseBtn = el('button', 'pl-button pl-danger-outline', t('release', 'Release this machine'));
        releaseBtn.type = 'button';
        releaseBtn.addEventListener('click', function () {
          // Two clicks within 4 s, so a stray click mid-show can't release.
          if (!releaseTimer) {
            releaseBtn.textContent = t('releaseConfirm', 'Click again to release');
            releaseBtn.classList.add('pl-armed');
            releaseTimer = setTimeout(function () {
              releaseTimer = null;
              releaseBtn.textContent = t('release', 'Release this machine');
              releaseBtn.classList.remove('pl-armed');
            }, 4000);
            return;
          }
          clearTimeout(releaseTimer); releaseTimer = null;
          releaseBtn.disabled = true;
          releaseBtn.textContent = t('releasing', 'Releasing…');
          invoke(CMD.release).then(function () {
            message.className = 'pl-message pl-ok';
            message.textContent = t('released', 'Released. This key can now be activated on another computer.');
            if (opts.onReleased) setTimeout(opts.onReleased, 1200);
          }).catch(function (e) {
            message.className = 'pl-message pl-error';
            message.textContent = errorText(e);
            releaseBtn.disabled = false;
            releaseBtn.textContent = t('release', 'Release this machine');
            releaseBtn.classList.remove('pl-armed');
          });
        });
        actions.appendChild(releaseBtn);
      }
      var close = el('button', 'pl-button', t('close', 'Close'));
      close.type = 'button';
      close.addEventListener('click', closePanel);
      actions.appendChild(close);
      dialog.appendChild(message);
      dialog.appendChild(actions);
      if (s.licensed) {
        dialog.appendChild(el('p', 'pl-note', t('releaseHelp',
          'Releasing frees this computer\'s activation so the key can be used on another one. You\'ll need the key again to use the app here.')));
      }
      overlay.appendChild(dialog);
      document.body.appendChild(overlay);
      panelEl = overlay;
      document.addEventListener('keydown', onKey);
      close.focus();

      // Still checking? Update the row when the answer arrives.
      if (check.state === 'pending') {
        var tries = 0;
        var timer = setInterval(function () {
          if (!panelEl || ++tries > 30) return clearInterval(timer);
          invoke(CMD.launchCheck).then(function (c) {
            if (c.state === 'pending') return;
            clearInterval(timer);
            checkDd.textContent = c.message;
            checkDd.className = 'pl-check pl-check-' + c.state;
          });
        }, 1000);
      }
    });
  }

  // ── mount ─────────────────────────────────────────────────────────────
  function mount(options) {
    opts = Object.assign({}, options || {});
    if (!opts.api) {
      opts.api = global.polarLicense;
      if (!opts.api) throw new Error('PolarLicenseUI: window.polarLicense is missing. Call setupPolarLicense() in the main process before app.whenReady().');
    }
    return invoke(CMD.status).then(function (status) {
      if (status.licensed) {
        if (opts.onLicensed) opts.onLicensed(status);
      } else {
        closeGate();
        gateEl = buildGate(status);
        document.body.appendChild(gateEl);
      }
      return status;
    });
  }

  global.PolarLicenseUI = {
    mount: mount,
    openPanel: openPanel,
    closePanel: closePanel,
    showActivated: showActivated,
    closeActivated: closeActivated,
  };
})(typeof window !== 'undefined' ? window : this);
