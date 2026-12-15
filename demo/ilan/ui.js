const KEY_TO_DIR = {
  ArrowUp: 'up',
  KeyW: 'up',
  w: 'up',
  W: 'up',
  ArrowDown: 'down',
  KeyS: 'down',
  s: 'down',
  S: 'down',
  ArrowLeft: 'left',
  KeyA: 'left',
  a: 'left',
  A: 'left',
  ArrowRight: 'right',
  KeyD: 'right',
  d: 'right',
  D: 'right',
};

const STATUS_META = {
  ready: {
    hint: 'Başlamaq üçün ox düyməsi, WASD və ya sürüşdürün',
    showKeys: true,
    showSummary: false,
    showRestart: false,
  },
  paused: {
    title: 'Fasilə',
    hint: 'Davam etmək üçün Boşluq düyməsini basın',
    showKeys: false,
    showSummary: false,
    showRestart: false,
  },
  over: {
    title: 'Oyun bitdi',
    hint: 'Yenidən başlamaq üçün Enter və ya R basın',
    showKeys: false,
    showSummary: true,
    showRestart: true,
  },
  won: {
    title: 'Qalib gəldin',
    hint: 'Yenidən başlamaq üçün Enter və ya R basın',
    showKeys: false,
    showSummary: true,
    showRestart: true,
  },
};

function renderWordReveal(text) {
  const wrap = document.createElement('span');
  wrap.className = 'word-reveal';
  wrap.setAttribute('aria-label', text);
  [...text].forEach((ch, idx) => {
    const span = document.createElement('span');
    span.className = 'letter';
    span.style.setProperty('--i', String(idx));
    span.textContent = ch;
    wrap.appendChild(span);
  });
  return wrap;
}

function triggerClass(el, className, durationMs = 480) {
  if (!el) return;
  el.classList.remove(className);
  // Reflow ki animasiya təkrar başlasın.
  void el.offsetWidth;
  el.classList.add(className);
  window.setTimeout(() => {
    el.classList.remove(className);
  }, durationMs);
}

export function createUI({ onTurn, onPause, onRestart, reducedMotion = false } = {}) {
  const boardWrap = document.querySelector('.board-wrap');
  const scoreEl = document.getElementById('score');
  const bestEl = document.getElementById('best');
  const newBestBadgeEl = document.getElementById('new-best-badge');
  const pauseBtn = document.getElementById('pause-btn');
  const restartBtn = document.getElementById('restart-btn');
  const overlayEl = document.getElementById('overlay');
  const overlayTitleEl = document.getElementById('overlay-title');
  const overlayHintEl = document.getElementById('overlay-hint');
  const overlayKeysEl = document.getElementById('overlay-keys');
  const overlaySummaryEl = document.getElementById('overlay-summary');
  const summaryScoreEl = document.getElementById('summary-score');
  const summaryBestEl = document.getElementById('summary-best');
  const summaryLengthEl = document.getElementById('summary-length');
  const overlayActionEl = document.getElementById('overlay-action');
  const dpadButtons = document.querySelectorAll('[data-dir]');

  const dpadByDir = new Map();
  for (const btn of dpadButtons) {
    if (btn.dataset.dir) dpadByDir.set(btn.dataset.dir, btn);
  }

  let lastStatus = null;
  let lastScore = 0;
  let touchStart = null;

  function setDpadHighlight(dir, active) {
    const btn = dpadByDir.get(dir);
    if (!btn) return;
    btn.classList.toggle('is-active', active);
  }

  function clearDpadHighlights() {
    for (const btn of dpadButtons) {
      btn.classList.remove('is-active');
    }
  }

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const dir = KEY_TO_DIR[e.code] || KEY_TO_DIR[e.key];
    if (dir) {
      e.preventDefault();
      setDpadHighlight(dir, true);
      onTurn?.(dir);
      return;
    }

    if (e.code === 'Space' || e.key === ' ') {
      e.preventDefault();
      onPause?.();
      return;
    }

    if (e.code === 'Enter' || e.code === 'KeyR' || e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      onRestart?.();
    }
  });

  window.addEventListener('keyup', (e) => {
    const dir = KEY_TO_DIR[e.code] || KEY_TO_DIR[e.key];
    if (dir) setDpadHighlight(dir, false);
  });

  window.addEventListener('blur', clearDpadHighlights);

  pauseBtn?.addEventListener('click', () => onPause?.());
  restartBtn?.addEventListener('click', () => onRestart?.());
  overlayActionEl?.addEventListener('click', () => onRestart?.());

  for (const btn of dpadButtons) {
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const { dir } = btn.dataset;
      if (dir) onTurn?.(dir);
    });
  }

  boardWrap?.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      touchStart = { x: t.clientX, y: t.clientY };
    },
    { passive: true },
  );

  boardWrap?.addEventListener(
    'touchmove',
    (e) => {
      e.preventDefault();
      if (!touchStart || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - touchStart.x;
      const dy = t.clientY - touchStart.y;
      const threshold = 24;
      if (Math.hypot(dx, dy) < threshold) return;

      if (Math.abs(dx) > Math.abs(dy)) {
        onTurn?.(dx > 0 ? 'right' : 'left');
      } else {
        onTurn?.(dy > 0 ? 'down' : 'up');
      }
      touchStart = { x: t.clientX, y: t.clientY };
    },
    { passive: false },
  );

  boardWrap?.addEventListener('touchend', () => {
    touchStart = null;
  });

  boardWrap?.addEventListener('touchcancel', () => {
    touchStart = null;
  });

  function pulse(type) {
    if (reducedMotion) return;
    if (type === 'eat') {
      triggerClass(scoreEl, 'is-pop', 260);
    } else if (type === 'newBest') {
      triggerClass(bestEl, 'is-pop', 260);
    } else if (type === 'die') {
      triggerClass(boardWrap, 'is-die', 500);
    } else if (type === 'win') {
      triggerClass(boardWrap, 'is-win', 500);
    }
  }

  function update(state, { best = 0, isNewBest = false } = {}) {
    if (scoreEl) {
      scoreEl.textContent = String(state.score);
      if (state.score !== lastScore && state.score > 0) {
        pulse('eat');
      }
      lastScore = state.score;
    }

    if (bestEl) {
      bestEl.textContent = String(best);
    }

    if (newBestBadgeEl) {
      newBestBadgeEl.hidden = !isNewBest;
    }

    if (pauseBtn) {
      const isPaused = state.status === 'paused';
      pauseBtn.textContent = isPaused ? 'Davam' : 'Fasilə';
      pauseBtn.disabled = state.status !== 'playing' && state.status !== 'paused';
    }

    const meta = STATUS_META[state.status];
    if (!overlayEl) return;

    if (!meta) {
      overlayEl.classList.add('is-hidden');
      overlayEl.setAttribute('aria-hidden', 'true');
      lastStatus = state.status;
      return;
    }

    overlayEl.dataset.status = state.status;
    overlayEl.classList.remove('is-hidden');
    overlayEl.setAttribute('aria-hidden', 'false');

    if (overlayTitleEl && state.status !== lastStatus) {
      if (state.status === 'ready') {
        overlayTitleEl.replaceChildren(renderWordReveal('İlan'));
      } else {
        overlayTitleEl.textContent = meta.title;
      }
    }

    if (overlayHintEl) {
      overlayHintEl.textContent = meta.hint;
    }

    if (overlayKeysEl) {
      overlayKeysEl.hidden = !meta.showKeys;
    }

    if (overlaySummaryEl) {
      overlaySummaryEl.hidden = !meta.showSummary;
      if (meta.showSummary) {
        if (summaryScoreEl) summaryScoreEl.textContent = String(state.score);
        if (summaryBestEl) summaryBestEl.textContent = String(best);
        if (summaryLengthEl) summaryLengthEl.textContent = String(state.snake.length);
      }
    }

    if (overlayActionEl) {
      overlayActionEl.hidden = !meta.showRestart;
    }

    lastStatus = state.status;
  }

  return { update, pulse };
}
