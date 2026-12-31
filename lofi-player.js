// lofi.fm mini player, shared by every page that has the #lofiPlayer markup.
// To change the station, change STREAM_URL (same stream as lofi-pomodoro.html).
(function () {
  var STREAM_URL = 'https://streams.ilovemusic.de/iloveradio17.mp3';
  // Open/closed and playing last for one visit (sessionStorage), so every new
  // visit starts minimized and silent. Volume is remembered for good.
  var KEYS = { playing: 'lofi_playing', open: 'lofi_open', volume: 'lofi_volume' };

  var player = document.getElementById('lofiPlayer');
  var playBtn = document.getElementById('lofiPlay');
  var status = document.getElementById('lofiStatus');
  var volume = document.getElementById('lofiVol');
  var toggle = document.getElementById('lofiToggle');
  var audio = new Audio();
  var wanted = false; // the visitor wants music, even if it is still loading

  audio.preload = 'none';
  volume.value = localStorage.getItem(KEYS.volume) || '50';
  audio.volume = volume.value / 100;

  function show(text, playing) {
    playBtn.textContent = wanted ? '\u23F8' : '\u25B6';
    playBtn.setAttribute('aria-label', wanted ? 'Pause' : 'Play');
    status.textContent = text;
    player.classList.toggle('playing', !!playing);
  }

  function start() {
    wanted = true;
    show('connecting\u2026');
    audio.src = STREAM_URL;
    return audio.play();
  }

  function stop(text) {
    wanted = false;
    audio.pause();
    audio.removeAttribute('src'); // stop downloading; play rejoins the live stream
    audio.load();
    show(text || '\u2014 paused');
  }

  function failed(err) {
    // AbortError only means pause was pressed while the stream was loading
    if (wanted && err.name !== 'AbortError') stop('stream unavailable');
  }

  audio.addEventListener('playing', function () { show('\u266A now playing', true); });
  audio.addEventListener('waiting', function () { if (wanted) show('connecting\u2026'); });
  audio.addEventListener('error', function () { if (wanted) stop('stream unavailable'); });
  audio.addEventListener('ended', function () { if (wanted) stop('stream unavailable'); });
  audio.addEventListener('pause', function () {
    // Paused from outside the page, such as by headphones or media keys
    if (wanted && !audio.ended && !audio.error) stop();
  });

  playBtn.addEventListener('click', function () {
    sessionStorage.setItem(KEYS.playing, wanted ? 'false' : 'true');
    if (wanted) stop(); else start().catch(failed);
  });

  volume.addEventListener('input', function () {
    audio.volume = this.value / 100;
    localStorage.setItem(KEYS.volume, this.value);
  });

  function setOpen(open) {
    player.classList.toggle('minimized', !open);
    toggle.title = open ? 'Minimise' : 'Open player';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  setOpen(sessionStorage.getItem(KEYS.open) === 'true');

  // The whole title bar opens and closes the player, including the yellow dot
  player.querySelector('.lp-bar').addEventListener('click', function () {
    var open = player.classList.contains('minimized');
    setOpen(open);
    sessionStorage.setItem(KEYS.open, open ? 'true' : 'false');
  });

  // Carry on playing after moving to another page
  if (sessionStorage.getItem(KEYS.playing) === 'true') {
    start().catch(function (err) {
      if (err.name !== 'NotAllowedError') return failed(err);
      // The browser wants a click or key press on this page first
      stop();
      var EVENTS = ['click', 'keydown'];
      function resume(e) {
        EVENTS.forEach(function (ev) { document.removeEventListener(ev, resume, true); });
        if (playBtn.contains(e.target)) return; // the button does its own thing
        if (!wanted) start().catch(failed);
      }
      EVENTS.forEach(function (ev) { document.addEventListener(ev, resume, true); });
    });
  }
})();
