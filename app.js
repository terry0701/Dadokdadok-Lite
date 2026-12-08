/**
 * 다독다독 Reading & Study Note (Shareable Lite PWA)
 * - 100% Standalone localStorage architecture (No server / No external DB)
 * - 2-Stage WebAudio SFX on ALL barcode scanners:
 *   1) Short crisp recognition beep ("삑") on barcode detection
 *   2) Bright completion chime ("디리링~") on successful book lookup / entry save
 */

const STORAGE_KEY = 'dadok_lite_note_v1';

// ================= 1. SOUND ENGINE (Web Audio API, iOS Safari Unlocked) =================
const SoundFX = {
  ctx: null,
  enabled: true,

  init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
  },

  // Stage 1: Short crisp barcode scan recognition beep ("삑!")
  playScanBeep() {
    if (!this.enabled) return;
    try {
      this.init();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(1320, now); // Crisp E6 scanner beep
      gain.gain.setValueAtTime(0.22, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.09);
    } catch (e) {
      console.warn('Audio beep skipped:', e);
    }
  },

  // Stage 2: Pleasant 3-note ascending chime ("디리링~") on normal processing / completion
  playSuccessDiriring() {
    if (!this.enabled) return;
    try {
      this.init();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      // C6 -> E6 -> G6 bright triad arpeggio ("디-리-링~")
      const notes = [
        { freq: 1046.5, start: 0.0, dur: 0.11 },
        { freq: 1318.5, start: 0.085, dur: 0.11 },
        { freq: 1568.0, start: 0.17, dur: 0.28 }
      ];
      notes.forEach((n) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(n.freq, now + n.start);

        gain.gain.setValueAtTime(0.001, now + n.start);
        gain.gain.linearRampToValueAtTime(0.24, now + n.start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + n.start + n.dur);

        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(now + n.start);
        osc.stop(now + n.start + n.dur + 0.02);
      });
    } catch (e) {
      console.warn('Audio chime skipped:', e);
    }
  }
};

// Unlock WebAudio on first user touch for iOS Safari
document.addEventListener('touchstart', () => SoundFX.init(), { once: true });
document.addEventListener('click', () => SoundFX.init(), { once: true });

// ================= 2. DEFAULT STATE & STORAGE =================
function todayStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDaysStr(baseDateStr, days) {
  const d = baseDateStr ? new Date(baseDateStr + 'T00:00:00') : new Date();
  d.setDate(d.getDate() + Number(days));
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function createDefaultState() {
  const start = todayStr().slice(0, 8) + '01';
  const end = addDaysStr(start, 90);
  return {
    soundEnabled: true,
    activeProfileId: 'p1',
    profiles: [
      { id: 'p1', name: '첫째' },
      { id: 'p2', name: '둘째' }
    ],
    subjects: ['영어', '수학', '국어', '사회/역사', '과학', '독서논술', '기타'],
    libraries: ['시립도서관', '구립도서관', '학교도서관', '영어도서관'],
    challenges: {
      // keyed by `${profileId}_${cat}` where cat is 'ko' or 'en'
      p1_ko: { start, end, type: 'books', target: 30 },
      p1_en: { start, end, type: 'books', target: 30 }
    },
    records: [], // { id, profileId, cat: 'ko'|'en'|'il'|'el'|'study', date, title, author, pages, minutes, rating, status, memo, cover, isbn, subject, createdAt }
    loans: []    // { id, profileId, library, title, callNum, loanDate, dueDate, returned, returnedDate, cover, isbn, pages }
  };
}

let state = loadState();
let currentInputCat = 'ko';
let selectedStudySubject = '영어';
let currentPortfolioFilter = 'all';
let calYear = new Date().getFullYear();
let calMonth = new Date().getMonth(); // 0-indexed
let selectedCalDate = todayStr();
let scannerTarget = 'book'; // 'book' or 'loan'
let html5QrScanner = null;
let scanLock = false;

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultState();
    const parsed = JSON.parse(raw);
    const def = createDefaultState();
    return {
      ...def,
      ...parsed,
      profiles: Array.isArray(parsed.profiles) && parsed.profiles.length ? parsed.profiles : def.profiles,
      subjects: Array.isArray(parsed.subjects) && parsed.subjects.length ? parsed.subjects : def.subjects,
      records: Array.isArray(parsed.records) ? parsed.records : [],
      loans: Array.isArray(parsed.loans) ? parsed.loans : [],
      challenges: parsed.challenges || {}
    };
  } catch (e) {
    return createDefaultState();
  }
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function showToast(msg) {
  const el = document.getElementById('toastMsg');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.remove('show'), 2200);
}

// ================= 3. BOOK METADATA LOOKUP (Google Books + Open Library) =================
async function lookupBookByIsbn(rawIsbn) {
  const isbn = String(rawIsbn).replace(/[^0-9Xx]/g, '');
  if (!isbn) return null;

  // 1) Google Books API (keyless public volume lookup)
  try {
    const res = await fetch(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`);
    if (res.ok) {
      const data = await res.json();
      if (data.items && data.items.length > 0) {
        const info = data.items[0].volumeInfo || {};
        let cover = (info.imageLinks && (info.imageLinks.thumbnail || info.imageLinks.smallThumbnail)) || '';
        if (cover.startsWith('http://')) cover = cover.replace('http://', 'https://');
        return {
          title: info.title || '',
          author: (info.authors || []).join(', '),
          pages: info.pageCount || '',
          cover,
          isbn
        };
      }
    }
  } catch (e) {
    console.warn('Google Books ISBN lookup fallback:', e);
  }

  // 2) Open Library API fallback
  try {
    const res2 = await fetch(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`);
    if (res2.ok) {
      const data2 = await res2.json();
      const key = `ISBN:${isbn}`;
      if (data2[key]) {
        const b = data2[key];
        return {
          title: b.title || '',
          author: (b.authors || []).map((a) => a.name).join(', '),
          pages: b.number_of_pages || '',
          cover: (b.cover && (b.cover.medium || b.cover.small)) || '',
          isbn
        };
      }
    }
  } catch (e) {
    console.warn('OpenLibrary fallback error:', e);
  }

  return null;
}

async function searchBooksByQuery(query) {
  const q = query.trim();
  if (!q) return [];
  const results = [];

  try {
    const res = await fetch(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=12`);
    if (res.ok) {
      const data = await res.json();
      (data.items || []).forEach((item) => {
        const info = item.volumeInfo || {};
        let cover = (info.imageLinks && (info.imageLinks.thumbnail || info.imageLinks.smallThumbnail)) || '';
        if (cover.startsWith('http://')) cover = cover.replace('http://', 'https://');
        const ids = info.industryIdentifiers || [];
        const isbn13 = (ids.find((i) => i.type === 'ISBN_13') || ids[0] || {}).identifier || '';
        results.push({
          title: info.title || '제목 없음',
          author: (info.authors || []).join(', '),
          pages: info.pageCount || '',
          cover,
          isbn: isbn13
        });
      });
    }
  } catch (e) {
    console.warn('Book search error:', e);
  }

  // Fallback to OpenLibrary search if Google returns empty
  if (results.length === 0) {
    try {
      const res2 = await fetch(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=10`);
      if (res2.ok) {
        const data2 = await res2.json();
        (data2.docs || []).forEach((d) => {
          const cover = d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : '';
          results.push({
            title: d.title || '제목 없음',
            author: (d.author_name || []).join(', '),
            pages: d.number_of_pages_median || '',
            cover,
            isbn: (d.isbn && d.isbn[0]) || ''
          });
        });
      }
    } catch (e) {
      console.warn('OpenLibrary search error:', e);
    }
  }

  return results;
}

// ================= 4. UNIFIED BARCODE SCANNER (2-STAGE AUDIO) =================
function openScannerModal(target) {
  scannerTarget = target; // 'book' or 'loan'
  scanLock = false;
  document.getElementById('manualIsbnInput').value = '';
  document.getElementById('scannerModal').classList.add('open');

  if (typeof Html5Qrcode === 'undefined') {
    showToast('카메라 모듈을 불러오는 중입니다. 잠시 후 다시 눌러주세요.');
    return;
  }

  html5QrScanner = new Html5Qrcode('scannerReader');
  const config = {
    fps: 12,
    qrbox: { width: 250, height: 130 }
  };

  html5QrScanner
    .start(
      { facingMode: 'environment' },
      config,
      async (decodedText) => {
        if (scanLock) return;
        const cleaned = String(decodedText).replace(/[^0-9Xx]/g, '');
        if (cleaned.length < 10) return;

        scanLock = true;
        // 1단계: 바코드 인식 즉시 짧은 인식음 ("삑!")
        SoundFX.playScanBeep();
        showToast(`바코드 인식 완료 (${cleaned}) · 도서 조회 중...`);

        await closeScannerModal();
        await handleDetectedIsbn(cleaned);
      },
      () => {}
    )
    .catch((err) => {
      console.warn('Camera start warning:', err);
      showToast('카메라 권한을 허용하거나 아래 칸에 ISBN을 직접 입력해 주세요.');
    });
}

async function closeScannerModal() {
  document.getElementById('scannerModal').classList.remove('open');
  if (html5QrScanner) {
    try {
      if (html5QrScanner.isScanning) {
        await html5QrScanner.stop();
      }
      await html5QrScanner.clear();
    } catch (e) {
      // ignore stop race
    }
    html5QrScanner = null;
  }
}

async function handleDetectedIsbn(isbn) {
  const book = await lookupBookByIsbn(isbn);
  if (book && book.title) {
    applyBookSelection(book, scannerTarget);
    // 2단계: 도서 정보 정상 조회 및 입력칸 반영 완료 시 "디리링~"
    SoundFX.playSuccessDiriring();
    showToast(`📚 '${book.title}' 정보를 불러왔습니다!`);
  } else {
    // 번호는 찍혔으나 공개 DB에 없는 도서일 경우 ISBN만 채우고 안내
    if (scannerTarget === 'loan') {
      document.getElementById('loanIsbnInput').value = isbn;
      document.getElementById('loanTitleInput').focus();
    } else {
      document.getElementById('bookIsbnInput').value = isbn;
      document.getElementById('bookTitleInput').focus();
    }
    showToast('미등록 바코드입니다. 책 제목을 직접 입력해 주세요.');
  }
}

function applyBookSelection(book, target) {
  if (target === 'loan') {
    document.getElementById('loanTitleInput').value = book.title || '';
    document.getElementById('loanCoverInput').value = book.cover || '';
    document.getElementById('loanIsbnInput').value = book.isbn || '';
    document.getElementById('loanPagesInput').value = book.pages || '';
  } else {
    document.getElementById('bookTitleInput').value = book.title || '';
    document.getElementById('bookAuthorInput').value = book.author || '';
    if (book.pages) document.getElementById('bookPagesInput').value = book.pages;
    document.getElementById('bookCoverInput').value = book.cover || '';
    document.getElementById('bookIsbnInput').value = book.isbn || '';
    updateBookPreviewStrip(book);
  }
}

function updateBookPreviewStrip(book) {
  const box = document.getElementById('bookPreviewBox');
  if (!book || (!book.cover && !book.title)) {
    box.style.display = 'none';
    return;
  }
  box.style.display = 'flex';
  const img = document.getElementById('previewCoverImg');
  img.src = book.cover || './icons/icon-192.png';
  document.getElementById('previewTitleText').textContent = book.title || '';
  document.getElementById('previewAuthorText').textContent =
    [book.author, book.pages ? `${book.pages}쪽` : ''].filter(Boolean).join(' · ');
}

// ================= 5. RENDER FUNCTIONS =================
function renderProfiles() {
  const bar = document.getElementById('profileBar');
  bar.innerHTML = '';

  state.profiles.forEach((p) => {
    const btn = document.createElement('button');
    btn.className = 'profile-chip' + (p.id === state.activeProfileId ? ' active' : '');
    btn.textContent = p.name;
    btn.addEventListener('click', () => {
      state.activeProfileId = p.id;
      saveState();
      renderAll();
    });
    bar.appendChild(btn);
  });

  const addBtn = document.createElement('button');
  addBtn.className = 'profile-chip add-chip';
  addBtn.textContent = '+ 사용자';
  addBtn.addEventListener('click', () => openSettingsModal());
  bar.appendChild(addBtn);

  // Sound toggle icon
  SoundFX.enabled = state.soundEnabled !== false;
  document.getElementById('btnToggleSound').textContent = SoundFX.enabled ? '🔊' : '🔇';
}

function renderInputCategoryUI() {
  document.querySelectorAll('#inputSubtabs .subtab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.cat === currentInputCat);
  });

  const challengeBanner = document.getElementById('challengeBanner');
  const bookCard = document.getElementById('bookInputCard');
  const studyCard = document.getElementById('studyInputCard');

  if (currentInputCat === 'study') {
    challengeBanner.style.display = 'none';
    bookCard.style.display = 'none';
    studyCard.style.display = 'block';
    renderStudySubjectChips();
  } else {
    bookCard.style.display = 'block';
    studyCard.style.display = 'none';

    const labels = {
      ko: '📖 한글책 기록하기',
      en: '📘 영어책 기록하기',
      il: '🎧 집중듣기 기록하기',
      el: '🎵 흘려듣기 기록하기'
    };
    document.getElementById('bookFormHeading').textContent = labels[currentInputCat];

    const isListening = currentInputCat === 'il' || currentInputCat === 'el';
    document.getElementById('listenTimeWrap').style.display = isListening ? 'block' : 'none';
    document.getElementById('pagesFieldWrap').style.display = currentInputCat === 'el' ? 'none' : 'block';
    document.getElementById('statusFieldWrap').style.display = currentInputCat === 'el' ? 'none' : 'block';
    document.getElementById('titleFieldLabel').textContent =
      currentInputCat === 'el' ? '음원 / 영상 / 책 제목 *' : '책 제목 *';

    // Challenge banner only for ko & en
    if (currentInputCat === 'ko' || currentInputCat === 'en') {
      challengeBanner.style.display = 'block';
      renderChallengeBanner();
    } else {
      challengeBanner.style.display = 'none';
    }
  }

  renderRecentLogs();
}

function renderChallengeBanner() {
  const key = `${state.activeProfileId}_${currentInputCat}`;
  const chal = state.challenges[key];
  const catName = currentInputCat === 'ko' ? '한글책' : '영어책';
  document.getElementById('challengeTitleText').textContent = `🎯 도전 ${catName} 목표`;

  if (!chal) {
    document.getElementById('challengePeriodText').textContent =
      '우측 [목표 설정]을 눌러 기간과 목표 권수/쪽수를 지정해 보세요!';
    document.getElementById('challengeProgressFill').style.width = '0%';
    document.getElementById('challengeCurrentText').textContent = '미설정';
    document.getElementById('challengePercentText').textContent = '0%';
    return;
  }

  const matching = state.records.filter(
    (r) =>
      r.profileId === state.activeProfileId &&
      r.cat === currentInputCat &&
      r.status !== 'reading' &&
      r.date >= chal.start &&
      r.date <= chal.end
  );

  const currentVal =
    chal.type === 'pages'
      ? matching.reduce((acc, r) => acc + (Number(r.pages) || 0), 0)
      : matching.length;

  const unit = chal.type === 'pages' ? '쪽' : '권';
  const pct = Math.min(100, Math.round((currentVal / Math.max(1, chal.target)) * 100));

  document.getElementById('challengePeriodText').textContent = `${chal.start} ~ ${chal.end}`;
  document.getElementById('challengeProgressFill').style.width = `${pct}%`;
  document.getElementById('challengeCurrentText').textContent = `${currentVal.toLocaleString()} / ${Number(chal.target).toLocaleString()}${unit}`;
  document.getElementById('challengePercentText').textContent = `${pct}%`;
}

function renderStudySubjectChips() {
  const wrap = document.getElementById('studySubjectChips');
  wrap.innerHTML = '';
  if (!state.subjects.includes(selectedStudySubject)) {
    selectedStudySubject = state.subjects[0] || '영어';
  }
  state.subjects.forEach((subj) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'choice-chip' + (subj === selectedStudySubject ? ' active' : '');
    b.textContent = subj;
    b.addEventListener('click', () => {
      selectedStudySubject = subj;
      renderStudySubjectChips();
    });
    wrap.appendChild(b);
  });
}

function getCatBadgeHtml(r) {
  const map = {
    ko: ['한글책', 'badge-ko'],
    en: ['영어책', 'badge-en'],
    il: ['집중듣기', 'badge-il'],
    el: ['흘려듣기', 'badge-el'],
    study: [r.subject || '학습', 'badge-st']
  };
  const [txt, cls] = map[r.cat] || ['기록', 'badge-ko'];
  return `<span class="record-badge ${cls}">${txt}</span>`;
}

function renderRecentLogs() {
  const list = document.getElementById('recentLogsList');
  const myRecords = state.records
    .filter((r) => r.profileId === state.activeProfileId)
    .sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt));

  document.getElementById('recentCountLabel').textContent = `총 ${myRecords.length}건`;

  if (myRecords.length === 0) {
    list.innerHTML = `<div class="empty-state">아직 저장된 기록이 없습니다.<br/>바코드 스캔이나 검색으로 첫 기록을 남겨보세요!</div>`;
    return;
  }

  list.innerHTML = myRecords
    .slice(0, 15)
    .map((r) => {
      const metaParts = [r.date];
      if (r.cat === 'study') {
        metaParts.push(`${r.minutes || 0}분`);
      } else {
        if (r.status === 'reading') metaParts.push('읽는 중');
        if (r.pages) metaParts.push(`${r.pages}쪽`);
        if (r.minutes) metaParts.push(`${r.minutes}분`);
        if (r.rating) metaParts.push(`★${Number(r.rating).toFixed(1)}`);
      }
      return `
        <div class="record-item">
          <div class="record-body">
            <div class="record-title">${getCatBadgeHtml(r)}${escapeHtml(r.title)}</div>
            <div class="record-sub">${metaParts.join(' · ')}${r.memo ? ' · ' + escapeHtml(r.memo) : ''}</div>
          </div>
          <button class="btn btn-outline btn-sm" onclick="deleteRecord('${r.id}')">삭제</button>
        </div>
      `;
    })
    .join('');
}

window.deleteRecord = function (id) {
  if (!confirm('이 기록을 삭제할까요?')) return;
  state.records = state.records.filter((r) => r.id !== id);
  saveState();
  renderAll();
  showToast('삭제되었습니다.');
};

// ================= 6. STATS & CALENDAR =================
function renderStats() {
  const ym = `${calYear}-${String(calMonth + 1).padStart(2, '0')}`;
  document.getElementById('calMonthTitle').textContent = `${calYear}년 ${calMonth + 1}월`;

  const myRecords = state.records.filter((r) => r.profileId === state.activeProfileId);
  const monthRecords = myRecords.filter((r) => r.date && r.date.startsWith(ym));

  const monthBooks = monthRecords.filter(
    (r) => (r.cat === 'ko' || r.cat === 'en' || r.cat === 'il') && r.status !== 'reading'
  ).length;
  const monthPages = monthRecords.reduce((s, r) => s + (Number(r.pages) || 0), 0);
  const monthMinutes = monthRecords.reduce((s, r) => s + (Number(r.minutes) || 0), 0);

  document.getElementById('statMonthBooks').textContent = `${monthBooks}권`;
  document.getElementById('statMonthPages').textContent = `${monthPages.toLocaleString()}p`;
  document.getElementById('statMonthTime').textContent =
    monthMinutes >= 60
      ? `${Math.floor(monthMinutes / 60)}시간 ${monthMinutes % 60}분`
      : `${monthMinutes}분`;

  // Calendar Grid
  const grid = document.getElementById('calendarGrid');
  const dows = ['일', '월', '화', '수', '목', '금', '토'];
  let html = dows.map((d) => `<div class="cal-dow">${d}</div>`).join('');

  const firstDay = new Date(calYear, calMonth, 1).getDay();
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
  const today = todayStr();

  for (let i = 0; i < firstDay; i++) {
    html += `<div></div>`;
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const dStr = `${ym}-${String(day).padStart(2, '0')}`;
    const dayLogs = monthRecords.filter((r) => r.date === dStr);
    const hasRead = dayLogs.some((r) => r.cat !== 'study');
    const hasStudy = dayLogs.some((r) => r.cat === 'study');

    const cls = [
      'cal-cell',
      dStr === today ? 'today' : '',
      dStr === selectedCalDate ? 'selected' : ''
    ]
      .filter(Boolean)
      .join(' ');

    html += `
      <div class="${cls}" onclick="selectCalendarDate('${dStr}')">
        <span>${day}</span>
        <div class="cal-dots">
          ${hasRead ? '<span class="dot dot-read"></span>' : ''}
          ${hasStudy ? '<span class="dot dot-study"></span>' : ''}
        </div>
      </div>
    `;
  }
  grid.innerHTML = html;

  // Selected date logs
  const selLogs = myRecords.filter((r) => r.date === selectedCalDate);
  const selBox = document.getElementById('selectedDateLogs');
  if (selLogs.length === 0) {
    selBox.innerHTML = `<div style="font-size:0.8rem;color:var(--text-sub);">${selectedCalDate} 기록이 없습니다.</div>`;
  } else {
    selBox.innerHTML =
      `<div style="font-size:0.8rem;font-weight:800;color:var(--deep-green);margin-bottom:6px;">📅 ${selectedCalDate} (${selLogs.length}건)</div>` +
      selLogs
        .map(
          (r) =>
            `<div style="font-size:0.82rem;padding:4px 0;">${getCatBadgeHtml(r)}<strong>${escapeHtml(r.title)}</strong> ${
              r.pages ? `(${r.pages}p)` : ''
            } ${r.minutes ? `(${r.minutes}분)` : ''}</div>`
        )
        .join('');
  }

  // Study + Listening split: 영어 / 수학 / 그 외 / 전체
  let engMin = 0;
  let mathMin = 0;
  let otherMin = 0;
  monthRecords.forEach((r) => {
    const m = Number(r.minutes) || 0;
    if (!m) return;
    if (r.cat === 'il' || r.cat === 'el' || (r.cat === 'study' && (r.subject || '').includes('영어'))) {
      engMin += m;
    } else if (r.cat === 'study' && (r.subject || '').includes('수학')) {
      mathMin += m;
    } else if (r.cat === 'study') {
      otherMin += m;
    }
  });
  const totalMin = engMin + mathMin + otherMin;
  const maxSplit = Math.max(1, totalMin);

  const splits = [
    { label: '영어/듣기', val: engMin, coral: false },
    { label: '수학', val: mathMin, coral: true },
    { label: '그 외', val: otherMin, coral: false },
    { label: '전체 합계', val: totalMin, coral: true }
  ];

  document.getElementById('studySplitBars').innerHTML = splits
    .map((s) => {
      const w = Math.round((s.val / maxSplit) * 100);
      return `
        <div class="bar-row">
          <span class="bar-label">${s.label}</span>
          <div class="bar-track"><div class="bar-fill ${s.coral ? 'coral' : ''}" style="width:${w}%"></div></div>
          <span class="bar-val">${s.val}분</span>
        </div>
      `;
    })
    .join('');

  // 6-Month Book Trend
  const trendData = [];
  for (let offset = 5; offset >= 0; offset--) {
    const d = new Date(calYear, calMonth - offset, 1);
    const keyYm = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const cnt = myRecords.filter(
      (r) => r.date && r.date.startsWith(keyYm) && r.cat !== 'study' && r.status !== 'reading'
    ).length;
    trendData.push({ label: `${d.getMonth() + 1}월`, cnt });
  }
  const maxTrend = Math.max(1, ...trendData.map((t) => t.cnt));
  document.getElementById('monthlyTrendBars').innerHTML = trendData
    .map((t) => {
      const w = Math.round((t.cnt / maxTrend) * 100);
      return `
        <div class="bar-row">
          <span class="bar-label">${t.label}</span>
          <div class="bar-track"><div class="bar-fill" style="width:${w}%"></div></div>
          <span class="bar-val">${t.cnt}권</span>
        </div>
      `;
    })
    .join('');
}

window.selectCalendarDate = function (dStr) {
  selectedCalDate = dStr;
  renderStats();
};

// ================= 7. PORTFOLIO =================
function renderPortfolio() {
  const q = (document.getElementById('portfolioSearchInput').value || '').trim().toLowerCase();
  const items = state.records
    .filter((r) => r.profileId === state.activeProfileId && r.cat !== 'study' && r.cat !== 'el')
    .filter((r) => (currentPortfolioFilter === 'all' ? true : r.cat === currentPortfolioFilter))
    .filter((r) =>
      !q
        ? true
        : (r.title || '').toLowerCase().includes(q) || (r.author || '').toLowerCase().includes(q)
    )
    .sort((a, b) => b.date.localeCompare(a.date));

  const grid = document.getElementById('portfolioGrid');
  if (items.length === 0) {
    grid.style.display = 'block';
    grid.innerHTML = `<div class="empty-state">표시할 독서 포트폴리오가 없습니다.</div>`;
    return;
  }

  grid.style.display = 'grid';
  grid.innerHTML = items
    .map((r) => {
      const coverHtml = r.cover
        ? `<img src="${escapeAttr(r.cover)}" alt="${escapeAttr(r.title)}" class="shelf-cover" />`
        : `<div class="shelf-cover">${escapeHtml(r.title)}</div>`;
      return `
        <div class="shelf-card">
          ${coverHtml}
          <div class="shelf-info">
            <div class="shelf-title">${escapeHtml(r.title)}</div>
            <div class="shelf-meta">★ ${Number(r.rating || 5).toFixed(1)} · ${r.date.slice(5)}</div>
          </div>
        </div>
      `;
    })
    .join('');
}

// ================= 8. LIBRARY MANAGEMENT & CALENDAR ALARM (.ics) =================
function renderLibrary() {
  const dl = document.getElementById('libraryPresets');
  dl.innerHTML = state.libraries.map((l) => `<option value="${escapeAttr(l)}"></option>`).join('');

  const myLoans = state.loans.filter((l) => l.profileId === state.activeProfileId);
  const active = myLoans
    .filter((l) => !l.returned)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const returned = myLoans
    .filter((l) => l.returned)
    .sort((a, b) => (b.returnedDate || '').localeCompare(a.returnedDate || ''));

  document.getElementById('activeLoanCountBadge').textContent = `대출 중 ${active.length}권`;

  const activeBox = document.getElementById('activeLoansList');
  if (active.length === 0) {
    activeBox.innerHTML = `<div class="empty-state">현재 대출 중인 도서가 없습니다.</div>`;
  } else {
    activeBox.innerHTML = active
      .map((l) => {
        const dday = calcDday(l.dueDate);
        let pillCls = 'dday-safe';
        let pillTxt = dday === 0 ? '오늘 반납!' : dday > 0 ? `D-${dday}` : `${Math.abs(dday)}일 연체`;
        if (dday < 0) pillCls = 'dday-over';
        else if (dday <= 2) pillCls = 'dday-soon';

        return `
          <div class="record-item" style="flex-direction:column;">
            <div style="display:flex;justify-content:space-between;width:100%;align-items:center;gap:8px;">
              <div style="font-weight:800;font-size:0.93rem;">${escapeHtml(l.title)}</div>
              <span class="dday-pill ${pillCls}">${pillTxt}</span>
            </div>
            <div class="record-sub" style="margin-top:3px;">
              🏛️ ${escapeHtml(l.library)} ${l.callNum ? `· 청구기호: ${escapeHtml(l.callNum)}` : ''} · 반납예정: <strong>${l.dueDate}</strong>
            </div>
            <div class="loan-actions">
              <button class="btn btn-coral btn-sm" onclick="sendLoanToReadingInput('${l.id}')">✍️ 독서기록 연동</button>
              <button class="btn btn-soft btn-sm" onclick="downloadLoanAlarmIcs('${l.id}')">🔔 반납전날 알림</button>
              <button class="btn btn-outline btn-sm" onclick="markLoanReturned('${l.id}')">✅ 반납완료</button>
              <button class="btn btn-outline btn-sm" onclick="deleteLoan('${l.id}')">삭제</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  const retBox = document.getElementById('returnedLoansList');
  if (returned.length === 0) {
    retBox.innerHTML = `<div class="empty-state" style="padding:14px;">반납 완료 내역이 없습니다.</div>`;
  } else {
    retBox.innerHTML = returned
      .slice(0, 10)
      .map(
        (l) => `
        <div class="record-item">
          <div class="record-body">
            <div class="record-title" style="color:var(--text-sub);text-decoration:line-through;">${escapeHtml(l.title)}</div>
            <div class="record-sub">${escapeHtml(l.library)} · ${l.returnedDate || ''} 반납완료</div>
          </div>
          <button class="btn btn-outline btn-sm" onclick="sendLoanToReadingInput('${l.id}')">기록하기</button>
        </div>
      `
      )
      .join('');
  }
}

function calcDday(dueDateStr) {
  const t = new Date(todayStr() + 'T00:00:00');
  const d = new Date(dueDateStr + 'T00:00:00');
  return Math.round((d - t) / (1000 * 60 * 60 * 24));
}

// One-touch Send Library Loan -> Reading Input Tab
window.sendLoanToReadingInput = function (loanId) {
  const loan = state.loans.find((l) => l.id === loanId);
  if (!loan) return;

  // Switch to Tab 1 (기록입력) & detect Korean vs English title heuristic
  const isMostlyAscii = /^[A-Za-z0-9\s.,!?'"():;\-]+$/.test(loan.title || '');
  currentInputCat = isMostlyAscii ? 'en' : 'ko';

  switchMainTab('tab-input');
  renderInputCategoryUI();

  document.getElementById('bookTitleInput').value = loan.title || '';
  document.getElementById('bookPagesInput').value = loan.pages || '';
  document.getElementById('bookCoverInput').value = loan.cover || '';
  document.getElementById('bookIsbnInput').value = loan.isbn || '';
  document.getElementById('linkedLoanIdInput').value = loan.id;
  document.getElementById('bookMemoInput').value = `${loan.library} 대출 도서`;
  updateBookPreviewStrip(loan);

  SoundFX.playScanBeep();
  showToast('독서 입력창으로 책 정보를 가져왔습니다!');
  window.scrollTo({ top: 0, behavior: 'smooth' });
};

window.markLoanReturned = function (loanId) {
  const loan = state.loans.find((l) => l.id === loanId);
  if (!loan) return;
  loan.returned = true;
  loan.returnedDate = todayStr();
  saveState();
  SoundFX.playSuccessDiriring();
  renderLibrary();
  showToast('반납 완료 처리되었습니다!');
};

window.deleteLoan = function (loanId) {
  if (!confirm('이 대출 항목을 삭제할까요?')) return;
  state.loans = state.loans.filter((l) => l.id !== loanId);
  saveState();
  renderLibrary();
};

// Generate Cross-Platform (.ics) Calendar Alarm for Day Before Due Date at 09:00 AM
function buildIcsContent(loans) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Dadokdadok Reading Study Note//KO',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH'
  ];

  loans.forEach((loan) => {
    // Day before due date at 09:00 local time
    const alarmDate = addDaysStr(loan.dueDate, -1).replace(/-/g, '');
    const dtStart = `${alarmDate}T090000`;
    const dtEnd = `${alarmDate}T093000`;
    const uid = `${loan.id}@dadok-lite.local`;
    const summary = `[내일 도서관 반납] ${loan.title} (${loan.library})`;
    const desc = `반납 예정일: ${loan.dueDate}\\n도서관: ${loan.library}${loan.callNum ? '\\n청구기호: ' + loan.callNum : ''}`;

    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTART:${dtStart}`,
      `DTEND:${dtEnd}`,
      `SUMMARY:${summary}`,
      `DESCRIPTION:${desc}`,
      'BEGIN:VALARM',
      'TRIGGER:-PT0M',
      'ACTION:DISPLAY',
      `DESCRIPTION:${summary}`,
      'END:VALARM',
      'END:VEVENT'
    );
  });

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

function triggerIcsDownload(icsText, filename) {
  const blob = new Blob([icsText], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

window.downloadLoanAlarmIcs = function (loanId) {
  const loan = state.loans.find((l) => l.id === loanId);
  if (!loan) return;
  const ics = buildIcsContent([loan]);
  triggerIcsDownload(ics, `반납알림_${loan.dueDate}.ics`);
  showToast('캘린더 일정이 열리면 [추가/저장]을 눌러주세요!');
};

// ================= 9. BACKUP (CSV / JSON) & CLEAN RESET =================
function exportCsv() {
  const profileMap = Object.fromEntries(state.profiles.map((p) => [p.id, p.name]));
  const catNames = { ko: '한글책', en: '영어책', il: '집중듣기', el: '흘려듣기', study: '학습' };
  const headers = ['사용자', '날짜', '분류', '과목', '제목', '저자', '쪽수', '시간(분)', '별점', '상태', '메모', 'ISBN'];

  const rows = state.records.map((r) => [
    profileMap[r.profileId] || '',
    r.date || '',
    catNames[r.cat] || r.cat,
    r.subject || '',
    r.title || '',
    r.author || '',
    r.pages || '',
    r.minutes || '',
    r.rating || '',
    r.status === 'reading' ? '읽는중' : r.cat === 'study' ? '완료' : '완독',
    r.memo || '',
    r.isbn || ''
  ]);

  const csvBody = [headers, ...rows]
    .map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))
    .join('\r\n');

  // UTF-8 BOM so Korean opens cleanly in MS Excel & Numbers
  const blob = new Blob(['\uFEFF' + csvBody], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `다독다독_기록_${todayStr()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('엑셀(CSV) 파일이 저장되었습니다.');
}

function exportJson() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `다독다독_백업_${todayStr()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('백업 파일(JSON)이 저장되었습니다.');
}

function importJsonFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const parsed = JSON.parse(e.target.result);
      if (!parsed || !Array.isArray(parsed.profiles)) {
        alert('올바른 다독다독 백업 파일이 아닙니다.');
        return;
      }
      state = { ...createDefaultState(), ...parsed };
      saveState();
      renderAll();
      SoundFX.playSuccessDiriring();
      showToast('백업 데이터를 성공적으로 복원했습니다!');
      document.getElementById('settingsModal').classList.remove('open');
    } catch (err) {
      alert('백업 파일을 읽는 중 오류가 발생했습니다.');
    }
  };
  reader.readAsText(file);
}

// ================= 10. SETTINGS & IN-PROGRESS LOADER =================
function openSettingsModal() {
  renderSettingsProfiles();
  document.getElementById('settingsModal').classList.add('open');
}

function renderSettingsProfiles() {
  const box = document.getElementById('settingsProfileList');
  box.innerHTML = state.profiles
    .map(
      (p) => `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid var(--border-light);">
        <span style="font-weight:700;">👤 ${escapeHtml(p.name)}</span>
        <div style="display:flex;gap:6px;">
          <button class="btn btn-outline btn-sm" onclick="renameProfile('${p.id}')">이름변경</button>
          ${
            state.profiles.length > 1
              ? `<button class="btn btn-danger btn-sm" onclick="removeProfile('${p.id}')">삭제</button>`
              : ''
          }
        </div>
      </div>
    `
    )
    .join('');
}

window.renameProfile = function (id) {
  const p = state.profiles.find((x) => x.id === id);
  if (!p) return;
  const next = prompt('변경할 이름을 입력하세요:', p.name);
  if (next && next.trim()) {
    p.name = next.trim();
    saveState();
    renderSettingsProfiles();
    renderProfiles();
  }
};

window.removeProfile = function (id) {
  if (state.profiles.length <= 1) return;
  if (!confirm('이 사용자 프로필과 해당 기록을 삭제할까요?')) return;
  state.profiles = state.profiles.filter((p) => p.id !== id);
  state.records = state.records.filter((r) => r.profileId !== id);
  state.loans = state.loans.filter((l) => l.profileId !== id);
  if (state.activeProfileId === id) {
    state.activeProfileId = state.profiles[0].id;
  }
  saveState();
  renderSettingsProfiles();
  renderAll();
};

function openLoadBookModal() {
  const inProgress = state.records.filter(
    (r) => r.profileId === state.activeProfileId && r.status === 'reading'
  );
  const activeLoans = state.loans.filter(
    (l) => l.profileId === state.activeProfileId && !l.returned
  );

  const box = document.getElementById('loadBookList');
  let html = '';

  if (inProgress.length > 0) {
    html += `<div style="font-size:0.8rem;font-weight:800;color:var(--deep-green);margin:6px 0;">📖 읽고 있는 책</div>`;
    html += inProgress
      .map(
        (r) => `
        <div class="record-item">
          <div class="record-body">
            <div class="record-title">${escapeHtml(r.title)}</div>
            <div class="record-sub">${r.author ? escapeHtml(r.author) + ' · ' : ''}${r.pages ? r.pages + '쪽' : ''}</div>
          </div>
          <button class="btn btn-primary btn-sm" onclick="pickLoadedRecord('${r.id}')">선택</button>
        </div>
      `
      )
      .join('');
  }

  if (activeLoans.length > 0) {
    html += `<div style="font-size:0.8rem;font-weight:800;color:var(--coral-dark);margin:10px 0 6px;">🏛️ 대출 중인 도서</div>`;
    html += activeLoans
      .map(
        (l) => `
        <div class="record-item">
          <div class="record-body">
            <div class="record-title">${escapeHtml(l.title)}</div>
            <div class="record-sub">${escapeHtml(l.library)} · 반납예정 ${l.dueDate}</div>
          </div>
          <button class="btn btn-coral btn-sm" onclick="pickLoadedLoan('${l.id}')">선택</button>
        </div>
      `
      )
      .join('');
  }

  if (!html) {
    html = `<div class="empty-state">'읽는 중'으로 저장된 책이나 대출 중인 도서가 없습니다.</div>`;
  }

  box.innerHTML = html;
  document.getElementById('loadBookModal').classList.add('open');
}

window.pickLoadedRecord = function (recId) {
  const r = state.records.find((x) => x.id === recId);
  if (!r) return;
  applyBookSelection(r, 'book');
  document.getElementById('bookStatusInput').value = 'done';
  document.getElementById('loadBookModal').classList.remove('open');
  showToast(`'${r.title}'을(를) 불러왔습니다.`);
};

window.pickLoadedLoan = function (loanId) {
  document.getElementById('loadBookModal').classList.remove('open');
  window.sendLoanToReadingInput(loanId);
};

// ================= 11. NAVIGATION & EVENT LISTENERS =================
function switchMainTab(tabId) {
  document.querySelectorAll('.tab-panel').forEach((sec) => {
    sec.classList.toggle('active', sec.id === tabId);
  });
  document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });

  if (tabId === 'tab-stats') renderStats();
  if (tabId === 'tab-portfolio') renderPortfolio();
  if (tabId === 'tab-library') renderLibrary();
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function escapeAttr(s) {
  return escapeHtml(s);
}

function renderAll() {
  renderProfiles();
  renderInputCategoryUI();
  renderStats();
  renderPortfolio();
  renderLibrary();
}

// Initialize on DOMContentLoaded
document.addEventListener('DOMContentLoaded', () => {
  // Set today's date defaults
  document.getElementById('bookDateInput').value = todayStr();
  document.getElementById('studyDateInput').value = todayStr();
  document.getElementById('loanDueDateInput').value = addDaysStr(todayStr(), 14);

  // Bottom navigation
  document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchMainTab(btn.dataset.tab));
  });

  // 5 Sub-tabs in Input
  document.querySelectorAll('#inputSubtabs .subtab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentInputCat = btn.dataset.cat;
      renderInputCategoryUI();
    });
  });

  // Star rating display
  const ratingInput = document.getElementById('bookRatingInput');
  ratingInput.addEventListener('input', () => {
    document.getElementById('bookRatingDisplay').textContent = `★ ${Number(ratingInput.value).toFixed(1)}`;
  });

  // Listening time presets
  document.querySelectorAll('[data-listen-min]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = document.getElementById('listenMinutesInput');
      inp.value = (Number(inp.value) || 0) + Number(btn.dataset.listenMin);
    });
  });
  document.getElementById('btnResetListenMin').addEventListener('click', () => {
    document.getElementById('listenMinutesInput').value = '';
  });

  // Study time presets
  document.querySelectorAll('[data-study-min]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = document.getElementById('studyMinutesInput');
      inp.value = (Number(inp.value) || 0) + Number(btn.dataset.studyMin);
    });
  });
  document.getElementById('btnResetStudyMin').addEventListener('click', () => {
    document.getElementById('studyMinutesInput').value = '';
  });

  // Manage study subjects
  document.getElementById('btnManageSubjects').addEventListener('click', () => {
    const next = prompt(
      '사용할 과목들을 쉼표(,)로 구분해 입력해 주세요:',
      state.subjects.join(', ')
    );
    if (next !== null) {
      const arr = next
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (arr.length > 0) {
        state.subjects = arr;
        saveState();
        renderStudySubjectChips();
      }
    }
  });

  // Save Book / Listening Record
  document.getElementById('bookRecordForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const title = document.getElementById('bookTitleInput').value.trim();
    if (!title) return;

    const isListening = currentInputCat === 'il' || currentInputCat === 'el';
    const minutes = isListening ? Number(document.getElementById('listenMinutesInput').value) || 0 : 0;
    if (isListening && minutes <= 0) {
      alert('듣기 시간(분)을 입력하거나 시간 버튼을 눌러주세요.');
      return;
    }

    const rec = {
      id: 'rec_' + Date.now(),
      profileId: state.activeProfileId,
      cat: currentInputCat,
      date: document.getElementById('bookDateInput').value || todayStr(),
      title,
      author: document.getElementById('bookAuthorInput').value.trim(),
      pages: currentInputCat === 'el' ? 0 : Number(document.getElementById('bookPagesInput').value) || 0,
      minutes,
      rating: Number(document.getElementById('bookRatingInput').value) || 5,
      status: currentInputCat === 'el' ? 'done' : document.getElementById('bookStatusInput').value,
      memo: document.getElementById('bookMemoInput').value.trim(),
      cover: document.getElementById('bookCoverInput').value,
      isbn: document.getElementById('bookIsbnInput').value,
      createdAt: String(Date.now())
    };

    state.records.push(rec);
    saveState();
    SoundFX.playSuccessDiriring();

    // Reset fields except date
    document.getElementById('bookTitleInput').value = '';
    document.getElementById('bookAuthorInput').value = '';
    document.getElementById('bookPagesInput').value = '';
    document.getElementById('listenMinutesInput').value = '';
    document.getElementById('bookMemoInput').value = '';
    document.getElementById('bookCoverInput').value = '';
    document.getElementById('bookIsbnInput').value = '';
    document.getElementById('linkedLoanIdInput').value = '';
    updateBookPreviewStrip(null);

    renderAll();
    showToast('독서/듣기 기록이 저장되었습니다! 🎵');
  });

  // Clear preview
  document.getElementById('btnClearPreview').addEventListener('click', () => {
    document.getElementById('bookTitleInput').value = '';
    document.getElementById('bookAuthorInput').value = '';
    document.getElementById('bookPagesInput').value = '';
    document.getElementById('bookCoverInput').value = '';
    document.getElementById('bookIsbnInput').value = '';
    updateBookPreviewStrip(null);
  });

  // Save Study Record
  document.getElementById('studyRecordForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const minutes = Number(document.getElementById('studyMinutesInput').value) || 0;
    if (minutes <= 0) {
      alert('학습 시간을 선택하거나 입력해 주세요.');
      return;
    }
    const memo = document.getElementById('studyMemoInput').value.trim();
    const rec = {
      id: 'st_' + Date.now(),
      profileId: state.activeProfileId,
      cat: 'study',
      subject: selectedStudySubject,
      date: document.getElementById('studyDateInput').value || todayStr(),
      title: memo || `${selectedStudySubject} 학습`,
      minutes,
      memo: '',
      createdAt: String(Date.now())
    };
    state.records.push(rec);
    saveState();
    SoundFX.playSuccessDiriring();

    document.getElementById('studyMinutesInput').value = '';
    document.getElementById('studyMemoInput').value = '';
    renderAll();
    showToast(`${selectedStudySubject} ${minutes}분 학습이 기록되었습니다! 🎵`);
  });

  // Barcode Scanner triggers (Input & Library - BOTH use the unified 2-stage audio scanner)
  document.getElementById('btnScanBook').addEventListener('click', () => openScannerModal('book'));
  document.getElementById('btnScanLoan').addEventListener('click', () => openScannerModal('loan'));
  document.getElementById('btnCloseScanner').addEventListener('click', () => closeScannerModal());

  document.getElementById('btnLookupManualIsbn').addEventListener('click', async () => {
    const val = document.getElementById('manualIsbnInput').value.trim();
    if (!val) return;
    SoundFX.playScanBeep();
    await closeScannerModal();
    await handleDetectedIsbn(val);
  });

  // Book Search Modal triggers (Input & Library)
  let searchModalTarget = 'book';
  document.getElementById('btnOpenBookSearch').addEventListener('click', () => {
    searchModalTarget = 'book';
    document.getElementById('bookSearchQuery').value = document.getElementById('bookTitleInput').value;
    document.getElementById('bookSearchResults').innerHTML = '';
    document.getElementById('bookSearchModal').classList.add('open');
    document.getElementById('bookSearchQuery').focus();
  });
  document.getElementById('btnSearchLoanBook').addEventListener('click', () => {
    searchModalTarget = 'loan';
    document.getElementById('bookSearchQuery').value = document.getElementById('loanTitleInput').value;
    document.getElementById('bookSearchResults').innerHTML = '';
    document.getElementById('bookSearchModal').classList.add('open');
    document.getElementById('bookSearchQuery').focus();
  });
  document.getElementById('btnCloseBookSearch').addEventListener('click', () => {
    document.getElementById('bookSearchModal').classList.remove('open');
  });

  async function runBookSearch() {
    const q = document.getElementById('bookSearchQuery').value.trim();
    if (!q) return;
    const box = document.getElementById('bookSearchResults');
    box.innerHTML = `<div class="empty-state">도서 정보를 검색하는 중입니다...</div>`;
    const items = await searchBooksByQuery(q);
    if (items.length === 0) {
      box.innerHTML = `<div class="empty-state">검색 결과가 없습니다. 직접 제목을 입력해 주세요.</div>`;
      return;
    }
    box.innerHTML = '';
    items.forEach((b) => {
      const row = document.createElement('div');
      row.className = 'record-item';
      row.style.cursor = 'pointer';
      row.innerHTML = `
        <img src="${escapeAttr(b.cover || './icons/icon-192.png')}" class="book-cover-thumb" alt="표지" />
        <div class="record-body">
          <div class="record-title">${escapeHtml(b.title)}</div>
          <div class="record-sub">${escapeHtml(b.author || '저자 미상')} ${b.pages ? `· ${b.pages}쪽` : ''}</div>
        </div>
        <button type="button" class="btn btn-primary btn-sm">선택</button>
      `;
      row.addEventListener('click', () => {
        applyBookSelection(b, searchModalTarget);
        SoundFX.playSuccessDiriring();
        document.getElementById('bookSearchModal').classList.remove('open');
        showToast(`'${b.title}' 선택 완료!`);
      });
      box.appendChild(row);
    });
  }

  document.getElementById('btnExecBookSearch').addEventListener('click', runBookSearch);
  document.getElementById('bookSearchQuery').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runBookSearch();
    }
  });

  // Load In-progress / Loaned book modal
  document.getElementById('btnLoadInProgress').addEventListener('click', openLoadBookModal);
  document.getElementById('btnCloseLoadBook').addEventListener('click', () => {
    document.getElementById('loadBookModal').classList.remove('open');
  });

  // Challenge Modal
  document.getElementById('btnEditChallenge').addEventListener('click', () => {
    const key = `${state.activeProfileId}_${currentInputCat}`;
    const existing = state.challenges[key] || {
      start: todayStr(),
      end: addDaysStr(todayStr(), 60),
      type: 'books',
      target: 30
    };
    document.getElementById('chalStartInput').value = existing.start;
    document.getElementById('chalEndInput').value = existing.end;
    document.getElementById('chalTypeInput').value = existing.type;
    document.getElementById('chalTargetInput').value = existing.target;
    document.getElementById('challengeModal').classList.add('open');
  });
  document.getElementById('btnCloseChallengeModal').addEventListener('click', () => {
    document.getElementById('challengeModal').classList.remove('open');
  });
  document.getElementById('challengeSetupForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const key = `${state.activeProfileId}_${currentInputCat}`;
    state.challenges[key] = {
      start: document.getElementById('chalStartInput').value,
      end: document.getElementById('chalEndInput').value,
      type: document.getElementById('chalTypeInput').value,
      target: Number(document.getElementById('chalTargetInput').value) || 30
    };
    saveState();
    document.getElementById('challengeModal').classList.remove('open');
    renderChallengeBanner();
    SoundFX.playSuccessDiriring();
    showToast('도전 목표가 설정되었습니다!');
  });

  // Calendar Month navigation
  document.getElementById('btnPrevMonth').addEventListener('click', () => {
    calMonth--;
    if (calMonth < 0) {
      calMonth = 11;
      calYear--;
    }
    renderStats();
  });
  document.getElementById('btnNextMonth').addEventListener('click', () => {
    calMonth++;
    if (calMonth > 11) {
      calMonth = 0;
      calYear++;
    }
    renderStats();
  });

  // Portfolio Filters & Search
  document.querySelectorAll('#portfolioFilterBar .subtab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentPortfolioFilter = btn.dataset.pfilter;
      document.querySelectorAll('#portfolioFilterBar .subtab-btn').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
      renderPortfolio();
    });
  });
  document.getElementById('portfolioSearchInput').addEventListener('input', renderPortfolio);

  // Library Loan Period change -> auto update due date
  document.getElementById('loanPeriodSelect').addEventListener('change', (e) => {
    document.getElementById('loanDueDateInput').value = addDaysStr(todayStr(), Number(e.target.value));
  });

  // Add Library Loan
  document.getElementById('loanForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const lib = document.getElementById('loanLibraryInput').value.trim();
    const title = document.getElementById('loanTitleInput').value.trim();
    if (!lib || !title) return;

    if (!state.libraries.includes(lib)) {
      state.libraries.push(lib);
    }

    state.loans.push({
      id: 'loan_' + Date.now(),
      profileId: state.activeProfileId,
      library: lib,
      title,
      callNum: document.getElementById('loanCallNumInput').value.trim(),
      loanDate: todayStr(),
      dueDate: document.getElementById('loanDueDateInput').value || addDaysStr(todayStr(), 14),
      returned: false,
      cover: document.getElementById('loanCoverInput').value,
      isbn: document.getElementById('loanIsbnInput').value,
      pages: document.getElementById('loanPagesInput').value
    });

    saveState();
    SoundFX.playSuccessDiriring();

    document.getElementById('loanTitleInput').value = '';
    document.getElementById('loanCallNumInput').value = '';
    document.getElementById('loanCoverInput').value = '';
    document.getElementById('loanIsbnInput').value = '';
    document.getElementById('loanPagesInput').value = '';
    renderLibrary();
    showToast('대출 도서가 등록되었습니다! 🎵');
  });

  // Batch Calendar Alarm for all active loans
  document.getElementById('btnBatchCalendarAlarm').addEventListener('click', () => {
    const active = state.loans.filter((l) => l.profileId === state.activeProfileId && !l.returned);
    if (active.length === 0) {
      showToast('대출 중인 도서가 없습니다.');
      return;
    }
    const ics = buildIcsContent(active);
    triggerIcsDownload(ics, `다독다독_반납전날알림_${active.length}권.ics`);
    showToast('캘린더 일정 창이 뜨면 [모두 추가]를 눌러주세요!');
  });

  document.getElementById('btnClearReturned').addEventListener('click', () => {
    if (!confirm('반납 완료된 목록을 비울까요?')) return;
    state.loans = state.loans.filter((l) => !(l.profileId === state.activeProfileId && l.returned));
    saveState();
    renderLibrary();
  });

  // Sound toggle & Settings Modal
  document.getElementById('btnToggleSound').addEventListener('click', () => {
    state.soundEnabled = !SoundFX.enabled;
    SoundFX.enabled = state.soundEnabled;
    saveState();
    renderProfiles();
    if (SoundFX.enabled) SoundFX.playScanBeep();
    showToast(SoundFX.enabled ? '효과음이 켜졌습니다 🔊' : '효과음이 꺼졌습니다 🔇');
  });

  document.getElementById('btnOpenSettings').addEventListener('click', openSettingsModal);
  document.getElementById('btnCloseSettings').addEventListener('click', () => {
    document.getElementById('settingsModal').classList.remove('open');
  });

  document.getElementById('btnAddProfile').addEventListener('click', () => {
    const inp = document.getElementById('newProfileNameInput');
    const name = inp.value.trim();
    if (!name) return;
    const newId = 'p_' + Date.now();
    state.profiles.push({ id: newId, name });
    state.activeProfileId = newId;
    inp.value = '';
    saveState();
    renderSettingsProfiles();
    renderAll();
    showToast(`'${name}' 프로필이 추가되었습니다.`);
  });

  document.getElementById('btnExportCsv').addEventListener('click', exportCsv);
  document.getElementById('btnExportJson').addEventListener('click', exportJson);
  document.getElementById('inputImportJson').addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) {
      importJsonFile(e.target.files[0]);
      e.target.value = '';
    }
  });

  // Sound test buttons & Full Clean Reset button
  document.getElementById('btnTestBeep').addEventListener('click', () => {
    SoundFX.enabled = true;
    SoundFX.playScanBeep();
  });
  document.getElementById('btnTestDiriring').addEventListener('click', () => {
    SoundFX.enabled = true;
    SoundFX.playSuccessDiriring();
  });

  document.getElementById('btnResetAllData').addEventListener('click', () => {
    if (!confirm('이 기기에 테스트로 입력한 모든 독서·학습·도서관 기록을 처음 상태로 깨끗이 지울까요?')) return;
    localStorage.removeItem(STORAGE_KEY);
    state = createDefaultState();
    saveState();
    renderAll();
    document.getElementById('settingsModal').classList.remove('open');
    showToast('모든 데이터가 초기 상태로 깨끗이 비워졌습니다! ✨');
  });

  // Register Service Worker for PWA
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  renderAll();
});