(function () {
  let USE_LOCAL_STORAGE = Boolean(window.__OFFLINE_MODE__) || window.location.protocol === 'file:';
  const OFFLINE_STORAGE_KEY = 'quiz_hyoki_offline_submissions_v1';
  const OFFLINE_QUIZ_OVERRIDE_KEY = 'quiz_hyoki_offline_quizzes_v1';

  let quizData = null;
  let state = {
    mode: 'practice', // 'practice' | 'exam'
    chapterScope: 'all', // 'all' or chapter.id
    shuffle: false,
    showFurigana: false,
    questions: [],
    currentIndex: 0,
    answers: {}, // qId -> { value, method, drawingDataUrl, selfVerified, checked, isCorrect }
    startTime: null,
    timerInterval: null,
    elapsedSeconds: 0,
    studentName: '',
    studentClass: ''
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  let ttsAudio = null;

  function playFallbackTts(text) {
    try {
      if (ttsAudio) {
        ttsAudio.pause();
      }
      const url = `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=tw-ob&tl=ja&q=${encodeURIComponent(text)}`;
      ttsAudio = new Audio(url);
      ttsAudio.play().catch(() => {});
    } catch {}
  }

  function speakJapanese(text) {
    if (!text) return;
    const spokenText = window.toTtsReading ? window.toTtsReading(text) : text;
    if (!('speechSynthesis' in window)) {
      playFallbackTts(spokenText);
      return;
    }
    const synth = window.speechSynthesis;
    if (synth.speaking || synth.pending) {
      synth.cancel();
    }
    const utter = new SpeechSynthesisUtterance(spokenText);
    utter.lang = 'ja-JP';
    utter.rate = 0.92;
    const voices = synth.getVoices ? synth.getVoices() : [];
    const jpVoice = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('ja'));
    if (jpVoice) utter.voice = jpVoice;

    let started = false;
    utter.onstart = () => { started = true; };
    utter.onerror = () => {
      if (!started) playFallbackTts(spokenText);
    };

    synth.resume();
    synth.speak(utter);

    setTimeout(() => {
      if (!started && !synth.speaking) {
        playFallbackTts(spokenText);
      }
    }, 450);
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if ($('runnerView').classList.contains('hidden')) return;
    const q = state.questions[state.currentIndex];
    if (!q) return;
    const rec = getAnswerRecord(q.id);
    if (rec.checked && state.currentIndex < state.questions.length - 1) {
      e.preventDefault();
      $('nextQBtn').click();
    }
  });

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tts]');
    if (btn) {
      speakJapanese(btn.dataset.tts);
    }
  });

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatDuration(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function shuffleArray(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  // Load quiz data
  async function loadQuizzes() {
    if (USE_LOCAL_STORAGE && window.__EMBEDDED_QUIZZES__) {
      const override = localStorage.getItem(OFFLINE_QUIZ_OVERRIDE_KEY);
      quizData = override ? JSON.parse(override) : JSON.parse(JSON.stringify(window.__EMBEDDED_QUIZZES__));
    } else {
      try {
        const res = await fetch('/api/quizzes');
        if (!res.ok) throw new Error('API unavailable');
        quizData = await res.json();
      } catch {
        // Static hosting fallback (e.g. GitHub Pages)
        USE_LOCAL_STORAGE = true;
        const override = localStorage.getItem(OFFLINE_QUIZ_OVERRIDE_KEY);
        if (override) {
          quizData = JSON.parse(override);
        } else {
          const res = await fetch('quizzes.json');
          quizData = await res.json();
        }
      }
    }
    renderChapterGrid();
    updateReviewBookCount();
  }

  // Brand Home button with confirmation warning
  $('brandHomeBtn').addEventListener('click', () => {
    const inQuiz = !$('runnerView').classList.contains('hidden') || !$('reviewBookView').classList.contains('hidden');
    const msg = inQuiz
      ? 'Apakah Anda yakin ingin kembali ke Home? Progres kuis saat ini akan dibatalkan.'
      : 'Apakah Anda ingin kembali ke halaman utama (Home)?';
    if (!confirm(msg)) return;

    clearInterval(state.timerInterval);
    $('runnerView').classList.add('hidden');
    $('resultView').classList.add('hidden');
    $('reviewBookView').classList.add('hidden');
    $('setupView').classList.remove('hidden');
  });

  if (!USE_LOCAL_STORAGE && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  // Render chapters
  function renderChapterGrid() {
    const grid = $('chapterGrid');
    const totalCount = quizData.chapters.reduce((sum, ch) => sum + ch.questions.length, 0);

    let html = `
      <button class="chapter-btn ${state.chapterScope === 'all' ? 'selected' : ''}" data-scope="all">
        <div class="ch-title">Semua Bab (13–24)</div>
        <div class="ch-sub">${totalCount} soal gabungan</div>
      </button>
    `;

    for (const ch of quizData.chapters) {
      html += `
        <button class="chapter-btn ${state.chapterScope === ch.id ? 'selected' : ''}" data-scope="${escapeHtml(ch.id)}">
          <div class="ch-title">${escapeHtml(ch.label)}</div>
          <div class="ch-sub">${escapeHtml(ch.jpTitle)} · ${ch.questions.length} soal</div>
        </button>
      `;
    }

    grid.innerHTML = html;
    grid.querySelectorAll('.chapter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.chapterScope = btn.dataset.scope;
        grid.querySelectorAll('.chapter-btn').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
      });
    });
  }

  // Start Quiz
  $('startQuizBtn').addEventListener('click', () => {
    state.shuffle = $('shuffleToggle').checked;
    let pool = [];
    for (const ch of quizData.chapters) {
      if (state.chapterScope === 'all' || state.chapterScope === ch.id) {
        const normalQs = [];
        const wbQs = [];
        for (const q of ch.questions) {
          if (q.type === 'word_bank') {
            wbQs.push({ ...q, chapterId: ch.id, chapterLabel: ch.label });
          } else {
            normalQs.push({ ...q, chapterId: ch.id, chapterLabel: ch.label });
          }
        }
        const orderedNormal = state.shuffle ? shuffleArray(normalQs) : normalQs;
        pool.push(...orderedNormal);
        if (wbQs.length > 0) {
          const orderedWb = state.shuffle ? shuffleArray(wbQs) : wbQs;
          pool.push({
            id: `${ch.id}-wb-group`,
            chapterId: ch.id,
            chapterLabel: ch.label,
            section: wbQs[0].section,
            type: 'word_bank_group',
            wordBank: wbQs[0].wordBank || [],
            items: orderedWb
          });
        }
      }
    }

    if (state.shuffle) {
      pool = shuffleArray(pool);
    }

    state.questions = pool;
    state.currentIndex = 0;
    state.answers = {};
    state.elapsedSeconds = 0;
    state.startTime = Date.now();

    clearInterval(state.timerInterval);
    if (state.mode === 'exam') {
      $('qTimerBadge').classList.remove('hidden');
      state.timerInterval = setInterval(() => {
        state.elapsedSeconds = Math.floor((Date.now() - state.startTime) / 1000);
        $('qTimerBadge').textContent = formatDuration(state.elapsedSeconds);
      }, 500);
    } else {
      $('qTimerBadge').classList.add('hidden');
    }

    $('setupView').classList.add('hidden');
    $('resultView').classList.add('hidden');
    $('reviewBookView').classList.add('hidden');
    $('runnerView').classList.remove('hidden');
    updateReviewBookCount();
    renderCurrentQuestion();
  });

  $('quitQuizBtn').addEventListener('click', () => {
    clearInterval(state.timerInterval);
    $('runnerView').classList.add('hidden');
    $('setupView').classList.remove('hidden');
  });

  $('furiganaToggleBtn').addEventListener('click', () => {
    state.showFurigana = !state.showFurigana;
    $('furiganaToggleBtn').textContent = state.showFurigana ? 'あ Furigana: ON' : 'あ Furigana: OFF';
    $('furiganaToggleBtn').classList.toggle('btn-furigana-on', state.showFurigana);
    if (!$('runnerView').classList.contains('hidden')) {
      renderCurrentQuestion();
    }
    if (!$('reviewBookView').classList.contains('hidden')) {
      renderReviewBook();
    }
  });

  function getAnswerRecord(qId) {
    if (!state.answers[qId]) {
      state.answers[qId] = {
        value: '',
        method: 'canvas', // for hiragana_to_kanji: 'canvas' | 'tile'
        drawingDataUrl: '',
        selfVerified: null,
        checked: false,
        isCorrect: false
      };
    }
    return state.answers[qId];
  }

  // Automatic handwriting similarity grader (normalized 48x48 dilated pixel F1)
  function extractNormalizedGrid(sourceCanvas, size = 48) {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    const ctx = sourceCanvas.getContext('2d');
    const img = ctx.getImageData(0, 0, w, h).data;

    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const lum = (img[idx] + img[idx + 1] + img[idx + 2]) / 3;
        if (img[idx + 3] > 30 && lum < 200) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;

    const norm = document.createElement('canvas');
    norm.width = size;
    norm.height = size;
    const nctx = norm.getContext('2d');
    nctx.fillStyle = '#ffffff';
    nctx.fillRect(0, 0, size, size);

    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const pad = 4;
    const avail = size - pad * 2;
    const scale = Math.min(avail / bw, avail / bh);
    const dw = bw * scale;
    const dh = bh * scale;
    const dx = (size - dw) / 2;
    const dy = (size - dh) / 2;
    nctx.drawImage(sourceCanvas, minX, minY, bw, bh, dx, dy, dw, dh);

    const ndata = nctx.getImageData(0, 0, size, size).data;
    const grid = new Uint8Array(size * size);
    for (let i = 0; i < size * size; i++) {
      const lum = (ndata[i * 4] + ndata[i * 4 + 1] + ndata[i * 4 + 2]) / 3;
      grid[i] = lum < 210 ? 1 : 0;
    }
    return grid;
  }

  function dilateGrid(grid, size = 48, radius = 2) {
    const out = new Uint8Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!grid[y * size + x]) continue;
        for (let dy = -radius; dy <= radius; dy++) {
          for (let dx = -radius; dx <= radius; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= 0 && nx < size && ny >= 0 && ny < size) {
              out[ny * size + nx] = 1;
            }
          }
        }
      }
    }
    return out;
  }

  function gradeHandwritingCanvas(userCanvas, expectedText) {
    const size = 64;
    const userGrid = extractNormalizedGrid(userCanvas, size);
    if (!userGrid) return 0;

    const refCanvas = document.createElement('canvas');
    refCanvas.width = 480;
    refCanvas.height = 160;
    const rctx = refCanvas.getContext('2d');
    rctx.fillStyle = '#ffffff';
    rctx.fillRect(0, 0, refCanvas.width, refCanvas.height);
    rctx.fillStyle = '#000000';
    rctx.font = 'bold 96px "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", "Noto Sans JP", sans-serif';
    rctx.textBaseline = 'middle';
    rctx.textAlign = 'center';
    rctx.fillText(expectedText, refCanvas.width / 2, refCanvas.height / 2);

    const refGrid = extractNormalizedGrid(refCanvas, size);
    if (!refGrid) return 0;

    let intersection = 0, union = 0, userCount = 0, refCount = 0;
    for (let i = 0; i < size * size; i++) {
      const u = userGrid[i] === 1;
      const r = refGrid[i] === 1;
      if (u) userCount++;
      if (r) refCount++;
      if (u && r) intersection++;
      if (u || r) union++;
    }
    if (userCount < 30 || refCount === 0 || union === 0) return 0;

    // Strict IoU (Intersection over Union) without dilation
    const iou = intersection / union;
    return Math.round(iou * 100);
  }

  function evaluateAnswer(q, rec) {
    if (q.type === 'kanji_to_hiragana') {
      const val = window.romajiToHiragana(String(rec.value || '').trim(), true).replace(/\s+/g, '');
      const valid = (q.acceptAnswers || [q.answer]).map((a) => a.trim());
      return valid.includes(val);
    }
    if (q.type === 'word_bank') {
      return String(rec.value || '').trim() === String(q.answer || '').trim();
    }
    if (q.type === 'hiragana_to_kanji') {
      return rec.completed === true;
    }
    return false;
  }

  function renderCurrentQuestion() {
    const q = state.questions[state.currentIndex];
    const rec = getAnswerRecord(q.id);
    const total = state.questions.length;

    $('qChapterBadge').textContent = q.chapterLabel;
    $('qSectionBadge').textContent = q.section;

    const typeLabels = {
      kanji_to_hiragana: 'Kanji → Hiragana (Ketik)',
      hiragana_to_kanji: 'Hiragana → Kanji (Tulis)',
      word_bank_group: 'Isi Rumpang (1 Halaman per Bab)'
    };
    $('qTypeBadge').textContent = typeLabels[q.type] || q.type;
    $('qProgressText').textContent = `${state.currentIndex + 1} / ${total}`;
    $('qProgressFill').style.width = `${((state.currentIndex + 1) / total) * 100}%`;

    // Instruction & Sentence (Furigana only on surrounding context, never on target/blank)
    if (q.type === 'word_bank_group') {
      $('qInstruction').textContent = 'Klik atau seret (drag-and-drop) kata dari bank kata ke kotak kosong pada setiap kalimat:';
      $('qSentence').classList.add('hidden');
    } else {
      $('qSentence').classList.remove('hidden');
      const beforeHtml = window.renderWithFurigana(q.promptBefore, state.showFurigana);
      const afterHtml = window.renderWithFurigana(q.promptAfter, state.showFurigana);

      if (q.type === 'kanji_to_hiragana') {
        $('qInstruction').textContent = 'Tuliskan cara baca (hiragana) dari kata yang bergaris bawah:';
        $('qSentence').innerHTML = `${beforeHtml}<span class="target-underline">${escapeHtml(q.target)}</span>${afterHtml}`;
      } else {
        $('qInstruction').textContent = 'Tuliskan Kanji yang tepat untuk kata hiragana yang bergaris bawah:';
        $('qSentence').innerHTML = `${beforeHtml}<span class="target-underline">${escapeHtml(q.target)}</span>${afterHtml}`;
      }
    }

    renderAnswerArea(q, rec);
    renderFeedback(q, rec);
    renderNavButtons();
    renderDots();
  }

  function renderAnswerArea(q, rec) {
    const area = $('qAnswerArea');

    if (q.type === 'kanji_to_hiragana') {
      const locked = Boolean(rec.checked);
      area.innerHTML = `
        <div class="field" style="max-width:440px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
            <label for="hiraganaInput" style="margin:0;">Jawaban Hiragana ${locked ? '<span style="color:var(--muted);">(Terkunci)</span>' : ''}</label>
            <label style="font-size:12px; color:var(--muted); display:flex; align-items:center; gap:5px; cursor:pointer;">
              <input type="checkbox" id="autoRomajiCheck" checked ${locked ? 'disabled' : ''} />
              Auto Romaji → Hiragana
            </label>
          </div>
          <input id="hiraganaInput" class="input jp" type="text" autocomplete="off"
            placeholder="Ketik romaji (mis. nihon) atau hiragana..."
            value="${escapeHtml(rec.value)}" style="font-size:18px;" ${locked ? 'disabled' : ''} />
        </div>
      `;
      const input = $('hiraganaInput');
      const autoCheck = $('autoRomajiCheck');
      if (!locked) {
        input.addEventListener('input', () => {
          if (autoCheck.checked) {
            const converted = window.romajiToHiragana(input.value, false);
            if (converted !== input.value) {
              input.value = converted;
            }
          }
          rec.value = input.value;
          renderDots();
        });
        input.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          e.stopPropagation();
          if (!rec.checked) {
            $('checkPracticeBtn').click();
          } else if (state.currentIndex < state.questions.length - 1) {
            $('nextQBtn').click();
          }
        });
        if (window.innerWidth > 768 && !('ontouchstart' in window)) {
          setTimeout(() => input.focus(), 30);
        }
      }
      return;
    }

    if (q.type === 'word_bank_group') {
      const locked = Boolean(rec.checked);
      const usedWords = new Set(
        q.items.map((item) => getAnswerRecord(item.id).value).filter(Boolean)
      );
      if (!rec.activeItemId || !q.items.some((x) => x.id === rec.activeItemId)) {
        const firstEmpty = q.items.find((item) => !getAnswerRecord(item.id).value);
        rec.activeItemId = firstEmpty ? firstEmpty.id : q.items[0].id;
      }

      const bankHtml = (q.wordBank || []).map((word) => {
        const usedCls = usedWords.has(word) ? 'used' : '';
        const wordHtml = window.renderFullFurigana(word, state.showFurigana);
        return `<button type="button" class="word-chip jp ${usedCls}" ${locked ? 'disabled' : 'draggable="true"'} data-word="${escapeHtml(word)}">${wordHtml}</button>`;
      }).join('');

      const rowsHtml = q.items.map((item, idx) => {
        const itemRec = getAnswerRecord(item.id);
        const bHtml = window.renderWithFurigana(item.promptBefore, state.showFurigana);
        const aHtml = window.renderWithFurigana(item.promptAfter, state.showFurigana);
        const filled = itemRec.value ? window.renderFullFurigana(itemRec.value, state.showFurigana) : '　　　';
        const activeSlotCls = !locked && rec.activeItemId === item.id ? 'active-slot' : '';
        let fbHtml = '';
        if (locked) {
          const ok = evaluateAnswer(item, itemRec);
          itemRec.isCorrect = ok;
          const ansHtml = window.renderFullFurigana(item.answer, state.showFurigana);
          fbHtml = `<div class="feedback ${ok ? 'correct' : 'wrong'}" style="margin-top:8px; padding:8px 12px;">
            ${ok
              ? `<strong>✓ Benar!</strong> <span class="jp">${ansHtml}</span>`
              : `<strong>✗ Belum tepat.</strong> Kunci: <strong class="jp">${ansHtml}</strong>`}
            <div style="font-size:13px; margin-top:4px;">
              <strong>Arti Jawaban:</strong> ${escapeHtml(item.meaning)}<br />
              ${item.sentenceMeaning ? `<strong>Arti Kalimat:</strong> <em>${escapeHtml(item.sentenceMeaning)}</em>` : ''}
            </div>
            <div style="margin-top:6px;">
              <button type="button" class="btn btn-sm" data-tts="${escapeHtml(item.promptBefore + item.answer + item.promptAfter)}">🔊 Dengarkan Kalimat</button>
            </div>
          </div>`;
        }
        return `
          <div class="wb-row">
            <div class="wb-row-sentence jp">
              <strong style="font-size:14px; color:var(--muted); margin-right:6px;">${idx + 1}.</strong>
              ${bHtml}<span class="blank-slot ${itemRec.value ? 'filled' : ''} ${activeSlotCls}" data-item-id="${escapeHtml(item.id)}" title="${locked ? 'Terkunci' : 'Klik untuk pilih atau kosongkan'}">${filled}</span>${aHtml}
            </div>
            ${fbHtml}
          </div>
        `;
      }).join('');

      area.innerHTML = `
        <div style="font-size:12.5px; color:var(--muted); margin-bottom:6px;">Bank Kata (${locked ? 'Terkunci — sudah diperiksa' : 'Klik atau Drag ke kotak kosong'}):</div>
        <div class="word-bank">${bankHtml}</div>
        <div class="wb-group-list">${rowsHtml}</div>
      `;

      if (!locked) {
        area.querySelectorAll('.blank-slot').forEach((slot) => {
          const itemId = slot.dataset.itemId;
          const itemRec = getAnswerRecord(itemId);

          slot.addEventListener('click', () => {
            if (itemRec.value) {
              itemRec.value = '';
            }
            rec.activeItemId = itemId;
            renderCurrentQuestion();
          });
          slot.addEventListener('dragover', (e) => {
            e.preventDefault();
            slot.classList.add('drag-over');
          });
          slot.addEventListener('dragleave', () => {
            slot.classList.remove('drag-over');
          });
          slot.addEventListener('drop', (e) => {
            e.preventDefault();
            slot.classList.remove('drag-over');
            const word = e.dataTransfer.getData('text/plain');
            if (word) {
              itemRec.value = word;
              const nextEmpty = q.items.find((it) => !getAnswerRecord(it.id).value);
              if (nextEmpty) rec.activeItemId = nextEmpty.id;
              renderCurrentQuestion();
            }
          });
        });

        area.querySelectorAll('.word-chip').forEach((chip) => {
          chip.addEventListener('click', () => {
            const targetId = rec.activeItemId || q.items[0].id;
            const itemRec = getAnswerRecord(targetId);
            itemRec.value = chip.dataset.word;
            const nextEmpty = q.items.find((it) => !getAnswerRecord(it.id).value);
            if (nextEmpty) rec.activeItemId = nextEmpty.id;
            renderCurrentQuestion();
          });
          chip.addEventListener('dragstart', (e) => {
            e.dataTransfer.setData('text/plain', chip.dataset.word);
          });
        });
      }
      return;
    }

    if (q.type === 'hiragana_to_kanji') {
      rec.method = 'canvas';
      area.innerHTML = `<div id="kanjiMethodPane"></div>`;
      renderKanjiCanvas(q, rec);
    }
  }

  const kanjivgCache = {};

  async function fetchKanjiVGStrokes(char) {
    if (kanjivgCache[char]) return kanjivgCache[char];
    const hex = char.codePointAt(0).toString(16).padStart(5, '0');
    const url = `https://cdn.jsdelivr.net/gh/KanjiVG/kanjivg@master/kanji/${hex}.svg`;
    const res = await fetch(url);
    if (!res.ok) throw new Error('KanjiVG not found');
    const svgText = await res.text();
    const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const paths = Array.from(doc.querySelectorAll('path[d]')).map((p) => p.getAttribute('d'));
    kanjivgCache[char] = paths;
    return paths;
  }

  function sampleSvgPath(d, numSamples = 24) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
    const len = path.getTotalLength();
    const pts = [];
    for (let i = 0; i <= numSamples; i++) {
      const pt = path.getPointAtLength((i / numSamples) * len);
      pts.push({ x: pt.x, y: pt.y });
    }
    return pts;
  }

  function polylineLength(pts) {
    let len = 0;
    for (let i = 1; i < pts.length; i++) {
      len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    return len;
  }

  function resamplePolyline(pts, n = 24) {
    if (pts.length === 0) return [];
    if (pts.length === 1) return Array.from({ length: n + 1 }, () => ({ ...pts[0] }));
    const total = polylineLength(pts);
    if (total < 1) return Array.from({ length: n + 1 }, () => ({ ...pts[0] }));

    const out = [{ ...pts[0] }];
    const step = total / n;
    let accum = 0;
    let i = 1;
    let prev = { ...pts[0] };

    while (i < pts.length) {
      const curr = pts[i];
      const seg = Math.hypot(curr.x - prev.x, curr.y - prev.y);
      if (accum + seg >= step) {
        const t = (step - accum) / seg;
        const nx = prev.x + t * (curr.x - prev.x);
        const ny = prev.y + t * (curr.y - prev.y);
        const np = { x: nx, y: ny };
        out.push(np);
        prev = np;
        accum = 0;
      } else {
        accum += seg;
        prev = curr;
        i++;
      }
    }
    while (out.length <= n) {
      out.push({ ...pts[pts.length - 1] });
    }
    return out.slice(0, n + 1);
  }

  function vecCosine(a1, a2, b1, b2) {
    const ux = a2.x - a1.x;
    const uy = a2.y - a1.y;
    const rx = b2.x - b1.x;
    const ry = b2.y - b1.y;
    const uLen = Math.hypot(ux, uy);
    const rLen = Math.hypot(rx, ry);
    if (rLen < 4) return 1;
    if (uLen < 2) return -1;
    return (ux * rx + uy * ry) / (uLen * rLen);
  }

  function matchStrokeToPath(userPts, pathD, boxSize) {
    if (userPts.length < 2) return { ok: false };
    const N = 24;
    const scale = boxSize / 109;
    const refPts = sampleSvgPath(pathD, N).map((p) => ({ x: p.x * scale, y: p.y * scale }));
    const uPts = resamplePolyline(userPts, N);

    const uStart = uPts[0];
    const uEnd = uPts[N];
    const rStart = refPts[0];
    const rEnd = refPts[N];

    // 1. Multi-segment direction check (arah harus benar, tidak boleh terbalik)
    const mid = Math.floor(N / 2);
    const overallCos = vecCosine(uStart, uEnd, rStart, rEnd);
    const firstHalfCos = vecCosine(uStart, uPts[mid], rStart, refPts[mid]);
    const secondHalfCos = vecCosine(uPts[mid], uEnd, refPts[mid], rEnd);

    const uLen = polylineLength(userPts);
    const rLen = polylineLength(refPts);
    const rNet = Math.hypot(rEnd.x - rStart.x, rEnd.y - rStart.y);
    const isCurved = rLen > rNet * 1.35;

    if (rNet > boxSize * 0.08 && overallCos < (isCurved ? 0.15 : 0.35)) {
      return { ok: false };
    }
    if (!isCurved && (firstHalfCos < 0.20 || secondHalfCos < 0.20)) {
      return { ok: false };
    }

    // 2. Stroke length ratio check
    const maxLenMult = rLen < boxSize * 0.22 ? 3.5 : 2.3;
    if (uLen < rLen * 0.30 || uLen > rLen * maxLenMult) {
      return { ok: false };
    }

    // 3. Position-independent shape check (translate user stroke to align with ref start)
    const dx = rStart.x - uStart.x;
    const dy = rStart.y - uStart.y;
    let sumOrdered = 0;
    for (let i = 0; i <= N; i++) {
      sumOrdered += Math.hypot((uPts[i].x + dx) - refPts[i].x, (uPts[i].y + dy) - refPts[i].y);
    }
    const avgOrdered = sumOrdered / (N + 1);
    return { ok: avgOrdered <= boxSize * 0.30 };
  }

  async function renderKanjiCanvas(q, rec) {
    const pane = $('kanjiMethodPane');
    const chars = Array.from(q.answer);
    if (!rec.charProgress) {
      rec.charProgress = chars.map(() => 0);
      rec.activeCharIdx = 0;
    }

    const S = 320;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const scale = S / 109;

    const locked = Boolean(rec.checked);
    pane.innerHTML = `
      <div class="kanji-written-bar jp" id="kanjiWrittenBar"></div>
      <div class="canvas-wrap">
        <canvas id="kanjiCanvas" class="draw-canvas" width="${S * dpr}" height="${S * dpr}" style="width:${S}px; height:${S}px;"></canvas>
        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
          <button type="button" class="btn btn-sm" id="canvasHintBtn" ${locked ? 'disabled' : ''}>? Petunjuk Goresan</button>
          <button type="button" class="btn btn-sm" id="canvasUndoCharBtn" ${locked ? 'disabled' : ''}>⌫ Hapus 1 Huruf</button>
          <button type="button" class="btn btn-sm" id="canvasClearBtn" ${locked ? 'disabled' : ''}>↺ Ulangi</button>
          <span id="kanjiStrokeStatus" style="font-size:12.5px; color:var(--muted);">${locked ? 'Jawaban terkunci' : 'Memuat data goresan...'}</span>
        </div>
      </div>
    `;

    const canvas = $('kanjiCanvas');
    const ctx = canvas.getContext('2d');

    let allStrokePaths = [];
    let currentStroke = null;
    let drawing = false;
    let flashRedPts = null;
    let hintTimer = null;
    let showHint = false;
    let wrongStreak = 0;

    function renderWrittenBar() {
      const doneChars = chars.filter((_, idx) => rec.charIdxDone && rec.charIdxDone[idx]);
      const bar = $('kanjiWrittenBar');
      if (doneChars.length === 0) {
        bar.innerHTML = '<span style="font-size:14px; font-weight:400; color:var(--muted); letter-spacing:0;">Huruf yang sudah benar akan muncul di sini...</span>';
      } else {
        bar.textContent = doneChars.join('');
      }
    }

    function drawAll() {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, S, S);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, S, S);

      // 3x3 dashed grid
      ctx.save();
      ctx.strokeStyle = '#d1d5db';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 5]);
      for (const f of [1 / 3, 2 / 3]) {
        ctx.beginPath();
        ctx.moveTo(S * f, 0);
        ctx.lineTo(S * f, S);
        ctx.moveTo(0, S * f);
        ctx.lineTo(S, S * f);
        ctx.stroke();
      }
      ctx.restore();

      const cIdx = rec.activeCharIdx;
      const paths = allStrokePaths[cIdx] || [];
      const doneCount = rec.charProgress[cIdx] || 0;

      // Hint stroke (Kakijun style: highlight path + yellow start dot)
      if (showHint && !rec.completed && paths[doneCount]) {
        ctx.save();
        ctx.scale(scale, scale);
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)';
        ctx.lineWidth = 6.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke(new Path2D(paths[doneCount]));
        const hPts = sampleSvgPath(paths[doneCount], 8);
        if (hPts.length > 0) {
          ctx.fillStyle = '#eab308';
          ctx.beginPath();
          ctx.arc(hPts[0].x, hPts[0].y, 4.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Snapped completed strokes of current character
      if (!rec.completed) {
        ctx.save();
        ctx.scale(scale, scale);
        ctx.strokeStyle = '#111827';
        ctx.lineWidth = 4.2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let i = 0; i < doneCount; i++) {
          ctx.stroke(new Path2D(paths[i]));
        }
        ctx.restore();
      }

      // Current live stroke
      if (currentStroke && currentStroke.length > 1) {
        ctx.save();
        ctx.strokeStyle = '#3b5bfd';
        ctx.lineWidth = 10;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(currentStroke[0].x, currentStroke[0].y);
        for (let i = 1; i < currentStroke.length; i++) {
          ctx.lineTo(currentStroke[i].x, currentStroke[i].y);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Wrong stroke flash red
      if (flashRedPts && flashRedPts.length > 1) {
        ctx.save();
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 10;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(flashRedPts[0].x, flashRedPts[0].y);
        for (let i = 1; i < flashRedPts.length; i++) {
          ctx.lineTo(flashRedPts[i].x, flashRedPts[i].y);
        }
        ctx.stroke();
        ctx.restore();
      }
    }

    function updateStatus() {
      if (rec.completed) {
        $('kanjiStrokeStatus').textContent = 'Selesai! Semua huruf benar ✓';
        return;
      }
      $('kanjiStrokeStatus').textContent = 'Tulis huruf di kotak 3×3';
    }

    async function loadAllChars() {
      renderWrittenBar();
      try {
        allStrokePaths = await Promise.all(chars.map((ch) => fetchKanjiVGStrokes(ch)));
        updateStatus();
      } catch {
        allStrokePaths = chars.map(() => []);
        $('kanjiStrokeStatus').textContent = 'Gagal memuat data goresan (cek koneksi internet).';
      }
      drawAll();
    }

    function getPos(e) {
      const rect = canvas.getBoundingClientRect();
      return {
        x: ((e.clientX - rect.left) * S) / rect.width,
        y: ((e.clientY - rect.top) * S) / rect.height
      };
    }

    canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (rec.completed || rec.checked) return;
      const paths = allStrokePaths[rec.activeCharIdx] || [];
      if (!paths.length) return;
      canvas.setPointerCapture(e.pointerId);
      drawing = true;
      currentStroke = [getPos(e)];
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!drawing || !currentStroke) return;
      currentStroke.push(getPos(e));
      drawAll();
    });

    function finishStroke() {
      if (!drawing) return;
      drawing = false;
      const pts = currentStroke;
      currentStroke = null;

      const cIdx = rec.activeCharIdx;
      const paths = allStrokePaths[cIdx] || [];
      const doneCount = rec.charProgress[cIdx] || 0;
      const expectedPath = paths[doneCount];

      if (expectedPath && matchStrokeToPath(pts, expectedPath, S).ok) {
        rec.charProgress[cIdx] = doneCount + 1;
        wrongStreak = 0;
        showHint = false;
        drawAll();

        if (rec.charProgress[cIdx] >= paths.length) {
          rec.charIdxDone = rec.charIdxDone || [];
          rec.charIdxDone[cIdx] = true;
          renderWrittenBar();

          if (cIdx < chars.length - 1) {
            setTimeout(() => {
              rec.activeCharIdx += 1;
              updateStatus();
              drawAll();
            }, 260);
          } else {
            rec.completed = true;
            rec.value = q.answer;
            rec.drawingDataUrl = canvas.toDataURL('image/png');
            updateStatus();
            drawAll();
          }
        }
        renderDots();
      } else {
        wrongStreak += 1;
        flashRedPts = pts;
        if (wrongStreak > 3) {
          showHint = true;
          clearTimeout(hintTimer);
          hintTimer = setTimeout(() => {
            showHint = false;
            drawAll();
          }, 1800);
          $('kanjiStrokeStatus').textContent = '💡 Salah > 3× — petunjuk goresan ditampilkan!';
        }
        drawAll();
        setTimeout(() => {
          flashRedPts = null;
          drawAll();
        }, 320);
      }
    }

    canvas.addEventListener('pointerup', finishStroke);
    canvas.addEventListener('pointercancel', finishStroke);

    $('canvasHintBtn').addEventListener('click', () => {
      showHint = true;
      drawAll();
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => {
        showHint = false;
        drawAll();
      }, 1200);
    });

    $('canvasUndoCharBtn').addEventListener('click', () => {
      if (rec.completed) {
        rec.completed = false;
        rec.value = '';
      } else if ((rec.charProgress[rec.activeCharIdx] || 0) > 0) {
        rec.charProgress[rec.activeCharIdx] = 0;
        updateStatus();
        drawAll();
        renderDots();
        return;
      } else if (rec.activeCharIdx > 0) {
        rec.activeCharIdx -= 1;
      }
      rec.charProgress[rec.activeCharIdx] = 0;
      if (rec.charIdxDone) rec.charIdxDone[rec.activeCharIdx] = false;
      renderWrittenBar();
      updateStatus();
      drawAll();
      renderDots();
    });

    $('canvasClearBtn').addEventListener('click', () => {
      rec.charProgress = chars.map(() => 0);
      rec.charIdxDone = chars.map(() => false);
      rec.activeCharIdx = 0;
      rec.completed = false;
      rec.value = '';
      renderWrittenBar();
      updateStatus();
      drawAll();
      renderDots();
    });

    await loadAllChars();
  }

  function buildTilePool(q) {
    // Include characters of answer + distractors from same chapter
    const answerChars = Array.from(q.answer);
    const chapter = quizData.chapters.find((c) => c.id === q.chapterId) || quizData.chapters[0];
    const distractorChars = [];
    for (const item of chapter.questions) {
      if (item.id !== q.id && item.type === 'hiragana_to_kanji') {
        for (const ch of Array.from(item.answer)) {
          if (!answerChars.includes(ch) && !distractorChars.includes(ch)) {
            distractorChars.push(ch);
          }
        }
      }
    }
    const extraPool = ['漢', '字', '思', '見', '行', '心', '手', '日', '本', '力', '学', '生'];
    for (const ch of extraPool) {
      if (distractorChars.length >= 6) break;
      if (!answerChars.includes(ch) && !distractorChars.includes(ch)) {
        distractorChars.push(ch);
      }
    }
    const combined = [...answerChars, ...distractorChars.slice(0, Math.max(4, 8 - answerChars.length))];
    // Deterministic shuffle per question id so it doesn't jump on re-render
    return combined
      .map((ch, idx) => ({ ch, idx, sort: ((ch.charCodeAt(0) * 31 + idx * 17 + q.id.length * 7) % 97) }))
      .sort((a, b) => a.sort - b.sort)
      .map((x) => x.ch);
  }

  function renderKanjiTileBuilder(q, rec) {
    const pane = $('kanjiMethodPane');
    const pool = buildTilePool(q);
    const selectedIndices = Array.isArray(rec.tileIndices) ? rec.tileIndices : [];

    pane.innerHTML = `
      <div class="tile-answer-box jp" id="tileAnswerBox">
        ${selectedIndices.length ? selectedIndices.map((idx) => escapeHtml(pool[idx])).join('') : '<span style="font-size:14px; color:var(--muted); font-weight:400;">Klik karakter di bawah untuk menyusun kanji...</span>'}
      </div>
      <div style="display:flex; gap:8px; margin-bottom:10px;">
        <button type="button" class="btn btn-sm" id="tileBackspaceBtn">⌫ Hapus 1</button>
        <button type="button" class="btn btn-sm" id="tileResetBtn">Reset</button>
      </div>
      <div class="tile-pool">
        ${pool.map((ch, idx) => `
          <button type="button" class="char-tile jp ${selectedIndices.includes(idx) ? 'used' : ''}" data-idx="${idx}">${escapeHtml(ch)}</button>
        `).join('')}
      </div>
    `;

    pane.querySelectorAll('.char-tile').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.idx);
        if (!selectedIndices.includes(idx)) {
          selectedIndices.push(idx);
          rec.tileIndices = selectedIndices;
          rec.value = selectedIndices.map((i) => pool[i]).join('');
          rec.checked = false;
          renderKanjiTileBuilder(q, rec);
          renderDots();
        }
      });
    });

    $('tileBackspaceBtn').addEventListener('click', () => {
      selectedIndices.pop();
      rec.tileIndices = selectedIndices;
      rec.value = selectedIndices.map((i) => pool[i]).join('');
      rec.checked = false;
      renderKanjiTileBuilder(q, rec);
      renderDots();
    });

    $('tileResetBtn').addEventListener('click', () => {
      rec.tileIndices = [];
      rec.value = '';
      rec.checked = false;
      renderKanjiTileBuilder(q, rec);
      renderDots();
    });
  }

  function renderFeedback(q, rec) {
    const fb = $('qFeedback');
    if (q.type === 'word_bank_group' || state.mode !== 'practice' || !rec.checked) {
      fb.classList.add('hidden');
      return;
    }
    fb.classList.remove('hidden', 'correct', 'wrong', 'info');

    const ok = evaluateAnswer(q, rec);
    rec.isCorrect = ok;
    fb.classList.add(ok ? 'correct' : 'wrong');
    const ansHtml = window.renderFullFurigana(q.answer, state.showFurigana);
    fb.innerHTML = `
      <div>
        ${ok
          ? `<strong>✓ Benar!</strong> Jawaban: <span class="jp">${ansHtml}</span>`
          : `<strong>✗ Belum tepat.</strong> Kunci jawaban: <span class="jp" style="font-size:17px;">${ansHtml}</span>`}
      </div>
      <div style="font-size:13.5px; margin-top:4px;">
        <strong>Arti Jawaban:</strong> ${escapeHtml(q.meaning)}<br />
        ${q.sentenceMeaning ? `<strong>Arti Kalimat:</strong> <em>${escapeHtml(q.sentenceMeaning)}</em>` : ''}
      </div>
      <div style="margin-top:6px;">
        <button type="button" class="btn btn-sm" id="feedbackTtsBtn">🔊 Dengarkan</button>
      </div>
    `;
    $('feedbackTtsBtn').addEventListener('click', () => {
      const fullText = q.type === 'kanji_to_hiragana'
        ? `${q.promptBefore}${q.answer}${q.promptAfter}`
        : `${q.promptBefore}${q.answer}${q.promptAfter}`;
      speakJapanese(fullText);
    });
  }

  function renderNavButtons() {
    $('prevQBtn').disabled = state.currentIndex === 0;
    const isLast = state.currentIndex === state.questions.length - 1;
    $('nextQBtn').classList.toggle('hidden', isLast);
    const q = state.questions[state.currentIndex];
    const rec = q ? getAnswerRecord(q.id) : null;
    const isLocked = Boolean(rec && rec.checked);
    $('checkPracticeBtn').classList.remove('hidden');
    $('checkPracticeBtn').disabled = isLocked;
    $('checkPracticeBtn').textContent = isLocked ? '✓ Sudah Diperiksa' : 'Periksa Jawaban';
    $('finishQuizBtn').classList.toggle('hidden', !isLast);
  }

  function renderDots() {
    const dots = $('qDots');
    dots.innerHTML = state.questions.map((q, i) => {
      const rec = state.answers[q.id];
      const hasVal = q.type === 'word_bank_group'
        ? q.items.some((it) => Boolean(getAnswerRecord(it.id).value))
        : (rec && (rec.value || rec.drawingDataUrl));
      const cls = [
        'q-dot',
        i === state.currentIndex ? 'current' : '',
        hasVal && i !== state.currentIndex ? 'answered' : ''
      ].filter(Boolean).join(' ');
      return `<button type="button" class="${cls}" data-i="${i}">${i + 1}</button>`;
    }).join('');

    dots.querySelectorAll('.q-dot').forEach((d) => {
      d.addEventListener('click', () => {
        state.currentIndex = Number(d.dataset.i);
        renderCurrentQuestion();
      });
    });
  }

  $('prevQBtn').addEventListener('click', () => {
    if (state.currentIndex > 0) {
      state.currentIndex -= 1;
      renderCurrentQuestion();
    }
  });

  $('nextQBtn').addEventListener('click', () => {
    if (state.currentIndex < state.questions.length - 1) {
      state.currentIndex += 1;
      renderCurrentQuestion();
    }
  });

  const REVIEW_HISTORY_KEY = 'quiz_hyoki_review_history_v1';

  function loadReviewHistory() {
    try {
      return JSON.parse(localStorage.getItem(REVIEW_HISTORY_KEY) || '[]');
    } catch {
      return [];
    }
  }

  function saveCheckedItemToHistory(item) {
    const list = loadReviewHistory();
    const idx = list.findIndex((x) => x.id === item.id);
    if (idx >= 0) {
      list[idx] = item;
    } else {
      list.unshift(item);
    }
    localStorage.setItem(REVIEW_HISTORY_KEY, JSON.stringify(list));
  }

  function recordCheckedToHistory(q, rec) {
    if (q.type === 'word_bank_group') {
      for (const sub of q.items) {
        const subRec = getAnswerRecord(sub.id);
        saveCheckedItemToHistory({
          id: sub.id,
          chapterLabel: sub.chapterLabel,
          section: sub.section,
          promptBefore: sub.promptBefore,
          target: sub.target || '___',
          promptAfter: sub.promptAfter,
          isBlank: true,
          userAnswer: subRec.value || '',
          correctAnswer: sub.answer,
          meaning: sub.meaning,
          isCorrect: evaluateAnswer(sub, subRec),
          drawingDataUrl: ''
        });
      }
    } else {
      saveCheckedItemToHistory({
        id: q.id,
        chapterLabel: q.chapterLabel,
        section: q.section,
        promptBefore: q.promptBefore,
        target: q.target,
        promptAfter: q.promptAfter,
        isBlank: false,
        userAnswer: rec.value || '',
        correctAnswer: q.answer,
        meaning: q.meaning,
        sentenceMeaning: q.sentenceMeaning || '',
        isCorrect: evaluateAnswer(q, rec),
        drawingDataUrl: rec.drawingDataUrl || ''
      });
    }
  }

  function updateReviewBookCount() {
    $('openReviewBookBtn').textContent = '📖 Pembahasan';
  }

  let returnTargetView = 'setupView';
  let activeReviewChapterId = null;

  function renderReviewBook() {
    if (!quizData || !quizData.chapters.length) return;
    if (!activeReviewChapterId || !quizData.chapters.some((c) => c.id === activeReviewChapterId)) {
      activeReviewChapterId = quizData.chapters[0].id;
    }

    const historyMap = new Map(loadReviewHistory().map((item) => [item.id, item]));

    $('reviewChapterNav').innerHTML = quizData.chapters.map((ch) => {
      const activeCls = ch.id === activeReviewChapterId ? 'btn-primary' : '';
      return `<button type="button" class="btn btn-sm ${activeCls}" data-rev-ch="${escapeHtml(ch.id)}">${escapeHtml(ch.label)}</button>`;
    }).join('');

    $('reviewChapterNav').querySelectorAll('[data-rev-ch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeReviewChapterId = btn.dataset.revCh;
        renderReviewBook();
      });
    });

    const ch = quizData.chapters.find((c) => c.id === activeReviewChapterId);
    if (!ch) return;

    const questionsHtml = ch.questions.map((q, idx) => {
      const bHtml = window.renderFullFurigana(q.promptBefore, state.showFurigana);
      const isBlank = q.type === 'word_bank';
      const tHtml = isBlank
        ? `<span class="target-underline">${window.renderFullFurigana(q.answer, state.showFurigana)}</span>`
        : `<span class="target-underline">${window.renderFullFurigana(q.target, state.showFurigana)}</span>`;
      const aHtml = window.renderFullFurigana(q.promptAfter, state.showFurigana);
      const ansHtml = window.renderFullFurigana(q.answer, state.showFurigana);

      return `
        <div style="padding:12px 14px; border:1px solid var(--border); border-radius:10px; margin-bottom:10px; background:var(--surface);">
          <div style="font-size:12px; color:var(--muted); margin-bottom:4px;">
            <strong>${idx + 1}. ${escapeHtml(q.section)}</strong>
          </div>
          <div class="jp" style="font-size:19px; line-height:2.05; margin-bottom:6px;">
            ${bHtml}${tHtml}${aHtml}
          </div>
          <div style="font-size:14px; line-height:1.6;">
            <strong>Jawaban:</strong> <strong class="jp" style="color:var(--primary);">${ansHtml}</strong><br />
            <strong>Arti Jawaban:</strong> ${escapeHtml(q.meaning)}<br />
            ${q.sentenceMeaning ? `<strong>Arti Kalimat:</strong> <em>${escapeHtml(q.sentenceMeaning)}</em>` : ''}
          </div>
          <div style="margin-top:8px;">
            <button type="button" class="btn btn-sm" data-tts="${escapeHtml(q.promptBefore + (q.type === 'kanji_to_hiragana' ? q.target : q.answer) + q.promptAfter)}">🔊 Dengarkan Kalimat</button>
          </div>
        </div>
      `;
    }).join('');

    $('reviewBookList').innerHTML = `
      <h3 style="margin:0 0 12px; padding-bottom:6px; border-bottom:2px solid var(--primary-soft); color:var(--primary);">
        ${escapeHtml(ch.label)} (${escapeHtml(ch.jpTitle)}) — ${ch.questions.length} Soal
      </h3>
      ${questionsHtml}
    `;

    $('reviewBookList').querySelectorAll('[data-tts]').forEach((btn) => {
      btn.addEventListener('click', () => speakJapanese(btn.dataset.tts));
    });
  }

  $('openReviewBookBtn').addEventListener('click', () => {
    if (!$('runnerView').classList.contains('hidden')) {
      returnTargetView = 'runnerView';
    } else if (!$('resultView').classList.contains('hidden')) {
      returnTargetView = 'resultView';
    } else {
      returnTargetView = 'setupView';
    }
    $('setupView').classList.add('hidden');
    $('runnerView').classList.add('hidden');
    $('resultView').classList.add('hidden');
    $('reviewBookView').classList.remove('hidden');
    $('backToQuizFromReviewBtn').textContent = returnTargetView === 'runnerView' ? '← Kembali ke Kuis' : '← Kembali';
    renderReviewBook();
  });

  $('backToQuizFromReviewBtn').addEventListener('click', () => {
    $('reviewBookView').classList.add('hidden');
    $(returnTargetView).classList.remove('hidden');
  });

  $('checkPracticeBtn').addEventListener('click', () => {
    const q = state.questions[state.currentIndex];
    const rec = getAnswerRecord(q.id);
    if (rec.checked) return;

    if (q.type === 'word_bank_group') {
      rec.checked = true;
      recordCheckedToHistory(q, rec);
      renderCurrentQuestion();
      updateReviewBookCount();
      return;
    }
    if (q.type === 'kanji_to_hiragana') {
      rec.value = window.romajiToHiragana(rec.value, true);
    }
    rec.checked = true;
    rec.isCorrect = evaluateAnswer(q, rec);
    recordCheckedToHistory(q, rec);
    renderCurrentQuestion();
    updateReviewBookCount();
  });

  $('finishQuizBtn').addEventListener('click', async () => {
    const flatQuestions = [];
    for (const q of state.questions) {
      if (q.type === 'word_bank_group') {
        flatQuestions.push(...q.items);
      } else {
        flatQuestions.push(q);
      }
    }

    const unansweredCount = flatQuestions.filter((q) => {
      const rec = state.answers[q.id];
      return !rec || (!String(rec.value || '').trim() && !rec.drawingDataUrl);
    }).length;

    const warningMsg = unansweredCount > 0
      ? `Peringatan: Masih ada ${unansweredCount} dari ${flatQuestions.length} soal yang belum dijawab.\n\nApakah Anda yakin ingin menyelesaikan kuis dan melihat hasil sekarang?`
      : `Semua ${flatQuestions.length} soal sudah dijawab.\n\nApakah Anda yakin ingin menyelesaikan kuis dan melihat hasil sekarang?`;

    if (!confirm(warningMsg)) {
      return;
    }

    clearInterval(state.timerInterval);
    state.elapsedSeconds = Math.floor((Date.now() - state.startTime) / 1000);

    let score = 0;
    const reviewItems = flatQuestions.map((q) => {
      const rec = getAnswerRecord(q.id);
      if (q.type === 'kanji_to_hiragana') {
        rec.value = window.romajiToHiragana(rec.value, true);
      }
      const isCorrect = evaluateAnswer(q, rec);
      if (isCorrect) score += 1;
      return {
        questionId: q.id,
        chapterId: q.chapterId,
        prompt: `${q.promptBefore}[${q.target || '___'}]${q.promptAfter}`,
        type: q.type,
        userAnswer: rec.value || '',
        drawingDataUrl: rec.drawingDataUrl || '',
        correctAnswer: q.answer,
        meaning: q.meaning,
        sentenceMeaning: q.sentenceMeaning || '',
        isCorrect
      };
    });

    const maxScore = flatQuestions.length;
    const pct = maxScore > 0 ? Math.round((score / maxScore) * 1000) / 10 : 0;

    showResultView(score, maxScore, pct, reviewItems);
  });

  function showResultView(score, maxScore, pct, reviewItems) {
    $('runnerView').classList.add('hidden');
    $('resultView').classList.remove('hidden');

    $('resultStats').innerHTML = `
      <div class="stat-box"><div class="stat-val">${score} / ${maxScore}</div><div class="stat-lbl">Skor Benar</div></div>
      <div class="stat-box"><div class="stat-val">${pct}%</div><div class="stat-lbl">Nilai Akhir</div></div>
      <div class="stat-box"><div class="stat-val">${formatDuration(state.elapsedSeconds)}</div><div class="stat-lbl">Durasi</div></div>
    `;

    $('resultReviewList').innerHTML = reviewItems.map((item, idx) => `
      <div class="feedback ${item.isCorrect ? 'correct' : 'wrong'}" style="margin-bottom:10px;">
        <div><strong>#${idx + 1} (${escapeHtml(item.chapterId)})</strong> — <span class="jp" style="line-height:2.0;">${window.renderFullFurigana(item.prompt, true)}</span></div>
        <div style="margin-top:4px; line-height:1.6;">
          Jawaban Anda: <strong class="jp">${window.renderFullFurigana(item.userAnswer || '(kosong)', true)}</strong> ·
          Kunci: <strong class="jp">${window.renderFullFurigana(item.correctAnswer, true)}</strong><br />
          <strong>Arti Jawaban:</strong> ${escapeHtml(item.meaning)}<br />
          ${item.sentenceMeaning ? `<strong>Arti Kalimat:</strong> <em>${escapeHtml(item.sentenceMeaning)}</em>` : ''}
        </div>
        ${item.drawingDataUrl ? `<img class="drawing-preview" src="${item.drawingDataUrl}" alt="Tulisan tangan" />` : ''}
      </div>
    `).join('');
  }

  $('retryBtn').addEventListener('click', () => {
    $('startQuizBtn').click();
  });

  $('backHomeBtn').addEventListener('click', () => {
    $('resultView').classList.add('hidden');
    $('setupView').classList.remove('hidden');
  });

  loadQuizzes();
})();
