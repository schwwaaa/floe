// Copy buttons for code blocks. Progressive enhancement: without JS the code
// is still selectable, and the buttons simply aren't added.
(function () {
  var live = document.createElement('div');
  live.className = 'sr-only';
  live.setAttribute('aria-live', 'polite');
  document.body.appendChild(live);
  document.querySelectorAll('.code').forEach(function (block) {
    var pre = block.querySelector('pre');
    if (!pre || !navigator.clipboard) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'copy';
    btn.textContent = 'Copy';
    var label = block.getAttribute('data-label') || 'code';
    btn.setAttribute('aria-label', 'Copy ' + label);
    btn.addEventListener('click', function () {
      var lines = pre.querySelectorAll('.ln');
      var text = lines.length ? Array.prototype.map.call(lines, function (l) { return l.textContent.replace(/^ $/, ''); }).join('\n') : pre.innerText.replace(/\n$/, '');
      navigator.clipboard.writeText(text).then(function () {
        btn.textContent = 'Copied';
        live.textContent = 'Copied ' + label + ' to the clipboard.';
        setTimeout(function () { btn.textContent = 'Copy'; }, 1600);
      });
    });
    block.appendChild(btn);
  });
})();
