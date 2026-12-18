/* ============================================================
 * 古诗背诵工作台 · 应用逻辑
 * 纯原生 JS，数据存本机 localStorage，不联网、不上传
 * ============================================================ */
(function () {
  'use strict';

  /* ---------------- 基础工具 ---------------- */
  const $ = (s, r) => (r || document).querySelector(s);
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const todayStr = () => ymd(new Date());
  function parseYmd(s) { const a = String(s).split('-').map(Number); return new Date(a[0], a[1] - 1, a[2]); }
  function addDays(s, n) { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); }
  function dayDiff(a, b) { return Math.round((parseYmd(b) - parseYmd(a)) / 86400000); }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
  const pick = a => a[randInt(0, a.length - 1)];
  function shuffle(a) { const x = a.slice(); for (let i = x.length - 1; i > 0; i--) { const j = randInt(0, i); [x[i], x[j]] = [x[j], x[i]]; } return x; }
  function sample(a, n) { return shuffle(a).slice(0, n); }

  // file:// 下 localStorage 按完整 URL 分区，导航不能写 hash（否则进度会分裂）
  const IS_FILE = location.protocol === 'file:';
  function setHash(v) { if (!IS_FILE) { try { location.hash = v; } catch (e) {} } }



  const INTERVALS = [1, 2, 4, 7, 15, 30, 60];
  const STATUS = {
    new: { label: '未学', cls: 'idle' },
    learning: { label: '在学', cls: 'learning' },
    review: { label: '待复习', cls: 'review' },
    mastered: { label: '已掌握', cls: 'mastered' }
  };
  const TYPE_LABEL = { new: '新学', preview: '预习', review: '复习', exam: '考级冲刺' };

  /* ---------------- 存储 ---------------- */
  const DB_KEY = 'gushi_workbench_v1';
  const PROFILE_KEY = 'gushi_profiles_v1';
  let memoryOnly = false;

  /* 多人使用：每个名字一套独立的 localStorage（key 后缀），切换时整体换 db */
  function dbKeyFor(id) { return id === 'default' ? DB_KEY : DB_KEY + '::' + id; }

  function loadProfiles() {
    try {
      const raw = localStorage.getItem(PROFILE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && Array.isArray(p.list) && p.list.length) {
          p.list = p.list.filter(x => x && x.id && x.name);
          if (!p.list.length) throw new Error('empty');
          if (!p.list.some(x => x.id === p.current)) p.current = p.list[0].id;
          return p;
        }
      }
    } catch (e) { /* 落到默认档案 */ }
    const fresh = { current: 'default', list: [{ id: 'default', name: '我', created: todayStr(), last: todayStr() }] };
    saveProfiles(fresh);
    return fresh;
  }
  function saveProfiles(p) {
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch (e) {}
  }

  let profiles = loadProfiles();
  function curProfile() { return profiles.list.find(x => x.id === profiles.current) || profiles.list[0]; }
  function curName() { return curProfile().name; }

  function defaultDB() {
    const cat = JSON.parse(JSON.stringify(window.DEFAULT_CATALOG));
    return {
      v: 1,
      catalog: cat,
      catalogSource: 'default',
      progress: {},
      orphans: {},
      plans: {},
      settings: {
        mode: 'daily',
        currentLevel: cat.levels[0].id,
        examLevel: cat.levels[0].id,
        dailyTotal: 6,
        reviewRatio: 0.34,
        previewRatio: 0.16,
        previewEveryDays: 3,
        remindOn: true,
        remindTime: '19:00',
        examDate: '',
        fontScale: 1.12,
        startDate: todayStr(),
        autoBackup: true,
        lastExport: ''
      },
      stats: { quiz: { n: 0, ok: 0 }, exams: [] },
      wrong: {},
      lastRemind: ''
    };
  }

  function loadDB() {
    try {
      const raw = localStorage.getItem(dbKeyFor(profiles.current));
      if (!raw) return defaultDB();
      const d = JSON.parse(raw);
      if (!d || !d.catalog || !d.catalog.levels) return defaultDB();
      d.settings = Object.assign(defaultDB().settings, d.settings || {});
      d.stats = Object.assign({ quiz: { n: 0, ok: 0 }, exams: [] }, d.stats || {});
      d.progress = d.progress || {};
      d.orphans = d.orphans || {};
      d.plans = d.plans || {};
      d.wrong = d.wrong || {};
      return d;
    } catch (e) {
      memoryOnly = true;
      return defaultDB();
    }
  }

  function save() {
    if (memoryOnly) return;
    try { localStorage.setItem(dbKeyFor(profiles.current), JSON.stringify(db)); }
    catch (e) { memoryOnly = true; toast('本地存储写入失败，本次修改仅在内存中', 'warn'); }
  }

  let db = loadDB();
  const ui = {
    view: 'today',
    level: 'all',
    state: 'all',
    q: '',
    recite: null,
    graph: null,
    quiz: null,
    mock: null,
    modal: null
  };

  /* ---------------- 自动备份（默认开启） ----------------
   * 存在本机浏览器里的独立键，每人一套，不写进主数据。
   * 只存进度/计划/设置/统计，不存 160 首目录，单份约 20-40KB，最多 7 份。
   * 每天首次打开自动留一份；清空、导入、换目录、删人前强制留一份。
   * ------------------------------------------------ */
  const BACKUP_KEY = 'gushi_backups_v1';
  const BACKUP_KEEP = 7;

  function backupKeyFor(id) { return BACKUP_KEY + '::' + (id || 'default'); }

  function readBackups(id) {
    try {
      const raw = localStorage.getItem(backupKeyFor(id || profiles.current));
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) { return []; }
  }

  function writeBackups(list, id) {
    try {
      localStorage.setItem(backupKeyFor(id || profiles.current), JSON.stringify(list.slice(-BACKUP_KEEP)));
    } catch (e) { /* 空间不够时不打断使用 */ }
  }

  // 只带最近 15 天的计划，避免快照随着日子无限变胖
  function recentPlans() {
    const out = {};
    const t = todayStr();
    Object.keys(db.plans || {}).forEach(d => {
      const back = dayDiff(d, t);
      if (back >= 0 && back <= 14) out[d] = db.plans[d];
    });
    return out;
  }

  function slimSnapshot(label) {
    return {
      at: Date.now(),
      day: todayStr(),
      label: label || '自动快照',
      mastered: flat().filter(isMastered).length,
      settings: db.settings,
      progress: db.progress,
      plans: recentPlans(),
      orphans: db.orphans,
      stats: db.stats,
      wrong: db.wrong
    };
  }

  function pushSnapshot(snap, id) {
    const list = readBackups(id);
    const last = list[list.length - 1];
    // 同一标签 20 秒内不重复记，避免连点两次生成两份
    if (last && last.at && Math.abs(Date.now() - last.at) < 20000 && last.label === snap.label) return;
    list.push(snap);
    writeBackups(list, id);
  }

  function autoSnapshot(label, force) {
    if (!db.settings.autoBackup) return;
    if (!Object.keys(db.progress || {}).length) return;   // 还一笔没记，不必留空档
    if (!force && readBackups().some(b => b && b.day === todayStr())) return;
    pushSnapshot(slimSnapshot(label), profiles.current);
  }

  // 给"另一个人"留档：删除使用者时，人已经不在了，只能从存储里读
  function snapshotRawProfile(id, label) {
    try {
      const raw = localStorage.getItem(dbKeyFor(id));
      if (!raw) return;
      const d = JSON.parse(raw);
      const pr = d.progress || {};
      let m = 0;
      Object.keys(pr).forEach(k => { if (pr[k] && pr[k].status === 'mastered') m++; });
      pushSnapshot({
        at: Date.now(), day: todayStr(), label: label,
        mastered: m,
        settings: d.settings || {},
        progress: pr,
        plans: d.plans || {},
        orphans: d.orphans || {},
        stats: d.stats || {}
      }, id);
    } catch (e) { /* 读不到就算了，不能因此拦住删除 */ }
  }

  function fmtStamp(ts) {
    const d = new Date(Number(ts) || Date.now());
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function restoreBackup(idx) {
    const list = readBackups();
    const b = list[idx];
    if (!b) { toast('这份快照已经找不到了', 'warn'); return; }
    if (!confirm('恢复到 ' + fmtStamp(b.at) + '「' + b.label + '」的快照？\n当前的进度会先自动留一份，恢复后不满意还能退回来。')) return;
    pushSnapshot(slimSnapshot('恢复前快照'), profiles.current);
    db.progress = b.progress || {};
    db.plans = b.plans || {};
    db.orphans = b.orphans || {};
    db.wrong = b.wrong || {};
    db.settings = Object.assign(defaultDB().settings, b.settings || {});
    db.stats = Object.assign({ quiz: { n: 0, ok: 0 }, exams: [] }, b.stats || {});
    invalidateFlat();
    save();
    render();
    toast('已恢复到 ' + fmtStamp(b.at) + '，当时已掌握 ' + (b.mastered || 0) + ' 首', 'ok');
  }

  function snapshotNow() {
    pushSnapshot(slimSnapshot('手动快照'), profiles.current);
    render();
    toast('已留一份快照，可在「计划调整」里恢复', 'ok');
  }

  /* ---------------- 多人使用 ---------------- */
  const AVA_COLORS = ['#4d7c5a', '#3f6285', '#a9852f', '#8a5b8f', '#b03a2e', '#3f7c78'];
  function avaColor(name, fallback) {
    let h = 0;
    const s = String(name || '');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 99991;
    return h ? AVA_COLORS[h % AVA_COLORS.length] : (fallback || AVA_COLORS[0]);
  }

  // 当前档案直接读内存（一定最新）；其他档案只读存储里的快照
  function profileStat(id) {
    const blank = { mastered: 0, plan: 0, done: 0 };
    if (id === profiles.current) {
      let m = 0;
      flat().forEach(p => { if (isMastered(p)) m++; });
      const pl = db.plans[todayStr()] || [];
      return { mastered: m, plan: pl.length, done: pl.filter(t => t.done).length };
    }
    try {
      const raw = localStorage.getItem(dbKeyFor(id));
      if (!raw) return blank;
      const d = JSON.parse(raw);
      const pr = d.progress || {};
      let m = 0;
      Object.keys(pr).forEach(k => { if (pr[k] && pr[k].status === 'mastered') m++; });
      const pl = (d.plans || {})[todayStr()] || [];
      return { mastered: m, plan: pl.length, done: pl.filter(t => t.done).length };
    } catch (e) { return blank; }
  }

  function resetUIForSwitch() {
    stopAudio();
    ui.level = 'all'; ui.state = 'all'; ui.q = '';
    ui.recite = null; ui.quiz = null; ui.mock = null;
    ui.view = 'today';
    setHash('today');
    invalidateFlat();
  }

  function useProfile(id) {
    if (!profiles.list.some(x => x.id === id)) return false;
    if (id === profiles.current) return false;
    save();                                   // 先把当前这个人的改动落盘
    profiles.current = id;
    curProfile().last = todayStr();
    saveProfiles(profiles);
    db = loadDB();                            // 换成这个人的整套数据（没有就是全新）
    resetUIForSwitch();
    newQuiz();
    return true;
  }

  function addProfile(name) {
    const nm = String(name || '').trim().slice(0, 8) || ('同学' + (profiles.list.length + 1));
    const id = 'p' + Date.now().toString(36) + randInt(10, 99);
    save();                                   // 先保住上一个人的数据
    profiles.list.push({ id, name: nm, created: todayStr(), last: todayStr() });
    profiles.current = id;
    saveProfiles(profiles);
    db = loadDB();
    save();                                   // 新档案先落一份空进度
    resetUIForSwitch();
    newQuiz();
    return nm;
  }

  function renameProfile(id, name) {
    const p = profiles.list.find(x => x.id === id);
    if (!p) return;
    const nm = String(name || '').trim().slice(0, 8);
    if (!nm) return;
    p.name = nm;
    saveProfiles(profiles);
  }

  function deleteProfile(id) {
    if (profiles.list.length <= 1) { toast('至少要留一个使用者', 'warn'); return false; }
    const p = profiles.list.find(x => x.id === id);
    if (!p) return false;
    if (!confirm('删除「' + p.name + '」这个使用者？\nTA 的背诵进度和计划会一起清掉。系统会先留一份快照，但快照不跟着名字走。')) return false;
    snapshotRawProfile(id, '删除前快照');
    try { localStorage.removeItem(dbKeyFor(id)); } catch (e) {}
    profiles.list = profiles.list.filter(x => x.id !== id);
    if (profiles.current === id) {
      profiles.current = profiles.list[0].id;
      saveProfiles(profiles);
      db = loadDB();
      resetUIForSwitch();
      newQuiz();
    } else {
      saveProfiles(profiles);
    }
    return true;
  }

  /* ---------------- 朗读音频 ---------------- */
  // 音频优先：audio/index.js 里的预合成文件（朗读文本已按 pron.js 校音）
  // 没有文件（换了目录、或音频目录被删）时，退回系统语音读校音后的文本
  const AUDIO = { el: null, key: null, slow: false, ttsToken: 0 };

  function audioFile(key) {
    const idx = window.AUDIO_INDEX;
    if (!idx) return '';
    const v = idx[key];
    return typeof v === 'string' ? v : (v && v.f ? v.f : '');
  }
  function audioCount() {
    const idx = window.AUDIO_INDEX || {};
    let n = 0;
    flat().forEach(p => { if (audioFile(pkey(p))) n++; });
    return n;
  }

  function spkBtn(key, extra) {
    return '<button class="spk' + (extra ? ' ' + extra : '') + '" data-act="audio" data-audio-key="' + esc(key) + '" title="听一遍朗读（先念题目·朝代·作者，读音已校音）" aria-label="朗读">' +
      '<svg class="ic-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 5.6v12.8a.8.8 0 0 0 1.22.68l10-6.4a.8.8 0 0 0 0-1.36l-10-6.4A.8.8 0 0 0 8.5 5.6z"/></svg>' +
      '<svg class="ic-stop" viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1.6"/></svg>' +
      '</button>';
  }

  function ensureAudio() {
    if (AUDIO.el) return AUDIO.el;
    const el = new Audio();
    el.preload = 'auto';
    el.addEventListener('ended', function () { setPlayingKey(null); });
    el.addEventListener('error', function () {
      // 文件坏了或路径不对：改走系统语音，别让孩子以为没声音
      if (AUDIO.key) {
        const p = poemByKey(AUDIO.key);
        setPlayingKey(null);
        if (p) ttsPoem(p, { slow: AUDIO.slow });
      }
    });
    AUDIO.el = el;
    return el;
  }

  function setPlayingKey(k) {
    AUDIO.key = k;
    syncAudioButtons();
  }

  function syncAudioButtons() {
    const k = AUDIO.key;
    Array.prototype.forEach.call(document.querySelectorAll('[data-audio-key]'), function (b) {
      const on = b.dataset.audioKey === k;
      b.classList.toggle('playing', on);
      b.title = on ? '停止朗读' : '听一遍朗读（先念题目·朝代·作者，读音已校音）';
    });
  }

  function stopAudio() {
    AUDIO.ttsToken += 1;
    if (AUDIO.el) { try { AUDIO.el.pause(); AUDIO.el.currentTime = 0; } catch (e) {} }
    if (window.speechSynthesis) { try { speechSynthesis.cancel(); } catch (e) {} }
    setPlayingKey(null);
  }

  function zhVoice() {
    if (!window.speechSynthesis) return null;
    const vs = speechSynthesis.getVoices() || [];
    return vs.find(v => /^zh[-_]CN/i.test(v.lang)) ||
           vs.find(v => /^zh/i.test(v.lang)) || null;
  }

  function ttsPoem(p, opts) {
    if (!window.speechSynthesis) {
      toast('这台设备没有朗读语音，也没找到这首诗的音频文件', 'warn');
      return;
    }
    stopAudio();
    const token = AUDIO.ttsToken;
    // 兜底也用同一套文本：先念题目·朝代·作者，再念诗句
    const lines = (p.l || []).map(l => (window.PRON ? PRON.build(l) : l)).filter(Boolean);
    if (!lines.length) return;
    lines.unshift(metaLine(p));
    setPlayingKey(pkey(p));
    const synth = speechSynthesis;
    const v = zhVoice();
    let i = 0, spoke = false;
    // 看门狗：系统语音要是根本不发声（没装中文语音包等），别让按钮一直显示"正在播"
    setTimeout(function () {
      if (token === AUDIO.ttsToken && !spoke) setPlayingKey(null);
    }, 1500);
    (function next() {
      if (token !== AUDIO.ttsToken) return;
      if (i >= lines.length) { setPlayingKey(null); return; }
      const u = new SpeechSynthesisUtterance(lines[i++]);
      u.lang = 'zh-CN';
      u.rate = opts && opts.slow ? 0.7 : 0.85;
      u.pitch = 1;
      if (v) u.voice = v;
      u.onstart = function () { spoke = true; };
      u.onend = next;
      u.onerror = function () { if (token === AUDIO.ttsToken) setPlayingKey(null); };
      synth.speak(u);
    })();
  }

  function playPoem(key, opts) {
    opts = opts || {};
    const p = poemByKey(key);
    if (!p) return;
    // 再点同一个：停下来
    if (AUDIO.key === key && !opts.restart) { stopAudio(); return; }
    stopAudio();
    AUDIO.slow = !!opts.slow;
    const file = audioFile(key);
    if (!file) { ttsPoem(p, opts); return; }
    const el = ensureAudio();
    el.playbackRate = opts.slow ? 0.8 : 1;
    el.src = file;
    setPlayingKey(key);            // 先亮起来，别等解码
    const pr = el.play();
    if (pr && pr.then) {
      pr.catch(function () { setPlayingKey(null); ttsPoem(p, opts); });
    }
  }

  function pronChanges() {
    const out = [];
    flat().forEach(p => {
      const lines = p.l || [];
      const said = lines.map(l => (window.PRON ? PRON.build(l) : l));
      if (said.join('') !== lines.join('')) out.push({ p: p, lines: lines, said: said });
    });
    return out;
  }

  /* 标题 / 朝代 / 作者的校音改动（朗读开头会念这三样） */
  function pronMetaChanges() {
    if (!window.PRON || !PRON.buildMeta) return [];
    const out = [];
    flat().forEach(p => {
      const raw = [p.t, p.d, p.a].filter(Boolean);
      const said = [PRON.buildMeta(p.t), PRON.buildMeta(p.d || ''), PRON.buildMeta(p.a || '')].filter(Boolean);
      if (said.join('·') !== raw.join('·')) out.push({ p: p, raw: raw.join(' · '), said: said.join(' · ') });
    });
    return out;
  }

  function metaLine(p) {
    if (!window.PRON || !PRON.buildMeta) return [p.t, p.d, p.a].filter(Boolean).join('。');
    return PRON.buildMeta(p.t) + '。' + PRON.buildMeta(p.d || '') + '，' + PRON.buildMeta(p.a || '');
  }

  function openPronList() {
    const list = pronChanges();
    const metas = pronMetaChanges();
    const rows = list.map(item => {
      const pairs = item.lines.map((l, i) => item.said[i] !== l
        ? '<div class="pn-pair"><span class="pn-o">' + esc(l) + '</span><span class="pn-a">' + esc(item.said[i]) + '</span></div>'
        : '').join('');
      return '<div class="pn-row"><div class="pn-h">' + esc(item.p.no) + '《' + esc(item.p.t) + '》</div>' + pairs + '</div>';
    }).join('');
    const metaRows = metas.map(m =>
      '<div class="pn-row"><div class="pn-h">' + esc(m.p.no) + '《' + esc(m.p.t) + '》</div>' +
        '<div class="pn-pair"><span class="pn-o">' + esc(m.raw) + '</span><span class="pn-a">' + esc(m.said) + '</span></div></div>'
    ).join('');

    openModal(
      '<div class="modal-h"><h3>朗读校音表</h3><span class="spacer"></span><button class="x-btn" data-act="close">×</button></div>' +
      '<div class="modal-b">' +
        '<div class="hint">语音合成遇到多音字会"猜"，猜错就成了错读音。这里的做法是把易错字换成<b>同音字</b>再交给云端合成——听起来一模一样，但不会再读错。每首音频都会先念<b>题目、朝代、作者</b>，这三处同样做了校音。</div>' +
        (metaRows ? '<div class="pn-sec">标题 / 朝代 / 作者（' + metas.length + ' 首）</div><div class="pn-list">' + metaRows + '</div>' : '') +
        '<div class="pn-sec">诗句正文（' + list.length + ' 首）</div>' +
        '<div class="pn-list">' + (rows || '<div class="empty">没有需要校音的字</div>') + '</div>' +
        '<div class="hint" style="margin-top:12px">读音依据：统编教材与人教社《教师教学用书》（衰 shuāi、斜 xié、骑 qí、见 xiàn、景 jǐng、野 yě）。若你们教材或老师另有要求，改 <code>pron.js</code> 里的对照表再重新生成音频即可。</div>' +
      '</div>' +
      '<div class="modal-f"><button class="btn" data-act="close">关闭</button></div>',
      true
    );
  }

  function openProfilePicker() {    const rows = profiles.list.map(p => {
      const s = profileStat(p.id);
      const on = p.id === profiles.current;
      return '<div class="pf-row' + (on ? ' on' : '') + '">' +
        '<button class="pf-main" data-act="profile-use" data-id="' + p.id + '">' +
          '<span class="pf-ava" style="background:' + avaColor(p.name) + '">' + esc((p.name || '?').slice(0, 1)) + '</span>' +
          '<span class="pf-txt"><b>' + esc(p.name) + '</b>' +
            '<small>已掌握 ' + s.mastered + ' 首' + (s.plan ? ' · 今日 ' + s.done + '/' + s.plan + ' 项' : ' · 今天还没排任务') + '</small></span>' +
          (on ? '<span class="tag tag-mastered">正在用</span>' : '<span class="muted">点这里切换</span>') +
        '</button>' +
        '<button class="btn btn-xs" data-act="profile-rename" data-id="' + p.id + '">改名</button>' +
        '<button class="btn btn-xs" data-act="profile-del" data-id="' + p.id + '">删除</button>' +
      '</div>';
    }).join('');

    openModal(
      '<div class="modal-h"><h3>谁在背诗</h3><span class="spacer"></span><button class="x-btn" data-act="close">×</button></div>' +
      '<div class="modal-b">' +
        '<div class="hint">每个名字各有一套<b>完全独立</b>的背诵进度、每日计划和抽考成绩。换人只需点一下名字，不用退出登录，也不用等加载。</div>' +
        '<div class="pf-list">' + rows + '</div>' +
        '<div class="hint" style="margin-top:12px">新加一个名字后，会从零开始排计划；原来的进度不会被动到。</div>' +
      '</div>' +
      '<div class="modal-f"><button class="btn" data-act="profile-add">＋ 新建使用者</button>' +
        '<span class="spacer" style="flex:1"></span>' +
        '<button class="btn" data-act="close">关闭</button></div>'
    );
  }

  /* ---------------- 目录 ---------------- */
  function levels() { return db.catalog.levels; }
  function levelById(id) { return levels().find(l => l.id === id) || levels()[0]; }
  function levelIndex(id) { return levels().findIndex(l => l.id === id); }

  let flatCache = null, flatVer = null;
  function flat() {
    const ver = db.catalog.version + '|' + db.catalog.levels.length;
    if (flatCache && flatVer === ver) return flatCache;
    const out = [];
    db.catalog.levels.forEach((lv, li) => {
      (lv.poems || []).forEach(p => {
        out.push(Object.assign({}, p, {
          levelId: lv.id, levelName: lv.name, levelIndex: li, seg: lv.seg || ''
        }));
      });
    });
    flatCache = out; flatVer = ver;
    return out;
  }
  function invalidateFlat() { flatCache = null; }

  function norm(s) { return String(s == null ? '' : s).replace(/[（(][^）)]*[)）]/g, '').replace(/\s+/g, '').trim(); }
  function pkey(p) { return norm(p.t) + '@' + norm(p.a) + '@' + norm(p.q || ''); }
  function poemByKey(k) { return flat().find(p => pkey(p) === k); }
  function escAttr(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }
  function dispTitle(p) { return '《' + p.t + '》' + (p.q ? '（' + p.q + '）' : ''); }
  function linesOf(p) {
    if (p && Array.isArray(p.l) && p.l.length) return p.l;
    return ['（这首诗的原文还没补，可在「目录管理」里补上）'];
  }

  /* ---------------- 诗句拼音标注 ---------------- */
  // pinyin.js 里按「整句原文」存着与汉字一一对应的拼音（空格分隔）。
  // 找不到整句的（比如自己新加的诗）就原样返回，不报错、不错位。
  function pinyinOfLine(line) {
    const dict = window.POEM_PINYIN;
    if (!dict) return null;
    const s = dict[line];
    return s ? s.split(' ') : null;
  }
  function rubyLine(line) {
    const pys = pinyinOfLine(line);
    if (!pys) return esc(line);
    // 每个汉字（标点也占一格，拼音行留空）做成「上拼音、下汉字」的小单元，
    // 单元宽度取两者较大值，保证音节之间留白、一字一音、不压原文。
    let out = '', k = 0, first = true;
    for (let j = 0; j < line.length; j++) {
      const ch = line.charAt(j);
      if (/[\u3400-\u9fff]/.test(ch)) {
        const py = pys[k++] || '';
        out += '<span class="pz' + (first ? ' first' : '') + '">' +
          '<span class="py">' + esc(py) + '</span>' +
          '<span class="hz">' + esc(ch) + '</span></span>';
        first = false;
      } else {
        out += '<span class="pz pn"><span class="py"></span><span class="hz">' + esc(ch) + '</span></span>';
      }
    }
    return out;
  }

  /* ---------------- 读懂这一首 ---------------- */
  let _readIdx = null;
  function readingIndex() {
    if (_readIdx) return _readIdx;
    _readIdx = {};
    (window.POEM_READINGS || []).forEach(r => {
      _readIdx[pkey({ t: r.t, a: r.a, q: r.q || '' })] = r;
    });
    return _readIdx;
  }
  function readingOf(p) { return p ? (readingIndex()[pkey(p)] || null) : null; }
  function readingCount() {
    const idx = readingIndex();
    return flat().filter(p => idx[pkey(p)]).length;
  }

  /* ---------------- 进度 ---------------- */
  function prog(key) {
    if (!db.progress[key]) {
      db.progress[key] = { status: 'new', stage: 0, next: '', last: '', reps: 0, lapses: 0, hist: [] };
    }
    return db.progress[key];
  }
  function statusOf(p) {
    const s = db.progress[pkey(p)];
    return s ? s.status : 'new';
  }
  function isMastered(p) { return statusOf(p) === 'mastered'; }
  function isStarted(p) { return statusOf(p) !== 'new'; }

  function applyResult(key, res, opts) {
    const t = todayStr();

    // 抽考的范围可能包含还没学过的诗。题目抽到它、孩子答不出，
    // 只能说明「还没学」，不能当成「背过又忘了」：不记遗忘、不改状态、不排复习。
    // 这条判断放在 prog() 之前，避免顺手给没学过的诗留下一条空记录。
    if (opts && opts.quiz) {
      const cur = db.progress && db.progress[key];
      if (!cur || !cur.status || cur.status === 'new') return;
    }

    const p = prog(key);

    p.reps += 1;
    p.hist.push({ d: t, r: res });
    if (p.hist.length > 80) p.hist = p.hist.slice(-80);

    let stage = p.stage || 0;
    if (res === 'again') { stage = Math.max(0, stage - 1); p.lapses += 1; p.status = 'review'; }
    else if (res === 'hard') { p.status = stage >= 3 ? 'review' : 'learning'; }
    else if (res === 'good') { stage += 1; p.status = stage >= 3 ? 'mastered' : 'learning'; }
    else if (res === 'easy') { stage += 2; p.status = 'mastered'; }

    p.stage = clamp(stage, 0, INTERVALS.length);
    const base = p.stage === 0 ? 1 : INTERVALS[Math.min(p.stage - 1, INTERVALS.length - 1)];
    let gap = res === 'hard' ? Math.max(2, Math.round(base * 0.5)) : base;

    // 反复忘的诗不再按标准曲线走：忘满 3 次间隔打折，忘满 5 次压回最短
    const lm = p.lapses || 0;
    if (lm >= 3) gap = Math.max(1, Math.round(gap * (lm >= 5 ? 0.35 : 0.55)));

    p.next = addDays(t, gap);
    p.last = t;
    save();
  }

  function markMastered(key) {
    const p = prog(key);
    p.status = 'mastered';
    p.stage = Math.max(p.stage || 0, 3);
    p.last = todayStr();
    p.next = addDays(todayStr(), INTERVALS[Math.min(p.stage - 1, INTERVALS.length - 1)]);
    save();
  }
  function markReview(key) {
    const p = prog(key);
    p.status = 'review';
    p.stage = Math.max(0, (p.stage || 0) - 1);
    p.next = addDays(todayStr(), 1);
    save();
  }
  function markNew(key) {
    const p = prog(key);
    p.status = 'new'; p.stage = 0; p.next = ''; p.last = '';
    save();
  }

  /* ---------------- 统计 ---------------- */
  function levelStat(levelId) {
    const list = flat().filter(p => p.levelId === levelId);
    const s = { total: list.length, mastered: 0, learning: 0, review: 0, new: 0 };
    list.forEach(p => {
      const st = statusOf(p);
      if (st === 'mastered') s.mastered++;
      else if (st === 'review') s.review++;
      else if (st === 'learning') s.learning++;
      else s.new++;
    });
    return s;
  }
  function dueList(dateStr, pool) {
    const list = (pool || flat()).filter(p => {
      const s = db.progress[pkey(p)];
      return s && s.status !== 'new' && s.next && s.next <= dateStr;
    });
    return list.sort((a, b) => {
      const sa = db.progress[pkey(a)], sb = db.progress[pkey(b)];
      return String(sa.next).localeCompare(String(sb.next)) || (sb.stage || 0) - (sa.stage || 0);
    });
  }

  /* ---------------- 计划 ---------------- */
  function planScope() {
    const st = db.settings;
    if (st.mode === 'exam') return flat().filter(p => p.levelId === st.examLevel);
    return flat();
  }

  function buildPlanFor(dateStr, limit) {
    const st = db.settings;
    const pool = planScope();
    const cap = clamp(Number(st.dailyTotal) || 6, 1, 30);
    const total = (typeof limit === 'number') ? clamp(limit, 0, cap) : cap;
    const tasks = [];
    if (total <= 0) return tasks;
    const used = new Set();

    const push = (type, p) => {
      if (used.has(pkey(p))) return;
      used.add(pkey(p));
      tasks.push({
        id: dateStr + '-' + type + '-' + pkey(p),
        type, key: pkey(p), levelId: p.levelId, no: p.no, done: false, result: ''
      });
    };

    // 1. 到期复习
    const due = dueList(dateStr, pool);
    const rr = Number(st.reviewRatio);
    const ratio = isFinite(rr) ? clamp(rr, 0, 1) : 0.34;
    const reviewQuota = Math.min(due.length, Math.max(0, Math.round(total * ratio)));
    due.slice(0, reviewQuota).forEach(p => push('review', p));

    // 2. 后续级别预习（仅日常模式，按频率）
    let previewQuota = 0;
    if (st.mode !== 'exam') {
      const idx = Math.max(0, dayDiff(st.startDate || todayStr(), dateStr));
      const every = Math.max(1, Number(st.previewEveryDays) || 3);
      const pr = Number(st.previewRatio);
      const pRatio = isFinite(pr) ? clamp(pr, 0, 1) : 0.16;
      if (idx % every === 0) previewQuota = Math.max(0, Math.round(total * pRatio));
    }
    if (previewQuota > 0) {
      const curIdx = levelIndex(st.currentLevel);
      const pre = pool.filter(p => p.levelIndex > curIdx && !isStarted(p)).slice(0, previewQuota);
      pre.forEach(p => push('preview', p));
    }

    // 3. 当前级别新学：只排「还没学过」的诗，按序号往下走
    //    （以前把在学 / 到期的诗也塞进这里，换个「新学」标签又排回来，
    //     所以每天重排完还是昨天那几首）
    const curIdx = levelIndex(st.mode === 'exam' ? st.examLevel : st.currentLevel);
    const cand = pool.filter(p => p.levelIndex === curIdx && statusOf(p) === 'new');
    cand.sort((a, b) => (a.no || 0) - (b.no || 0));
    let need = total - tasks.length;
    cand.slice(0, Math.max(0, need)).forEach(p => push('new', p));

    // 4. 容量还有空：先把没排上的到期复习补进来（仍算复习，不冒充新学）
    if (tasks.length < total) {
      due.filter(p => !used.has(pkey(p))).slice(0, total - tasks.length).forEach(p => push('review', p));
    }
    // 4b. 再不够，从已掌握里抽几首巩固
    if (tasks.length < total) {
      const mastered = pool.filter(p => statusOf(p) === 'mastered' && !used.has(pkey(p)));
      sample(mastered, total - tasks.length).forEach(p => push('review', p));
    }
    // 顺序：先复习热身，再学新的，预习放最后
    const ORDER = { review: 0, new: 1, preview: 2, exam: 1 };
    tasks.sort((a, b) => (ORDER[a.type] || 0) - (ORDER[b.type] || 0));
    return tasks;
  }

  function ensurePlan(dateStr, force) {
    const old = db.plans[dateStr];
    if (old && old.length && !force) return old;
    // 已完成的照原样留住，剩下的名额重新排（不超过每日总量）
    const done = (old || []).filter(t => t.done);
    const doneKeys = new Set(done.map(t => t.key));
    const cap = clamp(Number(db.settings.dailyTotal) || 6, 1, 30);
    const fresh = buildPlanFor(dateStr, Math.max(0, cap - done.length)).filter(t => !doneKeys.has(t.key));
    db.plans[dateStr] = done.concat(fresh);
    save();
    return db.plans[dateStr];
  }

  function completeTask(taskId, result) {
    const dateStr = todayStr();
    const list = ensurePlan(dateStr);
    const t = list.find(x => x.id === taskId);
    if (!t) return;
    if (t.done) {
      if (t.prev) {
        if (t.prev.progress) db.progress[t.key] = t.prev.progress;
        else delete db.progress[t.key];
        delete t.prev;
      }
      t.done = false; t.result = '';
      save(); render(); return;
    }
    t.done = true;
    t.result = result || 'good';
    t.prev = { progress: db.progress[t.key] ? JSON.parse(JSON.stringify(db.progress[t.key])) : null };
    applyResult(t.key, result || 'good');
    save();
    render();
  }

  /* ---------------- 渲染：框架 ---------------- */
  const NAV = [
    { id: 'today', label: '今日计划', short: '今日', ico: '今' },
    { id: 'library', label: '诗库 · 背诵', short: '诗库', ico: '诗' },
    { id: 'graph', label: '关系图谱', short: '图谱', ico: '图' },
    { id: 'quiz', label: '抽考 · 检测', short: '抽考', ico: '考' },
    { id: 'history', label: '学习记录', short: '记录', ico: '记' },
    { id: 'plan', label: '计划调整', short: '计划', ico: '计' },
    { id: 'catalog', label: '目录管理', short: '目录', ico: '目' }
  ];

  function render() {
    const st = db.settings;
    const fs = Number(st.fontScale) || 1.12;
    document.documentElement.style.setProperty('--fs', String(fs));
    Array.from(document.querySelectorAll('.fs-row button')).forEach(b => {
      b.classList.toggle('on', Math.abs(Number(b.dataset.v) - fs) < 0.01);
    });
    $('#brandSub').textContent = db.catalog.levels.length + ' 级 · ' + flat().length + ' 首';

    // 多使用者：左侧「谁在背」小卡
    const cp = curProfile();
    const ava = $('#whoAva');
    if (ava) {
      ava.textContent = (cp.name || '我').slice(0, 1);
      ava.style.background = avaColor(cp.name);
      $('#whoName').textContent = cp.name;
      let m = 0;
      flat().forEach(p => { if (isMastered(p)) m++; });
      $('#whoMeta').textContent = '已掌握 ' + m + ' 首';
      $('#who').title = '当前：' + cp.name + '，点一下换人或新建';
    }

    $('#nav').innerHTML = NAV.map(n =>
      '<button class="nav-item' + (ui.view === n.id ? ' active' : '') + '" data-act="nav" data-view="' + n.id + '">' +
      '<span class="ni-ico">' + n.ico + '</span>' +
      '<span class="nav-full">' + n.label + '</span>' +
      '<span class="nav-short">' + (n.short || n.label) + '</span></button>'
    ).join('');

    $('#btnDaily').className = st.mode === 'daily' ? 'on' : '';
    $('#btnExam').className = st.mode === 'exam' ? 'on' : '';
    $('#sideHint').innerHTML = st.mode === 'exam'
      ? '考级模式：只看「' + levelById(st.examLevel).name + '」<button class="side-link" data-act="pick-exam-level">换级别</button>'
      : '日常模式：' + levelById(st.currentLevel).name + ' 为主';

    const due = dueList(todayStr(), planScope()).length;
    const viewEl = $('#view');
    if (viewEl) viewEl.className = 'view' + (ui.view === 'graph' ? ' graph-view' : '');
    if (ui.view === 'today') $('#topbar').innerHTML = topToday();
    else if (ui.view === 'library') $('#topbar').innerHTML = topLibrary();
    else if (ui.view === 'graph') $('#topbar').innerHTML = topGraph();
    else if (ui.view === 'quiz') $('#topbar').innerHTML = topQuiz();
    else if (ui.view === 'history') $('#topbar').innerHTML = topHistory();
    else if (ui.view === 'plan') $('#topbar').innerHTML = topPlan();
    else $('#topbar').innerHTML = topCatalog();

    renderReminder(due);

    if (ui.view === 'today') renderToday();
    else if (ui.view === 'library') renderLibrary();
    else if (ui.view === 'graph') renderGraph();
    else if (ui.view === 'quiz') renderQuiz();
    else if (ui.view === 'history') renderHistory();
    else if (ui.view === 'plan') renderPlan();
    else renderCatalog();
    syncAudioButtons();
  }

  function topTitle(t, sub) {
    return '<div><h2>' + t + '</h2><div class="sub">' + sub + '</div></div><div class="spacer"></div>';
  }
  function topToday() {
    const st = db.settings;
    const d = new Date();
    const week = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    const lv = st.mode === 'exam' ? levelById(st.examLevel) : levelById(st.currentLevel);
    return topTitle('今日计划',
      (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日 · 周' + week + ' · ' +
      (st.mode === 'exam' ? '考级模式' : '日常模式') + ' · ' + lv.name
    ) + (st.mode === 'exam'
      ? '<button class="pill red" data-act="pick-exam-level">仅考 ' + lv.name + ' · 换级别</button>'
      : '<span class="pill jade">主攻 ' + lv.name + '</span>');
  }
  function topLibrary() {
    const lv = db.settings.mode === 'exam' ? levelById(db.settings.examLevel) : null;
    return topTitle('诗库 · 背诵', lv ? '考级模式锁定「' + lv.name + '」，点上面其他级别可直接换' : '按级别浏览，点开即可遮罩背诵')
      + '<span class="pill">' + flat().length + ' 首</span>';
  }
  function topGraph() {
    return topTitle('关系图谱', '以作者为中心 · 左侧看作品与人物交游，点节点看右侧详情')
      + '<span class="pill">' + graphAuthors().length + ' 组 · ' + flat().length + ' 首</span>';
  }
  function topQuiz() {
    return topTitle('抽考 · 检测', '随机抽句认诗 / 找开头 / 接下句，答错进复习（只算背过的诗）')
      + '<span class="pill">正确率 ' + quizRate() + '</span>';
  }
  function topPlan() {
    return topTitle('计划调整', '每日节奏、复习占比、考级倒计时，改完立即生效');
  }
  function topHistory() {
    return topTitle('学习记录', curName() + ' · 全部本地记录')
      + '<span class="pill">' + profiles.list.length + ' 人</span>';
  }

  function topCatalog() {
    return topTitle('目录管理', db.catalog.name + ' · ' + flat().length + ' 首')
      + '<span class="pill">' + (db.catalogSource === 'default' ? '内置目录' : '已导入') + '</span>';
  }

  function quizRate() {
    const q = db.stats.quiz;
    return q.n ? Math.round(q.ok / q.n * 100) + '%' : '—';
  }

  function renderReminder(due) {
    const el = $('#reminder');
    const st = db.settings;
    const plan = db.plans[todayStr()] || [];
    const left = plan.filter(t => !t.done).length;
    const items = [];
    if (due > 0) items.push('<b>今天有 ' + due + ' 首要复习</b>');
    if (plan.length && left > 0) items.push('今日计划还剩 ' + left + ' 项');
    if (st.mode === 'exam' && st.examDate) {
      const dd = dayDiff(todayStr(), st.examDate);
      if (dd >= 0) items.push('距考级 ' + dd + ' 天');
    }
    // 本机快照挡不住"清缓存"，所以只提示导出，不自动弹下载
    const lastEx = st.lastExport || '';
    const gapExport = lastEx ? dayDiff(lastEx, todayStr()) : 99;
    const needExport = gapExport >= 7;
    if (needExport) items.push(lastEx ? '<b>已 ' + gapExport + ' 天没导出备份</b>' : '<b>还没有导出过备份</b>');
    if (!items.length) { el.className = 'reminder'; el.innerHTML = ''; return; }
    el.className = 'reminder show';
    el.innerHTML = items.join('<span class="muted">·</span>') +
      '<span class="spacer"></span>' +
      (needExport ? '<button class="btn btn-sm" data-act="' + (profiles.list.length > 1 ? 'export-family' : 'export') + '">' + (profiles.list.length > 1 ? '导出全家记录' : '导出备份') + '</button>' : '') +
      '<button class="btn btn-sm" data-act="regen">按今天重排</button>';
  }

  /* ---------------- 渲染：今日 ---------------- */
  function autoMergeLeftover() {
    const t = todayStr();
    if (db.lastMerge === t) return db.lastMergeN || 0;
    db.lastMerge = t;
    let moved = 0;
    Object.keys(db.plans || {}).forEach(d => {
      if (d >= t || dayDiff(d, t) > 7) return;
      const old = db.plans[d] || [];
      const left = old.filter(x => !x.done);
      if (!left.length) return;
      const today = ensurePlan(t);
      const have = new Set(today.map(x => x.key + '|' + x.type));
      left.forEach(x => {
        if (have.has(x.key + '|' + x.type)) return;
        have.add(x.key + '|' + x.type);
        today.push(Object.assign({}, x, { id: t + '-' + x.type + '-' + x.key }));
        moved += 1;
      });
      db.plans[d] = old.filter(x => x.done);
    });
    db.lastMergeN = moved;
    save();
    return moved;
  }

  function renderToday() {
    const st = db.settings;
    const mergedN = autoMergeLeftover();
    const plan = ensurePlan(todayStr());
    const done = plan.filter(t => t.done).length;
    const lvId = st.mode === 'exam' ? st.examLevel : st.currentLevel;
    const lv = levelById(lvId);
    const s = levelStat(lvId);
    const pct = s.total ? Math.round(s.mastered / s.total * 100) : 0;
    const nxLevel = (st.mode !== 'exam' && s.total && s.mastered === s.total) ? levels()[levelIndex(lvId) + 1] : null;

    const hero =
      '<div class="grid hero">' +
        '<div class="card hero-main">' +
          '<div class="kicker">' + (st.mode === 'exam' ? '考级冲刺' : '今日任务') + '</div>' +
          '<h3>' + (plan.length ? (done === plan.length ? '今天的都做完了' : '今天还有 ' + (plan.length - done) + ' 项') : '今天没有安排') + '</h3>' +
          '<div class="verse">' + (plan.length ? '按顺序来，每首两三分钟' : '去「计划调整」里看看设置') + '</div>' +
          '<div class="divider"></div>' +
          '<div class="row"><span class="muted">' + lv.name + '进度</span><span class="spacer"></span>' +
            '<span class="muted">已掌握 ' + s.mastered + ' / ' + s.total + '</span></div>' +
          '<div class="bar jade" style="margin-top:6px"><i style="width:' + pct + '%"></i></div>' +
          (nxLevel ? '<div class="up-row"><span class="muted">' + lv.name + '已全部掌握</span>' +
            '<button class="btn btn-sm btn-jade" data-act="level-up">升到 ' + nxLevel.name + '</button></div>' : '') +
        '</div>' +
        '<div class="card" style="display:flex;align-items:center;gap:16px">' +
          '<div class="progress-ring" style="--p:' + (plan.length ? Math.round(done / plan.length * 100) : 0) + '">' +
            '<span>' + done + '/' + plan.length + '<small>今日完成</small></span>' +
          '</div>' +
          '<div style="flex:1">' +
            '<div class="muted">待复习 ' + s.review + ' 首</div>' +
            '<div class="muted" style="margin-top:4px">在学 ' + s.learning + ' 首</div>' +
            '<div class="muted" style="margin-top:4px">未学 ' + s.new + ' 首</div>' +
            '<button class="btn btn-sm" style="margin-top:10px" data-act="goto" data-view="library">去诗库</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    let list = '';
    if (!plan.length) {
      list = '<div class="empty"><div class="big">今日无任务</div>把每日首数调大一点，或确认当前级别还有没背完的诗。</div>';
    } else {
      list = plan.map((t, i) => {
        const p = poemByKey(t.key);
        if (!p) return '<div class="task"><div class="t-no">' + (i + 1) + '</div><div class="t-body"><div class="t-title">这首诗已不在目录中</div></div></div>';
        const stt = statusOf(p);
        return '<div class="task' + (t.done ? ' done' : '') + '">' +
          '<div class="t-no">' + (i + 1) + '</div>' +
          '<div class="t-body">' +
            '<div class="t-title">' + esc(dispTitle(p)) +
              '<span class="tag tag-' + t.type + '">' + TYPE_LABEL[t.type] + '</span>' +
              (t.done ? '<span class="tag tag-mastered">已完成</span>' : '') +
            '</div>' +
            '<div class="t-meta"><span>' + esc(p.a) + ' · ' + esc(p.d) + '</span><span>' + esc(p.levelName) + '</span>' +
              '<span>' + (p.l && p.l[0] ? esc(p.l[0]) : '') + '</span>' +
              (stt === 'mastered' || stt === 'review' ? '<span>' + STATUS[stt].label + '</span>' : '') +
            '</div>' +
          '</div>' +
          '<div class="t-act">' +
            spkBtn(t.key) +
            '<button class="btn btn-sm btn-primary" data-act="recite" data-key="' + esc(t.key) + '" data-task="' + esc(t.id) + '">开始背</button>' +
            '<button class="btn btn-sm" data-act="task-done" data-task="' + esc(t.id) + '">' + (t.done ? '撤销' : '标记完成') + '</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }

    $('#view').innerHTML = hero +
      '<div class="card"><div class="card-h"><h3>任务清单</h3><span class="spacer"></span>' +
        (mergedN ? '<span class="muted">已把之前未完成 ' + mergedN + ' 项并入今天 ·</span>' : '') +
        '<span class="muted">' + (st.mode === 'exam' ? '考级模式只排本级别' : '新学 + 预习 + 复习') + '</span></div>' +
        '<div class="task-list">' + list + '</div>' +
      '</div>';
  }

  /* ---------------- 渲染：诗库 ---------------- */
  function filteredPoems() {
    const st = db.settings;
    let list = flat();
    if (st.mode === 'exam') list = list.filter(p => p.levelId === st.examLevel);
    else if (ui.level !== 'all') list = list.filter(p => p.levelId === ui.level);
    if (ui.state !== 'all') list = list.filter(p => statusOf(p) === ui.state);
    if (ui.q.trim()) {
      const k = ui.q.trim();
      list = list.filter(p => (p.t + p.a + (p.q || '')).indexOf(k) >= 0 || (p.l || []).join('').indexOf(k) >= 0);
    }
    return list;
  }

  function renderLibrary() {
    const st = db.settings;
    const tabs = levels().map(lv => {
      const s = levelStat(lv.id);
      const on = (st.mode === 'exam' ? st.examLevel : ui.level) === lv.id;
      const other = st.mode === 'exam' && lv.id !== st.examLevel;
      return '<button class="level-tab' + (on ? ' on' : '') + (other ? ' dim' : '') + '" data-act="level" data-level="' + lv.id + '"' +
        ' title="' + (other ? '点了会把考级目标切到这一级' : esc(lv.name)) + '">' +
        lv.name + '<span class="n">' + s.mastered + '/' + s.total + '</span></button>';
    });
    if (st.mode !== 'exam') {
      tabs.unshift('<button class="level-tab' + (ui.level === 'all' ? ' on' : '') + '" data-act="level" data-level="all">全部</button>');
    }

    const list = filteredPoems();
    const cards = list.map(poemCardHTML).join('');

    $('#view').innerHTML =
      '<div class="level-tabs">' + tabs.join('') + '</div>' +
      '<div class="filterbar">' +
        '<select data-act="filter-state">' +
          ['all', 'new', 'learning', 'review', 'mastered'].map(k =>
            '<option value="' + k + '"' + (ui.state === k ? ' selected' : '') + '>' + (k === 'all' ? '全部状态' : STATUS[k].label) + '</option>'
          ).join('') +
        '</select>' +
        '<input type="text" placeholder="搜题目 / 作者 / 诗句" value="' + esc(ui.q) + '" data-act="search">' +
        '<span class="spacer" style="flex:1"></span>' +
        '<span class="muted">共 ' + list.length + ' 首</span>' +
      '</div>' +
      '<div class="poem-grid">' + cards + '</div>' +
      (list.length ? '' : '<div class="empty"><div class="big">没有符合条件的诗</div>换个筛选试试。</div>');
  }

  /* ---------------- 渲染：关系图谱 ---------------- */
  function graphData() {
    const g = window.POEM_GRAPH;
    return (g && g.authors) ? g : { authors: {}, people: {} };
  }
  function graphAuthors() {
    const counts = {}, order = [];
    flat().forEach(p => {
      if (!counts[p.a]) { counts[p.a] = 0; order.push(p.a); }
      counts[p.a]++;
    });
    const idx = {};
    order.forEach((a, i) => { idx[a] = i; });
    return order.sort((a, b) => counts[b] - counts[a] || idx[a] - idx[b]);
  }
  function graphPoems(author) {
    const seen = new Set(), out = [];
    flat().forEach(p => {
      if (p.a !== author) return;
      const k = pkey(p);
      if (seen.has(k)) return;
      seen.add(k);
      out.push(p);
    });
    return out.sort((a, b) => (a.no || 0) - (b.no || 0));
  }
  function graphAuthorRec(author) {
    return graphData().authors[author] || { bio: '本目录中的作者，暂未收录生平与交游资料。', rels: [] };
  }
  function graphDyn(author) {
    const p = graphPoems(author)[0];
    return p ? (p.d || '') : '';
  }
  function graphEnsure() {
    if (!ui.graph) ui.graph = { author: '', sel: null };
    const list = graphAuthors();
    if (!list.length) { ui.graph.author = ''; ui.graph.sel = { type: 'author' }; return ui.graph; }
    if (!ui.graph.author || list.indexOf(ui.graph.author) < 0) {
      ui.graph.author = list.indexOf('李白') >= 0 ? '李白' : list[0];
      ui.graph.sel = { type: 'author' };
    }
    if (!ui.graph.sel) ui.graph.sel = { type: 'author' };
    return ui.graph;
  }
  function graphAuthorMeta(author, rec) {
    if (author === '佚名') return '先秦 · 佚名';
    if (author === '汉乐府') return '汉 · 乐府民歌';
    if (author === '北朝民歌') return '南北朝 · 民歌';
    const dyn = graphDyn(author);
    return [dyn, rec.zi ? '字' + rec.zi : ''].filter(Boolean).join(' · ') || '作者';
  }
  function graphPersonInfo(name) {
    const G = graphData();
    const a = G.authors[name], p = G.people[name];
    if (a) return { isAuthor: true, role: '本目录中的诗人', bio: a.bio || '' };
    return { isAuthor: false, role: (p && p.role) || '相关人物', bio: (p && p.bio) || '' };
  }
  function graphLabelWidth(s) { return Math.round(String(s).length * 12.4 + 18); }

  function graphSvgHTML(author, poems, rels, g) {
    const G = graphData();
    const W = 780;
    const ax = 320;
    const peopleX = 96, peopleW = 100, peopleH = 38;
    const poemX = 600, spineX = 426;
    const titleCount = {};
    poems.forEach(p => { titleCount[p.t] = (titleCount[p.t] || 0) + 1; });
    const items = poems.map(p => {
      const main = '《' + p.t + '》';
      const sub = (titleCount[p.t] > 1 && p.q) ? p.q : '';
      const tw = Math.max(main.length * 13.2, sub ? sub.length * 11.2 : 0);
      const w = Math.max(92, Math.ceil(tw + 48));
      return { p, main, sub, w, h: sub ? 44 : 32 };
    });
    const anySub = items.some(it => it.sub);
    const rowGap = anySub ? 46 : 38;
    const relSpan = rels.length ? (rels.length - 1) * 50 + peopleH : 0;
    const poemSpan = items.length ? (items.length - 1) * rowGap + (anySub ? 44 : 32) : 0;
    const H = Math.max(360, Math.max(relSpan, poemSpan) + 112);
    const cy = Math.round(H / 2);
    const sel = g.sel || { type: 'author' };
    const selPerson = sel.type === 'person' ? sel.id : '';
    const selPoem = sel.type === 'poem' ? sel.id : '';
    const rec = graphAuthorRec(author);
    const f1 = n => Math.round(n * 10) / 10;

    let s = '<svg id="graphSvg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + escAttr(author + '的关系图谱') + '">';
    s += '<circle cx="' + ax + '" cy="' + cy + '" r="92" class="g-orbit"/><circle cx="' + ax + '" cy="' + cy + '" r="74" class="g-orbit g-orbit-2"/>';

    // —— 左侧：人物关系曲线 + 标签 ——
    let lbl = '';
    rels.forEach((r, i) => {
      const py = cy + (i - (rels.length - 1) / 2) * 50;
      const sx = ax - 53, ex = peopleX + peopleW / 2;
      const c1x = ax - 132, c2x = ex + 80;
      const d = 'M ' + sx + ' ' + cy + ' C ' + c1x + ' ' + cy + ' ' + c2x + ' ' + py + ' ' + ex + ' ' + py;
      const on = selPerson === r.to;
      const dim = selPerson && !on ? ' dim' : '';
      s += '<path class="g-edge g-edge-rel' + (on ? ' on' : '') + dim + '" d="' + d + '"/>';
      const lx = Math.round((sx + 3 * c1x + 3 * c2x + ex) / 8);
      const ly = Math.round((cy + py) / 2);
      const lw = graphLabelWidth(r.label);
      lbl += '<g class="g-elabel' + (on ? ' on' : '') + dim + '">' +
        '<rect x="' + f1(lx - lw / 2) + '" y="' + (ly - 10) + '" width="' + lw + '" height="20" rx="10"/>' +
        '<text x="' + lx + '" y="' + (ly + 4) + '">' + esc(r.label) + '</text></g>';
    });

    // —— 右侧：作品归属（一干多枝，一个「作品」标签管全部） ——
    const pyOf = i => cy + (i - (items.length - 1) / 2) * rowGap;
    if (items.length) {
      const topY = pyOf(0), botY = pyOf(items.length - 1);
      s += '<path class="g-edge g-edge-work" d="M ' + (ax + 53) + ' ' + cy + ' H ' + spineX + '"/>';
      if (items.length > 1) s += '<path class="g-edge g-edge-work" d="M ' + spineX + ' ' + f1(topY) + ' V ' + f1(botY) + '"/>';
      items.forEach(it => {
        const py = f1(pyOf(items.indexOf(it)));
        const on = selPoem === pkey(it.p);
        const dim = selPoem && !on ? ' dim' : '';
        s += '<path class="g-edge g-edge-branch' + (on ? ' on' : '') + dim + '" d="M ' + spineX + ' ' + py + ' H ' + f1(poemX - it.w / 2) + '"/>';
      });
    }

    // 作者节点（最后画，压在连线上方）
    s += '<g class="gn gn-author" data-act="graph-node" data-type="author" data-id="' + escAttr(author) + '" tabindex="0" role="button" aria-label="作者 ' + escAttr(author) + '">' +
      '<circle cx="' + ax + '" cy="' + cy + '" r="54" class="gn-author-c"/>' +
      '<text x="' + ax + '" y="' + (cy + 3) + '" class="gn-author-name">' + esc(author) + '</text>' +
      '<text x="' + ax + '" y="' + (cy + 25) + '" class="gn-author-sub">' + esc(graphAuthorMeta(author, rec)) + '</text>' +
      '</g>';

    // 选中某首诗时，用朱红描出从作者到它的完整路径（先画线，再压标签）
    if (items.length && selPoem) {
      const idx = items.findIndex(it => pkey(it.p) === selPoem);
      if (idx >= 0) {
        const py = f1(pyOf(idx));
        s += '<path class="g-edge g-edge-route" d="M ' + (ax + 53) + ' ' + cy + ' H ' + spineX + ' V ' + py + ' H ' + f1(poemX - items[idx].w / 2) + '"/>';
      }
    }
    // 作品上的「作品」标签
    if (items.length) {
      const lx = 400;
      s += '<g class="g-elabel g-elabel-work">' +
        '<rect x="' + (lx - 21) + '" y="' + (cy - 10) + '" width="42" height="20" rx="10"/>' +
        '<text x="' + lx + '" y="' + (cy + 4) + '">作品</text></g>';
    }

    // 人物节点
    rels.forEach((r, i) => {
      const py = cy + (i - (rels.length - 1) / 2) * 50;
      const on = selPerson === r.to;
      const dim = selPerson && !on ? ' dim' : '';
      const isAuthorNode = !!G.authors[r.to];
      s += '<g class="gn gn-person' + (on ? ' on' : '') + dim + '" data-act="graph-node" data-type="person" data-id="' + escAttr(r.to) + '" tabindex="0" role="button" aria-label="相关人物 ' + escAttr(r.to + '，' + r.label) + '">' +
        '<rect x="' + (peopleX - peopleW / 2) + '" y="' + f1(py - peopleH / 2) + '" width="' + peopleW + '" height="' + peopleH + '" rx="19" class="gn-person-shape"/>' +
        '<text x="' + (peopleX + 2) + '" y="' + f1(py + 5) + '" class="gn-person-name">' + esc(r.to) + '</text>' +
        (isAuthorNode ? '<circle cx="' + (peopleX + peopleW / 2 - 4) + '" cy="' + f1(py - peopleH / 2 + 4) + '" r="5" class="gn-author-mark"/>' : '') +
        '</g>';
    });

    // 作品节点
    items.forEach(it => {
      const py = f1(pyOf(items.indexOf(it)));
      const on = selPoem === pkey(it.p);
      const dim = selPoem && !on ? ' dim' : '';
      const stt = statusOf(it.p);
      const cls = STATUS[stt].cls;
      const x = f1(poemX - it.w / 2), y = f1(py - it.h / 2);
      s += '<g class="gn gn-poem' + (on ? ' on' : '') + dim + '" data-act="graph-node" data-type="poem" data-id="' + escAttr(pkey(it.p)) + '" tabindex="0" role="button" aria-label="诗词 ' + escAttr(it.main + '，' + STATUS[stt].label) + '">' +
        '<rect x="' + x + '" y="' + y + '" width="' + it.w + '" height="' + it.h + '" rx="10" class="gn-poem-shape"/>' +
        '<circle cx="' + f1(x + 15) + '" cy="' + py + '" r="4.5" class="g-dot g-dot-' + cls + '"/>' +
        (it.sub
          ? '<text x="' + (poemX + 6) + '" y="' + f1(py - 3) + '" class="gn-poem-name">' + esc(it.main) + '</text>' +
            '<text x="' + (poemX + 6) + '" y="' + f1(py + 14) + '" class="gn-poem-sub">' + esc(it.sub) + '</text>'
          : '<text x="' + (poemX + 6) + '" y="' + f1(py + 5) + '" class="gn-poem-name">' + esc(it.main) + '</text>') +
        '</g>';
    });

    s += lbl + '</svg>';
    return s;
  }

  function renderGraph() {
    const g = graphEnsure();
    const G = graphData();
    const author = g.author;
    if (!author) {
      $('#view').innerHTML = '<div class="empty"><div class="big">目录里还没有诗</div>先到「目录管理」里导入或恢复目录。</div>';
      return;
    }
    const poems = graphPoems(author), rec = graphAuthorRec(author);
    const rels = (rec.rels || []).filter(r => r && r.to && (G.authors[r.to] || G.people[r.to]));
    if (g.sel.type === 'poem' && !poems.some(p => pkey(p) === g.sel.id)) g.sel = { type: 'author' };
    if (g.sel.type === 'person' && !rels.some(r => r.to === g.sel.id)) g.sel = { type: 'author' };
    const sel = g.sel;
    const list = graphAuthors();
    const quick = ['李白', '杜甫', '苏轼', '白居易', '王维', '王安石', '杜牧', '陆游'].filter(a => list.indexOf(a) >= 0);
    const counts = {};
    flat().forEach(p => { counts[p.a] = (counts[p.a] || 0) + 1; });

    const options = list.map(a =>
      '<option value="' + escAttr(a) + '"' + (a === author ? ' selected' : '') + '>' +
      esc(a) + ' · ' + (counts[a] || 0) + ' 首</option>'
    ).join('');
    const chips = quick.map(a =>
      '<button class="graph-chip' + (a === author ? ' on' : '') + '" data-act="graph-author-btn" data-author="' + escAttr(a) + '">' + esc(a) + '</button>'
    ).join('');

    const svg = graphSvgHTML(author, poems, rels, g);

    const legend =
      '<div class="graph-legend">' +
        '<span class="gl-item"><i class="gl-swatch gl-author"></i>作者（中心）</span>' +
        '<span class="gl-item"><i class="gl-swatch gl-poem"></i>诗词作品<span class="gl-dots"><i class="g-dot g-dot-idle"></i>未学<i class="g-dot g-dot-learning"></i>在学<i class="g-dot g-dot-review"></i>待复习<i class="g-dot g-dot-mastered"></i>已掌握</span></span>' +
        '<span class="gl-item"><i class="gl-swatch gl-person"></i>相关人物<span class="gl-gold-dot"></span>目录内诗人</span>' +
        '<span class="gl-item"><i class="gl-line gl-line-work"></i>「作品」归属</span>' +
        '<span class="gl-item"><i class="gl-line gl-line-rel"></i>人物关系（线上标签）</span>' +
      '</div>';

    // —— 右侧：选中节点详情 + 交游清单 ——
    const masteredN = poems.filter(isMastered).length, learnedN = poems.filter(isStarted).length;
    let detail = '';
    if (sel.type === 'poem') {
      const p = poems.find(x => pkey(x) === sel.id);
      const it = p ? { p } : null;
      const stt = p ? statusOf(p) : 'new';
      const lines = p && p.l ? p.l.slice(0, 2).join('') : '';
      detail =
        '<div class="gs-detail">' +
          '<div class="gs-head"><span class="gs-av gs-av-poem">诗</span><div class="gs-head-t">' +
            '<h3>' + esc(dispTitle(p)) + '</h3>' +
            '<div class="gs-role">' + esc(p.a) + ' · ' + esc(p.d) + ' · 第 ' + esc(p.no) + ' 首</div>' +
          '</div></div>' +
          '<div class="gs-verse">' + esc(lines) + (lines ? '……' : '') + '</div>' +
          '<div class="row gs-tags"><span class="tag tag-' + STATUS[stt].cls + '">' + STATUS[stt].label + '</span>' +
            '<span class="muted">在「' + esc(p.levelName || '') + '」</span><span class="spacer" style="flex:1"></span>' +
            '<button class="gs-back" data-act="graph-node" data-type="author" data-id="' + escAttr(author) + '">← 回到 ' + esc(author) + '</button></div>' +
          '<div class="row gs-acts">' +
            '<button class="btn btn-primary btn-sm" data-act="recite" data-key="' + escAttr(pkey(p)) + '">开始背</button>' +
            '<button class="btn btn-sm" data-act="read" data-key="' + escAttr(pkey(p)) + '" data-from="graph">读懂这一首</button>' +
          '</div>' +
        '</div>';
    } else if (sel.type === 'person') {
      const r = rels.find(x => x.to === sel.id);
      const info = graphPersonInfo(sel.id);
      detail =
        '<div class="gs-detail">' +
          '<div class="gs-head"><span class="gs-av gs-av-person">' + esc(sel.id.slice(0, 1)) + '</span><div class="gs-head-t">' +
            '<h3>' + esc(sel.id) + (info.isAuthor ? '<span class="gs-badge">诗人</span>' : '') + '</h3>' +
            '<div class="gs-role">' + esc(info.role) + '</div>' +
          '</div></div>' +
          (r ? '<div class="gs-rel-banner"><span class="gs-rel-pill">' + esc(r.label) + '</span><span class="muted">与 ' + esc(author) + ' 的关系</span></div>' +
            '<div class="gs-note">' + esc(r.note) + '</div>' : '') +
          (info.bio ? '<div class="gs-bio">' + esc(info.bio) + '</div>' : '') +
          '<div class="row gs-acts">' +
            (info.isAuthor ? '<button class="btn btn-primary btn-sm" data-act="graph-focus" data-author="' + escAttr(sel.id) + '">以 ' + esc(sel.id) + ' 为中心</button>' : '') +
            '<button class="gs-back" data-act="graph-node" data-type="author" data-id="' + escAttr(author) + '">← 回到 ' + esc(author) + '</button>' +
          '</div>' +
        '</div>';
    } else {
      const works = poems.map(p =>
        '<button class="gs-work' + (statusOf(p) === 'mastered' ? ' ok' : '') + '" data-act="graph-node" data-type="poem" data-id="' + escAttr(pkey(p)) + '" title="' + escAttr(STATUS[statusOf(p)].label) + '">' +
        esc(p.t + ((poems.filter(x => x.t === p.t).length > 1 && p.q) ? '·' + p.q : '')) + '</button>'
      ).join('');
      detail =
        '<div class="gs-detail">' +
          '<div class="gs-head"><span class="gs-av gs-av-author">' + esc(author.slice(0, 1)) + '</span><div class="gs-head-t">' +
            '<h3>' + esc(author) + '</h3>' +
            '<div class="gs-role">' + esc(graphAuthorMeta(author, rec)) + (rec.hao ? ' · ' + esc(rec.hao) : '') + '</div>' +
          '</div></div>' +
          '<div class="gs-bio">' + esc(rec.bio || '') + '</div>' +
          '<div class="gs-stats">' +
            '<div><b>' + poems.length + '</b><span>作品</span></div>' +
            '<div><b>' + rels.length + '</b><span>交游</span></div>' +
            '<div><b>' + masteredN + '</b><span>已掌握</span></div>' +
          '</div>' +
          (works ? '<div class="gs-works-h">作品小览<span class="muted">点一首看详情</span></div><div class="gs-works">' + works + '</div>' : '') +
          '<div class="row gs-acts">' +
            '<button class="btn btn-sm" data-act="graph-to-library" data-author="' + escAttr(author) + '">去诗库看 TA</button>' +
            (learnedN ? '<span class="muted">已学过 ' + learnedN + ' 首</span>' : '') +
          '</div>' +
        '</div>';
    }

    let relList = '';
    if (rels.length) {
      relList = rels.map(r => {
        const info = graphPersonInfo(r.to);
        const on = sel.type === 'person' && sel.id === r.to;
        return '<button class="gs-rel-item' + (on ? ' on' : '') + '" data-act="graph-node" data-type="person" data-id="' + escAttr(r.to) + '">' +
          '<span class="gs-rel-top"><b>' + esc(r.to) + '</b><span class="g-pill">' + esc(r.label) + '</span>' +
            (info.isAuthor ? '<span class="gs-badge">诗人</span>' : '') + '</span>' +
          '<span class="gs-rel-note">' + esc(r.note) + '</span></button>';
      }).join('');
    } else {
      relList = '<div class="gs-empty">' + (rec.anon
        ? '这一组是民歌或佚名诗作，不指向具体作者，因此没有人物交游。'
        : '这位作者暂未收录可靠的人物交游，图谱里先只展示作品归属。') + '</div>';
    }

    $('#view').innerHTML =
      '<div class="graph-layout">' +
        '<div class="card graph-card">' +
          '<div class="graph-tool">' +
            '<span class="graph-tool-label">中心作者</span>' +
            '<select class="graph-select" data-act="graph-author" aria-label="选择中心作者">' + options + '</select>' +
            '<span class="graph-tool-meta muted">' + list.length + ' 组作者 · ' + flat().length + ' 首 · ' + rels.length + ' 段交游</span>' +
          '</div>' +
          '<div class="graph-chips"><span class="muted">常看</span>' + chips + '</div>' +
          '<div class="graph-canvas">' + svg + '</div>' +
          '<div class="graph-swipe muted">← 左右滑动看全图 →</div>' +
          legend +
        '</div>' +
        '<div class="graph-side">' +
          '<div class="card gs-card">' +
            '<div class="card-h"><h3>当前选中</h3><span class="spacer"></span><span class="muted">点左侧节点切换</span></div>' +
            detail +
          '</div>' +
          '<div class="card gs-card">' +
            '<div class="card-h"><h3>' + esc(author) + ' 的交游</h3><span class="spacer"></span><span class="muted">' + rels.length + ' 人</span></div>' +
            (rels.length ? '<div class="gs-rel-list">' + relList + '</div>' : relList) +
          '</div>' +
        '</div>' +
      '</div>';
  }

  /* ---------------- 渲染：抽考 ---------------- */
  function quizPool() {
    const st = db.settings;
    if (st.mode === 'exam') return flat().filter(p => p.levelId === st.examLevel);
    if (!ui.quiz) return flat();
    const scope = ui.quiz.scope;
    if (scope === 'learned') return flat().filter(p => isStarted(p));
    if (scope === 'level') return flat().filter(p => p.levelId === st.currentLevel);
    return flat();
  }

  function renderQuiz() {
    const st = db.settings;
    const sub = ui.quiz && ui.quiz.tab === 'mock' ? 'mock' : 'drill';
    const tabs = '<div class="level-tabs">' +
      '<button class="level-tab' + (sub === 'drill' ? ' on' : '') + '" data-act="quiz-tab" data-tab="drill">随机抽句</button>' +
      '<button class="level-tab' + (sub === 'mock' ? ' on' : '') + '" data-act="quiz-tab" data-tab="mock">模拟考级</button>' +
      '</div>';

    if (sub === 'mock') { $('#view').innerHTML = tabs + mockView(); return; }

    let body;
    if (!ui.quiz || !ui.quiz.q) {
      body = '<div class="card">' +
        '<div class="card-h"><h3>出题设置</h3></div>' +
        '<div class="grid g2">' +
          (st.mode === 'exam'
            ? '<div class="field"><label>抽题范围</label>' +
                '<select disabled><option>' + levelById(st.examLevel).name + ' · 考级锁定</option></select>' +
                '<span class="desc">只在这一级里抽。要换级别 <button class="side-link" data-act="pick-exam-level">换级别</button></span></div>'
            : '<div class="field"><label>抽题范围</label>' +
                '<select data-act="quiz-scope">' +
                  '<option value="learned"' + (scopeIs('learned') ? ' selected' : '') + '>只考学过的（' + flat().filter(p => isStarted(p)).length + ' 首）</option>' +
                  '<option value="level"' + (scopeIs('level') ? ' selected' : '') + '>' + levelById(st.currentLevel).name + '（' + flat().filter(p => p.levelId === st.currentLevel).length + ' 首）</option>' +
                  '<option value="all"' + (scopeIs('all') ? ' selected' : '') + '>全部 ' + flat().length + ' 首</option>' +
                '</select><span class="desc">默认只考学过的。选「全部」会抽到还没背的诗，答错不会计进复习。</span></div>') +
          '<div class="field"><label>题型</label>' +
            '<select data-act="quiz-kind">' +
              '<option value="mix"' + (kindIs('mix') ? ' selected' : '') + '>混合（三种轮着来）</option>' +
              '<option value="which"' + (kindIs('which') ? ' selected' : '') + '>这句是哪首诗</option>' +
              '<option value="opening"' + (kindIs('opening') ? ' selected' : '') + '>这首诗的开头是哪句</option>' +
              '<option value="next"' + (kindIs('next') ? ' selected' : '') + '>接下一句</option>' +
            '</select></div>' +
        '</div>' +
        '<div class="divider"></div>' +
        '<div class="row"><button class="btn btn-primary" data-act="quiz-start">开始出题</button>' +
          '<span class="muted">答错只记背过的诗</span></div>' +
      '</div>';
    } else {
      body = quizQuestionView();
    }

    $('#view').innerHTML = tabs + body + renderWrongCard() +
      '<div class="card" style="margin-top:14px"><div class="card-h"><h3>练习统计</h3></div>' +
        '<div class="quiz-stats"><span>累计 <b>' + db.stats.quiz.n + '</b> 题</span>' +
        '<span>答对 <b>' + db.stats.quiz.ok + '</b></span>' +
        '<span>正确率 <b>' + quizRate() + '</b></span></div></div>';
  }

  function scopeIs(v) { return (ui.quiz ? ui.quiz.scope : 'learned') === v; }
  function kindIs(v) { return (ui.quiz ? ui.quiz.kind : 'mix') === v; }

  function quizQuestionView() {
    const q = ui.quiz.q;
    const answered = ui.quiz.answered;
    const opts = q.options.map((o, i) => {
      let cls = 'option';
      if (answered) {
        if (o.ok) cls += ' correct';
        else if (i === ui.quiz.chosen) cls += ' wrong';
        else cls += ' dim';
      }
      return '<button class="' + cls + '" data-act="answer" data-i="' + i + '"' + (answered ? ' disabled' : '') + '>' +
        '<span class="oi">' + String.fromCharCode(65 + i) + '</span><span>' + esc(o.text) + '</span></button>';
    }).join('');

    return '<div class="card quiz-stage">' +
      (ui.quiz.fromWrong ? '<div class="wrong-flag">错题重做 · 答对就移出</div>' : '') +
      '<div class="q-type">' + esc(q.typeLabel) + '</div>' +
      '<div class="q-prompt">' + esc(q.prompt) + '</div>' +
      '<div class="q-sub">' + esc(q.sub || '') + '</div>' +
      '<div class="options">' + opts + '</div>' +
      (answered ? '<div class="answer-reveal"><div class="ar-t">正确答案 · ' + esc(q.answerTitle) + '</div>' +
        '<div class="ar-poem">' + esc(q.answerText) + '</div></div>' : '') +
      '<div class="row" style="margin-top:16px">' +
        (answered ? '<button class="btn btn-primary" data-act="quiz-next">下一题</button>' +
          '<button class="btn" data-act="quiz-stop">结束</button>'
          : '<button class="btn" data-act="quiz-reveal">不会，看答案</button>' +
            '<span class="spacer" style="flex:1"></span>' +
            '<span class="muted">共 ' + ui.quiz.count + ' 题 · 对 ' + ui.quiz.right + '</span>') +
      '</div>' +
    '</div>';
  }

  /* ---------------- 模拟考级 ---------------- */
  function mockLevelId() {
    const st = db.settings;
    const def = st.mode === 'exam' ? st.examLevel : st.currentLevel;
    return levels().some(l => l.id === ui.mockLevel) ? ui.mockLevel : def;
  }

  function mockView() {
    const st = db.settings;
    const lvId = mockLevelId();
    const lv = levelById(lvId);
    const s = levelStat(lvId);
    const last = db.stats.exams.filter(e => e.level === lvId).slice(-1)[0];
    const pct = s.total ? Math.round(s.mastered / s.total * 100) : 0;
    const tabs = '<div class="level-tabs" style="margin:14px 0 4px">' + levels().map(x => {
      const xs = levelStat(x.id);
      return '<button class="level-tab' + (x.id === lvId ? ' on' : '') + '" data-act="mock-level" data-level="' + x.id + '">' +
        x.name + '<span class="n">' + xs.mastered + '/' + xs.total + '</span></button>';
    }).join('') + '</div>';
    return '<div class="card">' +
      '<div class="card-h"><h3>模拟考级</h3><span class="spacer"></span><span class="muted">' + lv.seg + ' · ' + lv.name + '</span></div>' +
      '<div class="hint">先选要模拟的级别，再从这一级里抽题。模拟只演练、不改日常设置，可以拿下一级提前试水。</div>' +
      tabs +
      '<div class="row" style="gap:18px;align-items:center;margin-top:10px">' +
        '<div class="progress-ring" style="--p:' + pct + '"><span>' + pct + '%<small>本级掌握</small></span></div>' +
        '<div style="flex:1">' +
          '<div class="hint">只从「' + lv.name + '」的 ' + s.total + ' 首里抽题；抽 10 首口背，逐首自评，结果直接写进进度。</div>' +
          '<div class="row" style="margin-top:12px">' +
            '<button class="btn btn-primary" data-act="mock-start">开始模拟考级</button>' +
            '<button class="btn" data-act="mock-start" data-size="all">全量过一遍（' + s.total + ' 首）</button>' +
          '</div>' +
          (last ? '<div class="muted" style="margin-top:10px">上次：' + last.date + ' · ' + last.pass + '/' + last.total + ' 通过</div>' : '') +
        '</div>' +
      '</div>' +
      '<div class="divider"></div>' +
      '<div class="grid g2">' +
        '<div class="field"><label>考级日期（倒推每日量）</label>' +
          '<input type="date" value="' + esc(st.examDate) + '" data-act="exam-date">' +
          '<span class="desc">' + examAdvice(lvId) + '</span></div>' +
        '<div class="field"><label>本级别待补</label>' +
          '<div class="hint">已掌握 ' + s.mastered + ' 首，在学 ' + s.learning + '，待复习 ' + s.review + '，未学 ' + s.new + '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function examAdvice(lvId) {
    const st = db.settings;
    if (!st.examDate) return '设一个日期，会算出每天要过几首。';
    const dd = dayDiff(todayStr(), st.examDate);
    if (dd < 0) return '这个日期已经过去了。';
    const s = levelStat(lvId);
    const left = s.total - s.mastered;
    const per = Math.ceil(left / Math.max(1, dd));
    return '还有 ' + dd + ' 天，剩 ' + left + ' 首未掌握，每天约 ' + per + ' 首' + (per > Number(st.dailyTotal) ? '（比当前每日量多，建议调大）' : '（来得及）');
  }

  /* ---------------- 渲染：学习记录 ---------------- */
  function summarizeDb(o, name, isCur) {
    const cat = (o && o.catalog) || db.catalog;
    let total = 0;
    (cat.levels || []).forEach(l => { total += (l.poems || []).length; });
    const today = todayStr(), weekStart = addDays(today, -6);
    let mastered = 0, reps = 0, week = 0;
    const dayCount = {};
    const progMap = (o && o.progress) || {};
    Object.keys(progMap).forEach(k => {
      const p = progMap[k] || {};
      reps += p.reps || 0;
      if (p.status === 'mastered') mastered += 1;
      (p.hist || []).forEach(h => {
        if (!h || !h.d) return;
        dayCount[h.d] = (dayCount[h.d] || 0) + 1;
        if (h.d >= weekStart) week += 1;
      });
    });
    let streak = 0;
    let d = dayCount[today] ? today : addDays(today, -1);
    while (dayCount[d]) { streak += 1; d = addDays(d, -1); }
    return { name: name, mastered: mastered, total: total, reps: reps, week: week, streak: streak, dayCount: dayCount, isCur: isCur };
  }

  function historyStats() {
    const me = summarizeDb(db, curName(), true);
    me.due = dueList(todayStr(), planScope()).length;
    return me;
  }

  function allProfileStats() {
    const out = [summarizeDb(db, curName(), true)];
    profiles.list.forEach(pf => {
      if (pf.id === profiles.current) return;
      try {
        const raw = localStorage.getItem(dbKeyFor(pf.id));
        if (!raw) return;
        out.push(summarizeDb(JSON.parse(raw), pf.name, false));
      } catch (e) { /* 单个档案坏了不影响整页 */ }
    });
    return out.sort((a, b) => b.mastered - a.mastered || b.reps - a.reps);
  }

  function renderHistory() {
    const me = historyStats();
    const today = todayStr();
    const items = Object.keys(db.progress).map(k => ({ key: k, p: db.progress[k], poem: poemByKey(k) }));

    const stat = (n, lab, sub) =>
      '<div class="hs-card"><div class="hs-num">' + n + '</div><div class="hs-lab">' + lab + '</div>' +
      (sub ? '<div class="hs-sub">' + sub + '</div>' : '') + '</div>';

    const overview = '<div class="hs-grid">' +
      stat(me.mastered + '<small>/' + me.total + '</small>', '已掌握', '全书 ' + me.total + ' 首') +
      stat(me.reps, '累计背诵次数', '每次评分记 1 次') +
      stat(me.streak + '<small> 天</small>', '连续打卡', me.streak ? '今天也在背' : '今天还没开始') +
      stat(me.due, '待复习', me.due ? '已到期，建议先做' : '没有到期的') +
      '</div>';

    // 近 30 天热力
    let cells = '';
    for (let i = 29; i >= 0; i--) {
      const d = addDays(today, -i);
      const c = me.dayCount[d] || 0;
      const lv = c === 0 ? 0 : c <= 2 ? 1 : c <= 5 ? 2 : 3;
      cells += '<i class="hc l' + lv + '" title="' + d.slice(5) + ' · ' + c + ' 次"></i>';
    }
    const heatCard = '<div class="card"><div class="card-h"><h3>近 30 天</h3><span class="spacer"></span>' +
      '<span class="muted">本周 ' + me.week + ' 次</span></div>' +
      '<div class="heat">' + cells + '</div>' +
      '<div class="heat-key"><span class="muted">少</span><i class="hc l0"></i><i class="hc l1"></i><i class="hc l2"></i><i class="hc l3"></i><span class="muted">多</span></div>' +
      '</div>';

    // 难诗榜
    const hard = items.filter(x => (x.p.lapses || 0) > 0)
      .sort((a, b) => (b.p.lapses || 0) - (a.p.lapses || 0) || String(b.p.last || '').localeCompare(String(a.p.last || '')))
      .slice(0, 6);
    const hardCard = '<div class="card"><div class="card-h"><h3>难诗榜</h3><span class="spacer"></span>' +
      '<span class="muted">按「忘了」次数排</span></div>' +
      (hard.length ? '<div class="hard-list">' + hard.map((x, i) =>
        '<div class="hard-row' + (x.poem ? ' link" data-act="open-poem" data-key="' + esc(x.key) : '') + '">' +
          '<span class="hr-no">' + (i + 1) + '</span>' +
          '<span class="hr-t">' + (x.poem ? esc(dispTitle(x.poem)) : esc(x.key.split('@')[0])) + '</span>' +
          '<span class="hr-n">忘 ' + x.p.lapses + ' 次</span>' +
          '<span class="muted hr-d">' + (x.p.last ? x.p.last.slice(5) : '—') + '</span>' +
        '</div>').join('') + '</div>'
        : '<div class="empty" style="padding:18px"><div class="big">还没有反复忘的诗</div>保持下去。</div>') +
      '</div>';

    // 未来 7 天
    const ahead = [];
    for (let i = 1; i <= 7; i++) {
      const d = addDays(today, i);
      const n = items.filter(x => x.p.next === d && x.p.status !== 'new').length;
      ahead.push({ d: d, n: n });
    }
    const maxAhead = Math.max(1, ...ahead.map(x => x.n));
    const aheadCard = '<div class="card"><div class="card-h"><h3>未来 7 天待复习</h3><span class="spacer"></span>' +
      '<span class="muted">每天大概要做多少</span></div>' +
      '<div class="ahead">' + ahead.map(x =>
        '<div class="ah-col"><div class="ah-bar"><i style="height:' + Math.round(x.n / maxAhead * 100) + '%"></i></div>' +
        '<span class="ah-n">' + x.n + '</span><span class="ah-d">' + x.d.slice(5) + '</span></div>'
      ).join('') + '</div></div>';

    // 多人对比
    const all = allProfileStats();
    const maxM = Math.max(1, ...all.map(x => x.mastered));
    const cmpCard = '<div class="card"><div class="card-h"><h3>谁背得怎么样</h3><span class="spacer"></span>' +
      '<span class="muted">按已掌握排序 · 同一台电脑</span></div>' +
      '<div class="cmp">' + all.map(x =>
        '<div class="cmp-row">' +
          '<span class="cmp-name">' + esc(x.name) + (x.isCur ? '<em>当前</em>' : '') + '</span>' +
          '<span class="cmp-bar"><i style="width:' + Math.max(3, Math.round(x.mastered / maxM * 100)) + '%"></i></span>' +
          '<span class="cmp-n">' + x.mastered + '<small>/' + x.total + '</small></span>' +
          '<span class="cmp-m">本周 ' + x.week + ' 次 · 连续 ' + x.streak + ' 天</span>' +
        '</div>').join('') + '</div>' +
      (all.length > 1 ? '' : '<div class="hint">只有一个使用者。左上加一个人，这里就会出现对比。</div>') +
      '</div>';

    $('#view').innerHTML = overview +
      '<div class="grid">' + heatCard + aheadCard + '</div>' +
      hardCard + cmpCard;
  }

  /* ---------------- 渲染：计划 ---------------- */
  function renderPlan() {
    const st = db.settings;
    const bks = readBackups();
    const lvOpts = levels().map(lv => '<option value="' + lv.id + '"' + (st.currentLevel === lv.id ? ' selected' : '') + '>' + lv.name + ' · ' + lv.seg + '</option>').join('');
    const examOpts = levels().map(lv => '<option value="' + lv.id + '"' + (st.examLevel === lv.id ? ' selected' : '') + '>' + lv.name + '</option>').join('');

    $('#view').innerHTML =
      '<div class="grid g2">' +
        '<div class="card">' +
          '<div class="card-h"><h3>日常节奏</h3></div>' +
          '<div class="field" style="margin-bottom:12px"><label>当前主攻级别</label>' +
            '<select data-act="set" data-k="currentLevel">' + lvOpts + '</select>' +
            '<span class="desc">新学的诗从这一级按顺序往下走</span></div>' +
          '<div class="field" style="margin-bottom:12px"><label>每日总量</label>' +
            '<div class="slider-row"><input type="range" min="2" max="16" step="1" value="' + st.dailyTotal + '" data-act="set-num" data-k="dailyTotal">' +
            '<output>' + st.dailyTotal + '</output></div>' +
            '<span class="desc">一天大概做几首（含复习）</span></div>' +
          '<div class="field" style="margin-bottom:12px"><label>复习占比</label>' +
            '<div class="slider-row"><input type="range" min="0" max="80" step="5" value="' + Math.round(st.reviewRatio * 100) + '" data-act="set-pct" data-k="reviewRatio">' +
            '<output>' + Math.round(st.reviewRatio * 100) + '%</output></div>' +
            '<span class="desc">到期复习最多占每日总量的比例</span></div>' +
          '<div class="field"><label>预习穿插</label>' +
            '<div class="slider-row"><input type="range" min="1" max="10" step="1" value="' + st.previewEveryDays + '" data-act="set-num" data-k="previewEveryDays">' +
            '<output>' + st.previewEveryDays + ' 天</output></div>' +
            '<span class="desc">每 ' + st.previewEveryDays + ' 天插 1 批下一级的诗</span></div>' +
        '</div>' +
        '<div class="card">' +
          '<div class="card-h"><h3>考级模式</h3></div>' +
          '<div class="field" style="margin-bottom:12px"><label>锁定级别</label>' +
            '<select data-act="set" data-k="examLevel">' + examOpts + '</select>' +
            '<span class="desc">考级模式下，今日任务 / 诗库 / 抽考都只在这级内</span></div>' +
          '<div class="field" style="margin-bottom:12px"><label>考级日期</label>' +
            '<input type="date" value="' + esc(st.examDate) + '" data-act="exam-date">' +
            '<span class="desc">' + examAdvice(st.examLevel) + '</span></div>' +
          '<div class="field"><label>背诵提醒</label>' +
            '<div class="row"><input type="time" value="' + esc(st.remindTime) + '" data-act="set" data-k="remindTime">' +
            '<label class="muted" style="display:flex;gap:6px;align-items:center"><input type="checkbox" ' + (st.remindOn ? 'checked' : '') + ' data-act="toggle-remind"> 开启</label></div>' +
            '<span class="desc">页面开着的时候到点提醒；浏览器通知需先授权</span></div>' +
          '<div class="row" style="margin-top:12px"><button class="btn btn-sm" data-act="notify-perm">允许桌面通知</button></div>' +
        '</div>' +
      '</div>' +

      '<div class="card"><div class="card-h"><h3>未来 7 天</h3><span class="spacer"></span>' +
        '<span class="muted">按当前设置推算</span></div><div id="weekPreview">' + weekPreviewHTML() + '</div></div>' +

      '<div class="card"><div class="card-h"><h3>界面字号</h3><span class="spacer"></span><span class="muted">看不清就调大，点完立刻生效</span></div>' +
        '<div class="row">' +
          [['1', '标准'], ['1.12', '较大'], ['1.3', '大'], ['1.5', '特大']].map(a =>
            '<button class="btn btn-sm' + (Math.abs(st.fontScale - Number(a[0])) < 0.01 ? ' btn-primary' : '') + '" data-act="fs" data-v="' + a[0] + '">' + a[1] + '</button>'
          ).join('') +
        '</div>' +
        '<div class="hint" style="margin-top:10px">左侧栏底部也有快捷键。诗句正文会跟着一起放大，遮罩背诵时更容易看清。</div></div>' +

      '<div class="card"><div class="card-h"><h3>朗读音频</h3><span class="spacer"></span>' +
        '<span class="muted">' + audioCount() + ' / ' + flat().length + ' 首已配音</span></div>' +
        '<div class="row">' +
          '<span class="pill">' + esc((window.AUDIO_META && window.AUDIO_META.voiceDesc) || '云端神经网络音色') + '</span>' +
          '<span class="pill jade">校音 ' + (pronChanges().length + pronMetaChanges().length) + ' 首</span>' +
          '<button class="btn btn-sm" data-act="pron-list">看朗读校音表</button>' +
        '</div>' +
        '<div class="hint" style="margin-top:10px">每段音频先念<b>题目、朝代、作者</b>，再念诗句（「鹿柴」念 lù zhài、「长歌行」念 cháng gē xíng 这类都由校音表兜住）。诗库卡片、今日任务、背诵面板上的小喇叭都能听，点「慢速」是 0.8 倍速，适合跟读。音频已随包附带，断网也能播。</div></div>' +

      '<div class="card"><div class="card-h"><h3>多人使用</h3><span class="spacer"></span>' +
        '<span class="muted">每个名字一套独立进度</span></div>' +
        '<div class="row"><span class="pill jade">正在用：' + esc(curName()) + '</span>' +
          '<button class="btn btn-sm btn-primary" data-act="profiles">切换 / 新建使用者</button>' +
          '<span class="muted">共 ' + profiles.list.length + ' 人</span></div>' +
        '<div class="hint" style="margin-top:10px">左侧栏顶部也能一键换人：点名字就切，不用退出。兄弟姐妹、同学共用一台电脑时，进度、计划、抽考成绩互不影响。</div></div>' +

      '<div class="card"><div class="card-h"><h3>自动备份</h3><span class="spacer"></span>' +
        '<span class="muted">' + (st.autoBackup ? '已开启 · 每天一份' : '已关闭') + '</span></div>' +
        '<div class="row" style="margin-bottom:4px">' +
          '<label class="muted" style="display:flex;gap:8px;align-items:center"><input type="checkbox" ' + (st.autoBackup ? 'checked' : '') + ' data-act="toggle-autobackup"> 自动留快照（默认开启）</label>' +
          '<span class="spacer" style="flex:1"></span>' +
          '<button class="btn btn-sm" data-act="snapshot-now">立即留一份</button>' +
        '</div>' +
        '<div class="hint">清空进度、导入备份、更换目录、删除使用者之前，会先自动留一份。快照存在本机、最多 7 份、每人独立；它挡不住「清缓存」，所以超过 7 天没导出会在顶部提醒你存一份 JSON。</div>' +
        '<div class="bk-list">' +
          (bks.length ? bks.map((b, i) => ({ b: b, i: i })).reverse().map(r =>
            '<div class="bk-row"><div class="bk-main"><b>' + esc(fmtStamp(r.b.at)) + '</b>' +
            '<small>' + esc(r.b.label || '快照') + ' · 已掌握 ' + (r.b.mastered || 0) + ' 首</small></div>' +
            '<button class="btn btn-xs" data-act="restore-backup" data-idx="' + r.i + '">恢复</button></div>'
          ).join('') : '<div class="muted" style="padding:8px 2px">还没有快照。今天记过一笔后，明天首次打开会自动生成；也可以点「立即留一份」。</div>') +
        '</div>' +
      '</div>' +

      '<div class="card"><div class="card-h"><h3>调整与数据</h3></div>' +
        '<div class="row">' +
          '<button class="btn btn-primary" data-act="regen">重新生成今日计划</button>' +
          '<button class="btn" data-act="rollover">把今天没做完的顺延到明天</button>' +
          '<button class="btn" data-act="export">导出当前使用者</button>' +
          '<button class="btn" data-act="import">导入备份</button>' +
          '<button class="btn btn-primary" data-act="export-family">导出全家学习记录</button>' +
          '<button class="btn" data-act="import-family">导入全家学习记录</button>' +
          '<span class="spacer" style="flex:1"></span>' +
          '<button class="btn" data-act="reset" style="color:#b03a2e">清空「' + esc(curName()) + '」的进度</button>' +
        '</div>' +
        '<div class="hint" style="margin-top:10px">数据只存在这台电脑的浏览器里，按使用者分开存。换电脑或清缓存前先备份：<b>「导出全家学习记录」</b>会把所有人的进度、错题本、快照合成一个 JSON，换电脑后点「导入全家学习记录」一次导回；单人的「导出当前使用者」仍然可用。导入窗口也能直接吃全家文件。</div>' +
      '</div>';
  }

  function weekPreviewHTML() {
    const rows = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(todayStr(), i);
      const plan = buildPlanFor(d);
      const c = { new: 0, preview: 0, review: 0 };
      plan.forEach(t => { c[t.type] = (c[t.type] || 0) + 1; });
      const wd = ['日', '一', '二', '三', '四', '五', '六'][parseYmd(d).getDay()];
      rows.push('<tr class="' + (i === 0 ? 'today' : '') + '"><td>' + (i === 0 ? '今天' : d.slice(5).replace('-', '/') + ' 周' + wd) + '</td>' +
        '<td class="num">' + c.new + '</td><td class="num">' + c.preview + '</td><td class="num">' + c.review + '</td>' +
        '<td class="num">' + plan.length + '</td></tr>');
    }
    return '<table class="week-table"><thead><tr><th>日期</th><th>新学</th><th>预习</th><th>复习</th><th>合计</th></tr></thead><tbody>' +
      rows.join('') + '</tbody></table>';
  }

  /* ---------------- 渲染：目录 ---------------- */
  function renderCatalog() {
    const tree = levels().map(lv => {
      const s = levelStat(lv.id);
      const items = lv.poems.map(p => {
        const st = statusOf(p);
        return '<div class="cat-poem"><span class="cp-t">' + esc(dispTitle(p)) + '</span>' +
          '<span class="cp-a">' + esc(p.a) + '</span><span class="spacer"></span>' +
          spkBtn(pkey(p)) +
          '<span class="tag tag-' + STATUS[st].cls + '">' + STATUS[st].label + '</span>' +
          '<button class="btn btn-xs" data-act="edit-poem" data-key="' + esc(pkey(p)) + '">改</button></div>';
      }).join('');
      return '<details class="cat-level"><summary>' + lv.name + ' · ' + lv.seg +
        '<span class="cnt">' + s.mastered + '/' + s.total + ' 已掌握</span></summary>' +
        '<div class="cat-poems">' + items + '</div></details>';
    }).join('');

    $('#view').innerHTML =
      '<div class="card"><div class="card-h"><h3>目录概况</h3><span class="spacer"></span>' +
        '<span class="muted">' + esc(db.catalog.name) + '</span></div>' +
        '<div class="grid g4">' +
          '<div><div class="muted">级别</div><div style="font-family:var(--serif);font-size:20px">' + levels().length + '</div></div>' +
          '<div><div class="muted">古诗</div><div style="font-family:var(--serif);font-size:20px">' + flat().length + '</div></div>' +
          '<div><div class="muted">已掌握</div><div style="font-family:var(--serif);font-size:20px">' + flat().filter(isMastered).length + '</div></div>' +
          '<div><div class="muted">待复习</div><div style="font-family:var(--serif);font-size:20px">' + flat().filter(p => statusOf(p) === 'review').length + '</div></div>' +
        '</div>' +
        '<div class="divider"></div>' +
        '<div class="row"><button class="btn" data-act="export-catalog">导出目录 JSON</button>' +
          '<button class="btn" data-act="import-catalog">导入新目录</button>' +
          '<button class="btn" data-act="rebuild-catalog">恢复内置目录</button>' +
          '<span class="spacer" style="flex:1"></span>' +
          '<span class="muted">改目录不会丢进度：按「题目+作者」自动对上</span></div>' +
      '</div>' +
      '<div class="card"><div class="card-h"><h3>全部诗目</h3><span class="spacer"></span><span class="muted">点级别展开</span></div>' +
        '<div class="cat-tree">' + tree + '</div></div>';
  }

  /* ---------------- 背诵面板 ---------------- */
  function openRecite(key, taskId) {
    const p = poemByKey(key);
    if (!p) return;
    ui.recite = { key: key, taskId: taskId || '', mode: 'veiled', reveal: 0, done: false };
    renderRecite();
  }

  function renderRecite() {
    const r = ui.recite;
    const p = poemByKey(r.key);
    if (!p) { closeModal(); return; }
    const prog1 = db.progress[pkey(p)] || { status: 'new', stage: 0 };
    const lines = linesOf(p);

    const html =
      '<div class="modal-h"><h3>' + esc(dispTitle(p)) + '</h3>' +
        '<span class="tag tag-' + STATUS[prog1.status || 'new'].cls + '">' + STATUS[prog1.status || 'new'].label + '</span>' +
        '<span class="spacer"></span><button class="x-btn" data-act="close">×</button></div>' +
      '<div class="modal-b">' +
        '<div class="recite-grid">' +
          '<div class="recite-main">' +
            '<div class="poem-sheet"><div class="ps-title">' + esc(p.t) + '</div>' +
              '<div class="ps-author">' + esc(p.d) + ' · ' + esc(p.a) + '</div>' +
              '<div class="poem-lines ' + (r.mode === 'hint' ? 'hint1' : r.mode === 'all' ? '' : 'veiled') + '">' +
                lines.map((ln, i) => {
                  const shown = r.mode === 'all' || (r.mode === 'step' && i < r.reveal);
                  return '<div class="line' + (shown ? ' shown' : '') + '">' + rubyLine(ln) + '</div>';
                }).join('') +
              '</div>' +
              (p.note ? '<div class="hint" style="margin-top:14px;color:#8a6a1e">' + esc(p.note) + '</div>' : '') +
            '</div>' +
            '<div class="audio-bar">' +
              spkBtn(r.key, 'lg') +
              '<button class="btn btn-sm" data-act="audio" data-audio-key="' + esc(r.key) + '">听一遍</button>' +
              '<button class="btn btn-sm" data-act="audio" data-audio-key="' + esc(r.key) + '" data-slow="1">慢速</button>' +
              '<span class="muted audio-note">先念题目 · 朝代 · 作者，再念诗句</span>' +
            '</div>' +
            '<div class="recite-actions">' +
              (readingOf(p) ? '<button class="btn btn-sm btn-jade" data-act="read" data-key="' + esc(r.key) + '" data-from="recite">读懂</button>' : '') +
              '<button class="btn btn-sm" data-act="recite-hint">露首字</button>' +
              '<button class="btn btn-sm" data-act="recite-step">逐句揭示（' + (r.mode === 'step' ? r.reveal : 0) + '/' + lines.length + '）</button>' +
              '<button class="btn btn-sm" data-act="recite-all">全文显示</button>' +
            '</div>' +
          '</div>' +
          '<div class="recite-side">' +
            '<div class="side-hint">背完了？按真实情况点一个，系统会安排下次复习</div>' +
            '<div class="assess">' +
              '<button class="btn a-again" data-act="grade" data-r="again"><b>忘了</b><span class="muted">重来</span></button>' +
              '<button class="btn a-hard" data-act="grade" data-r="hard"><b>卡壳</b><span class="muted">再练</span></button>' +
              '<button class="btn a-good" data-act="grade" data-r="good"><b>背下来了</b><span class="muted">+1 阶</span></button>' +
              '<button class="btn a-easy" data-act="grade" data-r="easy"><b>很熟</b><span class="muted">跳阶</span></button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="modal-f">' +
        '<button class="btn btn-sm" data-act="to-review">标记待复习</button>' +
        '<button class="btn btn-sm btn-jade" data-act="to-mastered">标记已掌握</button>' +
        '<span class="spacer" style="flex:1"></span>' +
        '<button class="btn btn-sm" data-act="close">关闭</button>' +
      '</div>';

    openModal(html, true);
    syncAudioButtons();
  }

  function openRead(key, from) {
    ui.read = { key: key, from: from || 'library' };
    renderRead();
  }

  function closeRead() {
    const from = ui.read && ui.read.from;
    ui.read = null;
    if (from === 'recite' && ui.recite) { renderRecite(); return; }
    closeModal();
  }

  function renderRead() {
    const r = ui.read;
    const p = r && poemByKey(r.key);
    if (!p) { closeModal(); return; }
    const rd = readingOf(p);
    let body;
    if (!rd) {
      body = '<div class="rd-none"><div class="rd-none-t">这首还没写讲解</div>' +
        '<div class="muted">可以先自己读两遍，或者到「目录管理」里把这一段补上。</div></div>';
    } else {
      body =
        '<div class="rd-yi">' + esc(rd.yi) + '</div>' +
        (rd.seg || []).map(s =>
          '<div class="rd-seg">' +
            '<div class="rd-q">' + esc(s.q) + '</div>' +
            '<div class="rd-s">' + esc(s.s) + '</div>' +
          '</div>'
        ).join('') +
        ((rd.xiang && rd.xiang.length)
          ? '<div class="rd-block"><div class="rd-h">记住这几个画面</div>' +
              '<div class="rd-chips">' + rd.xiang.map(x => '<span class="rd-chip">' + esc(x) + '</span>').join('') + '</div></div>'
          : '') +
        (rd.au ? '<div class="rd-block"><div class="rd-h">谁写的</div><div class="rd-au">' + esc(rd.au) + '</div></div>' : '');
    }

    openModal(
      '<div class="modal-h"><h3>读懂 · ' + esc(dispTitle(p)) + '</h3>' +
        '<span class="muted" style="font-size:12px">' + esc(p.d) + ' · ' + esc(p.a) + '</span>' +
        '<span class="spacer"></span><button class="x-btn" data-act="read-close">×</button></div>' +
      '<div class="modal-b"><div class="read-sheet">' + body + '</div></div>' +
      '<div class="modal-f">' +
        spkBtn(r.key) +
        '<button class="btn btn-sm" data-act="audio" data-audio-key="' + esc(r.key) + '">听一遍</button>' +
        '<span class="spacer" style="flex:1"></span>' +
        '<button class="btn btn-sm" data-act="read-close">' + (r.from === 'recite' ? '回到背诵' : '关闭') + '</button>' +
      '</div>');
    syncAudioButtons();
  }

  function gradeRecite(res) {
    const r = ui.recite;
    if (!r) return;
    applyResult(r.key, res);
    if (r.taskId) {
      const list = db.plans[todayStr()] || [];
      const t = list.find(x => x.id === r.taskId);
      if (t) { t.done = true; t.result = res; save(); }
    }
    closeModal();
    toast(res === 'again' ? '已记为「待复习」，明天再来' : res === 'hard' ? '已记为「在学」，过两天再练' : '记下了，下次复习已排好', res === 'again' ? 'warn' : 'ok');
    render();
  }

  /* ---------------- 抽考逻辑 ---------------- */
  function newQuiz() {
    ui.quiz = ui.quiz || {};
    // 默认只考学过的：新档案还没背过诗时退回当前级别，避免一进来就撞空题池
    if (!ui.quiz.scope) ui.quiz.scope = flat().some(p => isStarted(p)) ? 'learned' : 'level';
    ui.quiz.kind = ui.quiz.kind || 'mix';
    ui.quiz.count = ui.quiz.count || 0;
    ui.quiz.right = ui.quiz.right || 0;
    ui.quiz.q = null;
    ui.quiz.answered = false;
    ui.quiz.chosen = -1;
    ui.quiz.usedKeys = [];
  }

  function nextQuestion() {
    // 从错题本点进来：只考这一首、这一种题型，选项重新打乱
    let only = null, forceKind = '';
    if (ui.quiz.target) {
      const tk = ui.quiz.target.key;
      only = flat().find(p => pkey(p) === tk && p.l && p.l.length >= 2) || null;
      forceKind = ui.quiz.target.kind && ui.quiz.target.kind !== 'mix' ? ui.quiz.target.kind : '';
      ui.quiz.fromWrong = !!only;
      ui.quiz.target = null;
      if (!only) toast('这道题对应的诗找不到了，已回到正常出题', 'warn');
    }

    const pool = quizPool().filter(p => p.l && p.l.length >= 2);
    if (!pool.length && !only) {
      toast(ui.quiz.scope === 'learned'
        ? '还没背过诗，先去今日计划背一首，再回来抽考'
        : '这个范围里还没有可出题的诗', 'warn');
      return;
    }
    // 干扰项优先从当前范围里取；范围是空的时候退到全库，避免只有 1 个选项
    const optPool = pool.length ? pool : flat().filter(p => p.l && p.l.length >= 2);

    let kind = forceKind || ui.quiz.kind;
    if (kind === 'mix') kind = pick(['which', 'opening', 'next']);

    let p, idx, q;
    if (kind === 'which') {
      p = only || pick(pool);
      idx = randInt(0, p.l.length - 1);
      const others = sample(optPool.filter(x => pkey(x) !== pkey(p) && x.t !== p.t), 3);
      const opts = shuffle([{ text: p.t + (p.q ? '（' + p.q + '）' : ''), ok: true },
        ...others.map(o => ({ text: o.t + (o.q ? '（' + o.q + '）' : ''), ok: false }))]);
      q = {
        typeLabel: '这句出自哪首诗',
        prompt: '「' + p.l[idx] + '」',
        sub: idx === 0 ? '提示：这是这首诗的第一句' : '提示：这是诗中的一句',
        options: opts,
        answerTitle: p.t,
        answerText: p.l.join(''),
        key: pkey(p), poem: p, kind: kind
      };
    } else if (kind === 'opening') {
      const cands = pool.filter(x => x.l.length >= 3);
      p = only || pick(cands.length ? cands : pool);
      const others = sample(optPool.filter(x => pkey(x) !== pkey(p) && x.l[0] !== p.l[0]), 3);
      const opts = shuffle([{ text: p.l[0], ok: true }, ...others.map(o => ({ text: o.l[0], ok: false }))]);
      q = {
        typeLabel: '哪一句是它的开头',
        prompt: '《' + p.t + '》' + (p.q ? '（' + p.q + '）' : ''),
        sub: p.a + ' · ' + p.d,
        options: opts,
        answerTitle: p.t,
        answerText: p.l.join(''),
        key: pkey(p), poem: p, kind: kind
      };
    } else {
      p = only || pick(pool.filter(x => x.l.length >= 2));
      idx = randInt(0, p.l.length - 2);
      const others = sample(optPool.filter(x => pkey(x) !== pkey(p)), 3);
      const opts = shuffle([{ text: p.l[idx + 1], ok: true },
        ...others.map(o => ({ text: o.l[randInt(0, o.l.length - 1)], ok: false }))]);
      q = {
        typeLabel: '接下一句',
        prompt: '「' + p.l[idx] + '」',
        sub: p.t + ' · ' + p.a,
        options: opts,
        answerTitle: p.t,
        answerText: p.l.join(''),
        key: pkey(p), poem: p, kind: kind
      };
    }
    ui.quiz.q = q;
    ui.quiz.answered = false;
    ui.quiz.chosen = -1;
    renderQuiz();
  }

  function answerQuiz(i) {
    const q = ui.quiz.q;
    if (!q || ui.quiz.answered) return;
    ui.quiz.answered = true;
    ui.quiz.chosen = i;
    const ok = !!q.options[i].ok;
    ui.quiz.count += 1;
    db.stats.quiz.n += 1;
    if (ok) {
      ui.quiz.right += 1; db.stats.quiz.ok += 1;
      // 从错题本点进来、这次答对了，就把它移出去
      if (ui.quiz.fromWrong && db.wrong[q.key]) {
        dropWrong(q.key);
        toast('答对了，这道从错题本移出', 'ok');
      }
    } else {
      recordWrong(q.key, q.kind);
      applyResult(q.key, 'again', { quiz: true });
    }
    ui.quiz.fromWrong = false;
    save();
    renderQuiz();
  }

  /* ---------------- 错题本 ---------------- */
  // 只记「哪一首、哪种题型、错了几次、上次哪天」，不存选项：
  // 重做时选项重新打乱，孩子没法靠记住位置蒙对。
  function recordWrong(key, kind) {
    const p = poemByKey(key);
    if (!p) return;
    // 与 applyResult 同一套判断：还没学过的诗不进错题本，
    // 否则错题本里会冒出一堆「从没背过」的要求重做
    const cur = db.progress[key];
    if (!cur || !cur.status || cur.status === 'new') return;
    const old = db.wrong[key] || {};
    db.wrong[key] = {
      d: todayStr(),
      kind: kind || old.kind || 'mix',
      miss: (old.miss || 0) + 1
    };
    // 最多留 40 首，超了淘汰错得最少、放得最久的
    const keys = Object.keys(db.wrong);
    if (keys.length > 40) {
      keys.sort((a, b) => (db.wrong[a].miss - db.wrong[b].miss) ||
        String(db.wrong[a].d).localeCompare(String(db.wrong[b].d)));
      keys.slice(0, keys.length - 40).forEach(k => { delete db.wrong[k]; });
    }
  }

  function wrongList() {
    return Object.keys(db.wrong || {}).map(k => {
      const w = db.wrong[k], p = poemByKey(k);
      if (!p) return null;
      return { key: k, poem: p, d: w.d, kind: w.kind || 'mix', miss: w.miss || 1 };
    }).filter(Boolean).sort((a, b) => (b.miss - a.miss) || String(b.d).localeCompare(String(a.d)));
  }

  function dropWrong(key) { delete db.wrong[key]; }

  const KIND_LABEL = { which: '这句是哪首诗', opening: '开头是哪句', next: '接下一句', mix: '混合题型' };

  function renderWrongCard() {
    const list = wrongList();
    let inner;
    if (!list.length) {
      inner = '<div class="wr-empty">还没有错题。抽考答错的题会攒在这里，重做答对一次就自动移出。</div>';
    } else {
      inner = '<div class="wrong-list">' + list.map(w => {
        const p = w.poem;
        return '<div class="wrong-row">' +
          '<div class="wr-main">' +
            '<b>' + dispTitle(p) + '</b>' +
            '<small>' + KIND_LABEL[w.kind] + ' · ' + p.a + '</small>' +
          '</div>' +
          '<span class="wr-miss">错 ' + w.miss + ' 次<em>' + String(w.d).slice(5) + '</em></span>' +
          '<button class="btn btn-sm" data-act="wrong-retry" data-key="' + escAttr(w.key) + '">重做</button>' +
          '<button class="btn btn-sm ghost" data-act="wrong-drop" data-key="' + escAttr(w.key) + '">移出</button>' +
        '</div>';
      }).join('') + '</div>';
    }
    return '<div class="card" style="margin-top:14px">' +
      '<div class="card-h"><h3>错题本</h3><span class="spacer"></span>' +
        '<span class="muted">' + (list.length ? '共 ' + list.length + ' 首 · 错得多的排前面' : '做对了就少一笔') + '</span>' +
        (list.length ? '<button class="btn btn-sm" data-act="wrong-clear">清空错题本</button>' : '') +
      '</div>' + inner + '</div>';
  }

  function retryWrong(key, kind) {
    // 直接进「抽考」页时，ui.quiz 可能还没被初始化过出题状态，先补齐
    if (!ui.quiz || !ui.quiz.scope) newQuiz();
    ui.quiz.q = null;
    ui.quiz.answered = false;
    ui.quiz.target = { key: key, kind: kind };
    nextQuestion();
  }

  function clearWrong() {
    if (!Object.keys(db.wrong || {}).length) return;
    if (!confirm('清空错题本？\n（只清「答错过哪些题」这份清单，背诵进度和复习计划都不动）')) return;
    pushSnapshot(slimSnapshot('清空错题本前'), profiles.current);
    db.wrong = {};
    save();
    renderQuiz();
    toast('错题本已清空', 'ok');
  }

  /* ---------------- 模拟考级流程 ---------------- */
  function startMock(size) {
    const st = db.settings;
    const lvId = mockLevelId();
    const list = flat().filter(p => p.levelId === lvId);
    if (!list.length) { toast('这级别没有诗', 'warn'); return; }
    let picked;
    if (size === 'all') picked = list.slice();
    else {
      const weak = list.filter(p => !isMastered(p));
      picked = sample(weak.length >= 10 ? weak : list, Math.min(10, list.length));
    }
    ui.mock = { list: picked, i: 0, reveal: false, res: [], levelId: lvId };
    renderMock();
  }

  function renderMock() {
    const m = ui.mock;
    if (!m) return;
    if (m.i >= m.list.length) return renderMockResult();
    const p = m.list[m.i];
    const lines = p.l && p.l.length ? p.l : ['（原文待补全）'];
    const html =
      '<div class="modal-h"><h3>' + levelById(m.levelId).name + ' 模拟考级</h3>' +
        '<span class="spacer"></span><span class="muted">' + (m.i + 1) + ' / ' + m.list.length + '</span>' +
        '<button class="x-btn" data-act="mock-close">×</button></div>' +
      '<div class="modal-b">' +
        (m.reveal
          ? '<div class="poem-sheet"><div class="ps-title">' + esc(p.t) + '</div><div class="ps-author">' + esc(p.d) + ' · ' + esc(p.a) + '</div>' +
            '<div class="poem-lines">' + lines.map(l => '<div class="line">' + esc(l) + '</div>').join('') + '</div></div>'
          : '<div class="poem-sheet" style="padding:52px 10px"><div class="ps-title" style="font-size:30px">' + esc(p.t) + '</div>' +
            '<div class="ps-author" style="margin-top:12px">' + esc(p.a) + ' · ' + esc(p.d) + '</div>' +
            '<div class="hint" style="margin-top:26px">先出声背一遍，再点下面看原文</div></div>') +
        (m.reveal
          ? '<div class="assess"><button class="btn a-again" data-act="mock-grade" data-r="again"><b>没背下来</b><span class="muted">进复习</span></button>' +
            '<button class="btn a-hard" data-act="mock-grade" data-r="hard"><b>卡了几处</b><span class="muted">再练</span></button>' +
            '<button class="btn a-good" data-act="mock-grade" data-r="good"><b>完整背出</b><span class="muted">通过</span></button>' +
            '<button class="btn a-easy" data-act="mock-grade" data-r="easy"><b>非常熟</b><span class="muted">免检</span></button></div>'
          : '<div class="row" style="justify-content:center;margin-top:24px"><button class="btn btn-primary" data-act="mock-reveal">看原文</button></div>') +
      '</div>';
    openModal(html);
  }

  function mockGrade(r) {
    const m = ui.mock;
    const p = m.list[m.i];
    applyResult(pkey(p), r, { quiz: true });
    m.res.push({ key: pkey(p), r: r });
    m.i += 1;
    m.reveal = false;
    renderMock();
  }

  function renderMockResult() {
    const m = ui.mock;
    const pass = m.res.filter(x => x.r === 'good' || x.r === 'easy').length;
    const total = m.list.length;
    const rate = Math.round(pass / total * 100);
    const weak = m.res.filter(x => x.r === 'again').map(x => poemByKey(x.key)).filter(Boolean);
    if (!m.logged) {
      db.stats.exams.push({ date: todayStr(), level: m.levelId, pass: pass, total: total });
      m.logged = true;
      save();
    }
    const html =
      '<div class="modal-h"><h3>考级结果</h3><span class="spacer"></span><button class="x-btn" data-act="mock-close">×</button></div>' +
      '<div class="modal-b">' +
        '<div class="poem-sheet" style="padding:26px 10px">' +
          '<div class="progress-ring" style="--p:' + rate + ';margin:0 auto"><span>' + rate + '%<small>通过率</small></span></div>' +
          '<div class="ps-title" style="font-size:22px;margin-top:16px">' + (rate >= 80 ? '可以报名了' : rate >= 60 ? '还差一点' : '继续打底子') + '</div>' +
          '<div class="hint" style="margin-top:8px">' + total + ' 首中通过 ' + pass + ' 首' +
            (weak.length ? '，' + weak.length + ' 首需要重来' : '') + '</div>' +
        '</div>' +
        (weak.length ? '<div class="answer-reveal"><div class="ar-t">需要重点攻的诗</div><div class="ar-poem">' +
          weak.map(p => esc(dispTitle(p))).join('　') + '</div></div>' : '') +
      '</div>' +
      '<div class="modal-f"><button class="btn btn-primary" data-act="mock-close">完成</button></div>';
    openModal(html);
  }

  /* ---------------- 模态 ---------------- */
  function openModal(html, wide) {
    $('#modalRoot').innerHTML =
      '<div class="modal-mask" data-act="mask"><div class="modal' + (wide ? ' wide' : '') + '" data-stop="1">' + html + '</div></div>';
  }
  function closeModal() { $('#modalRoot').innerHTML = ''; ui.recite = null; ui.read = null; }

  function toast(msg, kind) {
    const el = $('#toast');
    el.innerHTML = '<div class="t ' + (kind || '') + '">' + esc(msg) + '</div>';
    el.className = 'show';
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.className = ''; }, 2400);
  }

  /* ---------------- 事件 ---------------- */
  document.addEventListener('click', function (e) {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    if (el.dataset.act === 'mask' && e.target === el) { ui.read ? closeRead() : closeModal(); return; }
    const act = el.dataset.act;

    switch (act) {
      case 'nav': stopAudio(); ui.view = el.dataset.view; setHash(ui.view); render(); break;
      case 'goto': stopAudio(); ui.view = el.dataset.view; setHash(ui.view); render(); break;
      case 'graph-author-btn': {
        const g = graphEnsure(); g.author = el.dataset.author; g.sel = { type: 'author' };
        renderGraph(); break;
      }
      case 'graph-node': {
        const g = graphEnsure(), t = el.dataset.type;
        if (t === 'person') g.sel = { type: 'person', id: el.dataset.id };
        else if (t === 'poem') g.sel = { type: 'poem', id: el.dataset.id };
        else g.sel = { type: 'author' };
        renderGraph(); break;
      }
      case 'graph-focus': {
        const g = graphEnsure(); g.author = el.dataset.author; g.sel = { type: 'author' };
        renderGraph(); break;
      }
      case 'graph-to-library': {
        ui.q = el.dataset.author || ''; ui.level = 'all'; ui.state = 'all';
        stopAudio(); ui.view = 'library'; setHash('library'); render(); break;
      }
      case 'level': {
        const lvId = el.dataset.level;
        if (db.settings.mode === 'exam') {
          if (lvId === db.settings.examLevel) return;
          db.settings.examLevel = lvId;
          delete db.plans[todayStr()];
          save(); render();
          toast('考级目标已切到「' + levelById(lvId).name + '」', 'ok');
          return;
        }
        ui.level = lvId; render(); break;
      }
      case 'fs':
        db.settings.fontScale = Number(el.dataset.v) || 1.12;
        save(); render(); break;
      case 'filter-state': ui.state = el.value; render(); break;

      case 'open-poem': openRecite(el.dataset.key); break;
      case 'audio':
        playPoem(el.dataset.audioKey, { slow: el.dataset.slow === '1', restart: el.dataset.slow === '1' });
        break;
      case 'pron-list': openPronList(); break;
      case 'recite': {
        const p = poemByKey(el.dataset.key);
        if (p) { if (statusOf(p) === 'new') prog(pkey(p)).status = 'learning'; save(); }
        openRecite(el.dataset.key, el.dataset.task);
        break;
      }
      case 'task-done': completeTask(el.dataset.task); break;
      case 'regen': {
        ensurePlan(todayStr(), true);
        db.lastMergeN = 0; save();
        toast('今日计划已重排', 'ok');
        render();
        break;
      }
      case 'recite-hint': ui.recite.mode = 'hint'; renderRecite(); break;
      case 'recite-step':
        ui.recite.mode = 'step';
        ui.recite.reveal = Math.min((ui.recite.reveal || 0) + 1, linesOf(poemByKey(ui.recite.key)).length);
        renderRecite();
        break;
      case 'read': openRead(el.dataset.key, el.dataset.from || 'library'); break;
      case 'read-close': closeRead(); break;
      case 'recite-all': ui.recite.mode = 'all'; renderRecite(); break;
      case 'grade': gradeRecite(el.dataset.r); break;
      case 'to-mastered': markMastered(ui.recite.key); closeModal(); toast('已标记为已掌握', 'ok'); render(); break;
      case 'to-review': markReview(ui.recite.key); closeModal(); toast('已放进复习队列', 'ok'); render(); break;
      case 'close': closeModal(); break;
      case 'mode':
        if (el.dataset.mode === 'exam') openExamLevelPicker(db.settings.mode === 'exam');
        else setMode('daily');
        break;
      case 'pick-exam-level': openExamLevelPicker(true); break;
      case 'exam-level': setMode('exam', el.dataset.level); break;
      case 'ep-save': savePoemEdit(el.dataset.key); break;
      case 'cat-apply': applyCatalogImport(); break;

      case 'profiles': openProfilePicker(); break;
      case 'profile-use': {
        if (useProfile(el.dataset.id)) {
          closeModal();
          render();
          toast('已切换到「' + curName() + '」，进度各自独立', 'ok');
        }
        break;
      }
      case 'profile-add': {
        const nm = prompt('新使用者叫什么名字？\n（建议用孩子的小名，最多 8 个字）', '');
        if (nm == null) break;
        const name = addProfile(nm);
        closeModal();
        render();
        openProfilePicker();
        toast('已新建「' + name + '」，从零开始', 'ok');
        break;
      }
      case 'profile-rename': {
        const p = profiles.list.find(x => x.id === el.dataset.id);
        if (!p) break;
        const nm = prompt('改成什么名字？', p.name);
        if (nm == null) break;
        renameProfile(p.id, nm);
        closeModal();
        render();
        openProfilePicker();
        break;
      }
      case 'profile-del': {
        if (deleteProfile(el.dataset.id)) {
          closeModal();
          render();
          openProfilePicker();
          toast('使用者已删除', 'warn');
        }
        break;
      }

      case 'quiz-tab': ui.quiz = ui.quiz || {}; ui.quiz.tab = el.dataset.tab; renderQuiz(); break;
      case 'quiz-start': nextQuestion(); break;
      case 'answer': answerQuiz(Number(el.dataset.i)); break;
      case 'quiz-next': nextQuestion(); break;
      case 'quiz-stop': newQuiz(); renderQuiz(); break;
      case 'quiz-reveal': {
        if (!ui.quiz.q) return;
        ui.quiz.answered = true; ui.quiz.chosen = -1;
        recordWrong(ui.quiz.q.key, ui.quiz.q.kind);
        applyResult(ui.quiz.q.key, 'again', { quiz: true });
        ui.quiz.fromWrong = false;
        db.stats.quiz.n += 1; save();
        renderQuiz();
        break;
      }
      case 'wrong-retry': retryWrong(el.dataset.key, (db.wrong[el.dataset.key] || {}).kind); break;
      case 'wrong-drop': {
        dropWrong(el.dataset.key);
        save(); renderQuiz();
        toast('已移出错题本', 'ok');
        break;
      }
      case 'wrong-clear': clearWrong(); break;
      case 'mock-start': startMock(el.dataset.size); break;
      case 'mock-level': ui.mockLevel = el.dataset.level; renderQuiz(); break;
      case 'mock-reveal': ui.mock.reveal = true; renderMock(); break;
      case 'mock-grade': mockGrade(el.dataset.r); break;
      case 'mock-close': ui.mock = null; closeModal(); render(); break;

      case 'snapshot-now': snapshotNow(); break;
      case 'restore-backup': restoreBackup(Number(el.dataset.idx)); break;
      case 'export': exportData(); break;
      case 'import': importData(); break;
      case 'export-family': exportFamily(); break;
      case 'import-family': importFamily(); break;
      case 'pack-import': {
        const pk = packagedPack();
        closeModal();
        if (pk) applyFamilyPack(pk);
        break;
      }
      case 'pack-decline': {
        const pk = packagedPack();
        try { if (pk) localStorage.setItem(PACK_DECLINE_KEY, String(pk.exportedAt || '')); } catch (e) {}
        closeModal();
        break;
      }
      case 'export-catalog': exportCatalog(); break;
      case 'import-catalog': importCatalog(); break;
      case 'rebuild-catalog': rebuildCatalog(); break;
      case 'edit-poem': editPoem(el.dataset.key); break;
      case 'rollover': rollover(); break;
      case 'level-up': {
        const i = levelIndex(db.settings.currentLevel);
        const nx = levels()[i + 1];
        if (!nx) { toast('已经是最后一级了', 'warn'); break; }
        db.settings.currentLevel = nx.id;
        delete db.plans[todayStr()];
        save(); render();
        toast('已切到「' + nx.name + '」', 'ok');
        break;
      }
      case 'reset': resetAll(); break;
      case 'notify-perm': askNotify(); break;
      default: break;
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = e.target && e.target.closest ? e.target.closest('[data-act="graph-node"]') : null;
    if (!el) return;
    e.preventDefault();
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  document.addEventListener('input', function (e) {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    if (el.dataset.act === 'search') {
      ui.q = el.value;
      const box = $('.poem-grid');
      if (box) {
        const list = filteredPoems();
        box.innerHTML = list.map(poemCardHTML).join('');
      }
      return;
    }
  });

  document.addEventListener('change', function (e) {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    if (act === 'set') {
      db.settings[el.dataset.k] = el.value;
      // 级别变了，当天计划要按新范围重排
      if (el.dataset.k === 'examLevel' || el.dataset.k === 'currentLevel') delete db.plans[todayStr()];
      save(); render();
    }
    else if (act === 'set-num') { db.settings[el.dataset.k] = Number(el.value); save(); refreshPlanPreview(el); }
    else if (act === 'set-pct') { db.settings[el.dataset.k] = Number(el.value) / 100; save(); refreshPlanPreview(el); }
    else if (act === 'toggle-remind') { db.settings.remindOn = el.checked; save(); }
    else if (act === 'toggle-autobackup') { db.settings.autoBackup = el.checked; save(); render(); }
    else if (act === 'exam-date') { db.settings.examDate = el.value; save(); render(); }
    else if (act === 'quiz-scope') { newQuiz(); ui.quiz.scope = el.value; renderQuiz(); }
    else if (act === 'quiz-kind') { newQuiz(); ui.quiz.kind = el.value; renderQuiz(); }
    else if (act === 'graph-author') {
      const g = graphEnsure(); g.author = el.value; g.sel = { type: 'author' };
      renderGraph();
    }
  });

  function refreshPlanPreview(el) {
    const wrap = el.closest('.slider-row');
    if (wrap) {
      const out = wrap.querySelector('output');
      const k = el.dataset.k;
      if (out) out.textContent = k === 'reviewRatio' ? Math.round(db.settings[k] * 100) + '%' : db.settings[k] + (k === 'previewEveryDays' ? ' 天' : '');
    }
    const prev = $('#weekPreview');
    if (prev) prev.innerHTML = weekPreviewHTML();
  }

  function poemCardHTML(p) {
    const s = statusOf(p);
    const info = db.progress[pkey(p)];
    return '<div class="poem-card ' + s + '" data-act="open-poem" data-key="' + esc(pkey(p)) + '">' +
      '<div class="pc-title">' + esc(p.t) + (p.q ? '<span class="muted" style="font-size:11px">' + esc(p.q) + '</span>' : '') +
        '<span class="pc-spk">' + spkBtn(pkey(p)) + '</span></div>' +
      '<div class="pc-author">' + esc(p.a) + ' · ' + esc(p.d) + ' · ' + esc(p.levelName) + '</div>' +
      '<div class="pc-line">' + esc((p.l || []).join('')) + '</div>' +
      '<div class="pc-foot"><span class="tag tag-' + STATUS[s].cls + '">' + STATUS[s].label + '</span>' +
        (info && info.next ? '<span class="muted" style="font-size:11px">下次 ' + info.next.slice(5) + '</span>' : '') +
        (readingOf(p) ? '<span class="spacer" style="flex:1"></span>' +
          '<span class="pc-read" data-act="read" data-key="' + esc(pkey(p)) + '" data-from="library" title="读懂这一首">读懂</span>' : '') +
      '</div></div>';
  }

  /* ---------------- 模式 ---------------- */
  function setMode(m, levelId) {
    stopAudio();
    const st = db.settings;
    if (levelId) st.examLevel = levelId;
    st.mode = m;
    delete db.plans[todayStr()];
    save();
    closeModal();
    ui.view = 'today'; setHash('today');
    render();
    toast(m === 'exam'
      ? '考级模式：只练「' + levelById(st.examLevel).name + '」'
      : '已回到日常模式', 'ok');
  }

  function openExamLevelPicker(alreadyExam) {
    const cur = db.settings.examLevel;
    const cards = levels().map(lv => {
      const s = levelStat(lv.id);
      const pct = s.total ? Math.round(s.mastered / s.total * 100) : 0;
      return '<button class="lp' + (lv.id === cur ? ' on' : '') + '" data-act="exam-level" data-level="' + lv.id + '">' +
        '<div class="lp-n">' + esc(lv.name) + ' <small>' + esc(lv.seg || '') + ' · ' + s.total + ' 首</small></div>' +
        '<div class="lp-s">已掌握 ' + s.mastered + ' / ' + s.total + '（' + pct + '%）</div>' +
        '<div class="lp-bar"><i style="width:' + pct + '%"></i></div>' +
      '</button>';
    }).join('');

    openModal(
      '<div class="modal-h"><h3>' + (alreadyExam ? '换考级级别' : '选择考级级别') + '</h3>' +
        '<span class="spacer"></span><button class="x-btn" data-act="close">×</button></div>' +
      '<div class="modal-b">' +
        '<div class="hint">选好之后，考级模式下的<b>今日任务、诗库、抽考、模拟考级</b>都只在这一级内，不会抽到别级的诗。选错了随时在右上角「换级别」改。</div>' +
        '<div class="level-pick">' + cards + '</div>' +
      '</div>' +
      '<div class="modal-f"><button class="btn" data-act="close">取消</button></div>',
      true
    );
  }

  /* ---------------- 数据与目录 ---------------- */
  function download(name, text) {
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  }

  function exportData() {
    const who = curName().replace(/[\/\\:*?"<>|]/g, '');
    download('古诗背诵备份-' + who + '-' + todayStr() + '.json', JSON.stringify(db, null, 2));
    db.settings.lastExport = todayStr();
    save();
    toast('已导出「' + who + '」的备份', 'ok');
  }

  function exportCatalog() {
    download('古诗目录-' + todayStr() + '.json', JSON.stringify(db.catalog, null, 2));
    toast('已导出目录', 'ok');
  }

  function importData() {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.json';
    inp.onchange = () => {
      const f = inp.files[0]; if (!f) return;
      const rd = new FileReader();
      rd.onload = () => {
        try {
          const d = JSON.parse(rd.result);
          if (d && d.kind === FAMILY_PACK_KIND) { applyFamilyPack(d); return; }
          if (!d.catalog || !d.catalog.levels) throw new Error('不是有效的备份文件');
          if (!confirm('导入会覆盖「' + curName() + '」当前的全部进度，确定？\n（其他使用者的数据不受影响，覆盖前的进度会自动留一份快照）')) return;
          autoSnapshot('导入前快照', true);
          db = d;
          db.settings = Object.assign(defaultDB().settings, db.settings || {});
          invalidateFlat();
          save(); render();
          toast('备份已导入', 'ok');
        } catch (err) { toast('导入失败：' + err.message, 'warn'); }
      };
      rd.readAsText(f);
    };
    inp.click();
  }

  /* ---------------- 全家学习记录（多使用者打包） ----------------
   * 一台电脑上所有使用者的记录 + 各自快照打成一个 JSON：
   * 换电脑 / 清缓存 / 留档时一次带走、一次导回。
   * 导入按「id 相同或名字相同」对应，覆盖前给本机的人留快照。
   * ------------------------------------------------ */
  const FAMILY_PACK_KIND = 'gushi_family';
  const PACK_DECLINE_KEY = 'gushi_pack_declined_v1';

  function packStatOf(d) {
    const pr = (d && d.progress) || {};
    let mastered = 0, learned = 0, reps = 0, lastDay = '';
    Object.keys(pr).forEach(k => {
      const x = pr[k] || {};
      const n = x.reps || 0;
      reps += n;
      if (x.status === 'mastered') mastered += 1;
      if (n > 0 || (x.hist && x.hist.length)) {
        learned += 1;
        const h = (x.hist || [])[x.hist.length - 1];
        const hd = (h && h.d) || x.last || '';
        if (hd && hd > lastDay) lastDay = hd;
      }
    });
    return { mastered: mastered, learned: learned, reps: reps, lastDay: lastDay };
  }

  function collectFamilyPack() {
    save();
    const pack = {
      kind: FAMILY_PACK_KIND,
      version: 1,
      app: 'gushi-v3.3',
      exportedAt: new Date().toISOString(),
      current: profiles.current,
      profiles: []
    };
    profiles.list.forEach(p => {
      let d = null, bk = [];
      try {
        if (p.id === profiles.current) d = JSON.parse(JSON.stringify(db));
        else {
          const raw = localStorage.getItem(dbKeyFor(p.id));
          d = raw ? JSON.parse(raw) : null;
        }
      } catch (e) { d = null; }
      try {
        const braw = localStorage.getItem(backupKeyFor(p.id));
        bk = braw ? JSON.parse(braw) : [];
      } catch (e) { bk = []; }
      pack.profiles.push({
        id: p.id, name: p.name, created: p.created || '', last: p.last || '',
        db: d, backups: Array.isArray(bk) ? bk.slice(-BACKUP_KEEP) : []
      });
    });
    return pack;
  }

  function exportFamily() {
    const pack = collectFamilyPack();
    const today = todayStr();
    pack.profiles.forEach(p => { if (p.db && p.db.settings) p.db.settings.lastExport = today; });
    db.settings.lastExport = today;
    save();
    pack.profiles.forEach(p => {
      if (p.id === profiles.current) return;
      try {
        const raw = localStorage.getItem(dbKeyFor(p.id));
        if (!raw) return;
        const d = JSON.parse(raw);
        d.settings = Object.assign(d.settings || {}, { lastExport: today });
        localStorage.setItem(dbKeyFor(p.id), JSON.stringify(d));
      } catch (e) { /* 单人写不进不影响整包导出 */ }
    });
    const n = pack.profiles.length;
    const m = pack.profiles.reduce((a, p) => a + packStatOf(p.db).mastered, 0);
    download('古诗全家学习记录-' + today + '.json', JSON.stringify(pack, null, 2));
    toast('已导出 ' + n + ' 位学习者的记录（共掌握 ' + m + ' 首）', 'ok');
    render();
  }

  function importFamily() { importData(); }

  function famToast(kind, msg) { toast(msg, kind); }

  function applyFamilyPack(pack) {
    if (!pack || pack.kind !== FAMILY_PACK_KIND || !Array.isArray(pack.profiles) || !pack.profiles.length) {
      famToast('warn', '这不是全家学习记录文件'); return false;
    }
    save();
    const plan = [];
    const usedIds = new Set(profiles.list.map(x => x.id));
    pack.profiles.forEach(src => {
      if (!src || !src.db) return;
      const nm = String(src.name || '').trim().slice(0, 8) || '同学';
      const hit = profiles.list.find(x => x.id === src.id) || profiles.list.find(x => x.name === nm);
      let tid;
      if (hit) tid = hit.id;
      else {
        tid = String(src.id || '').trim() || ('p' + Date.now().toString(36) + randInt(10, 99));
        if (usedIds.has(tid)) tid = 'p' + Date.now().toString(36) + randInt(10, 99);
        usedIds.add(tid);
      }
      plan.push({ src: src, name: nm, targetId: tid, existing: !!hit });
    });
    if (!plan.length) { famToast('warn', '文件里没有可导入的记录'); return false; }

    const lines = plan.map(x => {
      const st = packStatOf(x.src.db);
      return '· ' + x.name + '：掌握 ' + st.mastered + ' 首 / 学过 ' + st.learned + ' 首' + (x.existing ? '（覆盖本机同名记录）' : '（新建）');
    });
    if (!confirm('导入这份全家学习记录？\n\n' + lines.join('\n') + '\n\n覆盖前会自动给本机每位学习者留一份快照，不满意还能退回来。')) return false;

    // 1) 覆盖前留档（必须在写回之前读原始数据）
    plan.forEach(x => { if (x.existing) snapshotRawProfile(x.targetId, '导入全家记录前快照'); });

    // 2) 写回每位学习者
    plan.forEach(x => {
      const base = defaultDB();
      const d = Object.assign(base, x.src.db);
      d.settings = Object.assign(defaultDB().settings, x.src.db.settings || {});
      d.stats = Object.assign({ quiz: { n: 0, ok: 0 }, exams: [] }, x.src.db.stats || {});
      d.progress = x.src.db.progress || {};
      d.orphans = x.src.db.orphans || {};
      d.plans = x.src.db.plans || {};
      d.wrong = x.src.db.wrong || {};
      if (!d.catalog || !d.catalog.levels) d.catalog = JSON.parse(JSON.stringify(window.DEFAULT_CATALOG));
      try { localStorage.setItem(dbKeyFor(x.targetId), JSON.stringify(d)); } catch (e) {}
      if (Array.isArray(x.src.backups) && x.src.backups.length) {
        const old = readBackups(x.targetId);
        const seen = {};
        const merged = [];
        old.concat(x.src.backups).forEach(b => {
          if (!b || !b.at) return;
          const k = b.at + '|' + (b.label || '');
          if (seen[k]) return;
          seen[k] = 1; merged.push(b);
        });
        merged.sort((a, b) => (a.at || 0) - (b.at || 0));
        writeBackups(merged, x.targetId);
      }
      const pf = profiles.list.find(y => y.id === x.targetId);
      if (pf) {
        pf.name = x.name;
        pf.last = x.src.last || pf.last || todayStr();
      } else {
        profiles.list.push({ id: x.targetId, name: x.name, created: x.src.created || todayStr(), last: x.src.last || todayStr() });
      }
    });

    // 3) 切到压缩包里当前那个人（对得上就切，对不上就切第一位）
    const want = plan.find(x => x.src.id === pack.current);
    profiles.current = want ? want.targetId : plan[0].targetId;
    saveProfiles(profiles);
    db = loadDB();
    resetUIForSwitch();
    newQuiz();
    closeModal();
    render();
    famToast('ok', '已导入 ' + plan.length + ' 位学习者的记录');
    return true;
  }

  function packagedPack() {
    const p = window.GUSHI_PACKAGED_RECORDS;
    if (!p || p.kind !== FAMILY_PACK_KIND || !Array.isArray(p.profiles) || !p.profiles.length) return null;
    return p;
  }

  function localHasRecord() {
    try {
      for (let i = 0; i < profiles.list.length; i++) {
        const id = profiles.list[i].id;
        const raw = id === profiles.current ? JSON.stringify(db) : localStorage.getItem(dbKeyFor(id));
        if (!raw) continue;
        const d = JSON.parse(raw);
        if (d && d.progress && Object.keys(d.progress).length) return true;
      }
    } catch (e) { /* 读不了就当没有 */ }
    return false;
  }

  // 这份文件夹自带记录（records.js），而本机浏览器里一条记录都没有时，问一句要不要导入
  function offerPackagedRecords() {
    const pack = packagedPack();
    if (!pack) return;
    if (localHasRecord()) return;
    try { if (localStorage.getItem(PACK_DECLINE_KEY) === String(pack.exportedAt || '')) return; } catch (e) {}
    let when = '';
    try { const t = new Date(pack.exportedAt).getTime(); if (isFinite(t)) when = fmtStamp(t); } catch (e) {}
    const rows = pack.profiles.map(p => {
      const st = packStatOf(p.db);
      return '<div class="pk-row"><div class="pk-main"><b>' + esc(p.name) + '</b>' +
        '<small>已掌握 ' + st.mastered + ' 首 · 学过 ' + st.learned + ' 首' + (st.lastDay ? ' · 最近 ' + esc(st.lastDay) : '') + '</small></div></div>';
    }).join('');
    openModal(
      '<div class="modal-h"><h3>发现打包的学习记录</h3><span class="spacer"></span><button class="x-btn" data-act="pack-decline">×</button></div>' +
      '<div class="modal-b">' +
        '<div class="hint">这份文件夹里带着 ' + pack.profiles.length + ' 位学习者的记录' + (when ? '（' + esc(when) + ' 导出）' : '') +
          '，当前浏览器里还没有学习记录。要导入吗？</div>' +
        '<div class="pk-list">' + rows + '</div>' +
        '<div class="hint">导入后各人的进度、计划、错题本和自动快照都会一起恢复。点「暂不导入」不会改动任何东西。</div>' +
      '</div>' +
      '<div class="modal-f"><button class="btn" data-act="pack-decline">暂不导入</button>' +
        '<button class="btn btn-primary" data-act="pack-import">导入这些记录</button></div>'
    );
  }

  function importCatalog() {
    openModal(
      '<div class="modal-h"><h3>导入目录</h3><span class="spacer"></span><button class="x-btn" data-act="close">×</button></div>' +
      '<div class="modal-b">' +
        '<div class="hint">粘贴 JSON，格式：<br><code>{"name":"...","levels":[{"id":"L1","name":"一级","seg":"初级","poems":[{"t":"春晓","a":"孟浩然","d":"唐","l":["春眠不觉晓，"]}]}]}</code></div>' +
        '<textarea id="catInput" style="width:100%;height:220px;margin-top:10px;padding:10px;border:1px solid var(--line);border-radius:10px;font-family:ui-monospace,monospace;font-size:12px" placeholder="在这里粘贴目录 JSON"></textarea>' +
        '<div class="hint" style="margin-top:8px">导入后按「题目+作者」匹配旧进度，能对上的不丢；对不上的进「待归档」。</div>' +
      '</div>' +
      '<div class="modal-f"><button class="btn" data-act="close">取消</button>' +
        '<button class="btn btn-primary" data-act="cat-apply">导入并合并</button></div>'
    );
  }

  function applyCatalogImport() {
    const raw = $('#catInput') ? $('#catInput').value : '';
    let data;
    try { data = JSON.parse(raw); } catch (e) { toast('JSON 格式有误', 'warn'); return; }
    if (!data.levels || !Array.isArray(data.levels)) { toast('缺少 levels 数组', 'warn'); return; }
    autoSnapshot('换目录前快照', true);

    const oldKeys = new Set(flat().map(pkey));
    invalidateFlat();
    db.catalog = data;
    db.catalogSource = 'imported';
    db.catalog.version = data.version || ('import-' + Date.now());
    invalidateFlat();

    const newKeys = new Set(flat().map(pkey));
    let added = 0, removed = 0;
    newKeys.forEach(k => { if (!oldKeys.has(k)) added++; });
    oldKeys.forEach(k => { if (!newKeys.has(k)) removed++; });

    // 移除的诗，进度转入待归档
    oldKeys.forEach(k => {
      if (!newKeys.has(k) && db.progress[k]) { db.orphans[k] = db.progress[k]; delete db.progress[k]; }
    });
    // 归档里如果又回来了，恢复
    Object.keys(db.orphans).forEach(k => { if (newKeys.has(k) && !db.progress[k]) { db.progress[k] = db.orphans[k]; delete db.orphans[k]; } });

    // 修正当前级别引用
    if (!levels().some(l => l.id === db.settings.currentLevel)) db.settings.currentLevel = levels()[0].id;
    if (!levels().some(l => l.id === db.settings.examLevel)) db.settings.examLevel = levels()[0].id;

    delete db.plans[todayStr()];
    save(); closeModal(); render();
    toast('目录已更新：新增 ' + added + ' 首，移除 ' + removed + ' 首，进度已保留', 'ok');
  }

  function rebuildCatalog() {
    if (!confirm('恢复为内置目录？自定义的目录内容会被替换，进度按题目尽量保留。')) return;
    autoSnapshot('恢复目录前快照', true);
    const oldKeys = new Set(flat().map(pkey));
    db.catalog = JSON.parse(JSON.stringify(window.DEFAULT_CATALOG));
    db.catalogSource = 'default';
    invalidateFlat();
    const newKeys = new Set(flat().map(pkey));
    oldKeys.forEach(k => { if (!newKeys.has(k) && db.progress[k]) { db.orphans[k] = db.progress[k]; delete db.progress[k]; } });
    Object.keys(db.orphans).forEach(k => { if (newKeys.has(k) && !db.progress[k]) { db.progress[k] = db.orphans[k]; delete db.orphans[k]; } });
    delete db.plans[todayStr()];
    save(); render();
    toast('已恢复内置目录', 'ok');
  }

  function editPoem(key) {
    const p = poemByKey(key);
    if (!p) return;
    openModal(
      '<div class="modal-h"><h3>编辑 · ' + esc(p.t) + '</h3><span class="spacer"></span><button class="x-btn" data-act="close">×</button></div>' +
      '<div class="modal-b">' +
        '<div class="field" style="margin-bottom:10px"><label>题目</label><input type="text" id="epT" value="' + esc(p.t) + '"></div>' +
        '<div class="field" style="margin-bottom:10px"><label>作者</label><input type="text" id="epA" value="' + esc(p.a) + '"></div>' +
        '<div class="field" style="margin-bottom:10px"><label>朝代</label><input type="text" id="epD" value="' + esc(p.d) + '"></div>' +
        '<div class="field"><label>诗句（一行一句）</label><textarea id="epL" style="height:160px;padding:10px;border:1px solid var(--line);border-radius:10px;font-family:var(--serif);font-size:14px">' + esc((p.l || []).join('\n')) + '</textarea></div>' +
      '</div>' +
      '<div class="modal-f"><button class="btn" data-act="close">取消</button>' +
        '<button class="btn btn-primary" data-act="ep-save" data-key="' + esc(key) + '">保存</button></div>',
      true
    );
  }

  function savePoemEdit(key) {
    const lv = levels().find(l => l.poems.some(p => pkey(p) === key));
    if (!lv) return;
    const idx = lv.poems.findIndex(p => pkey(p) === key);
    const old = lv.poems[idx];
    const nt = $('#epT').value.trim() || old.t;
    const na = $('#epA').value.trim() || old.a;
    const nd = $('#epD').value.trim() || old.d;
    const nl = $('#epL').value.split('\n').map(s => s.trim()).filter(Boolean);
    const nk = norm(nt) + '@' + norm(na) + '@' + norm(old.q || '');
    lv.poems[idx] = Object.assign({}, old, { t: nt, a: na, d: nd, l: nl });
    if (nk !== key && db.progress[key]) { db.progress[nk] = db.progress[key]; delete db.progress[key]; }
    invalidateFlat();
    db.catalog.version = 'edit-' + Date.now();
    save(); closeModal(); render();
    toast('已保存', 'ok');
  }

  function rollover() {
    const t = todayStr(), m = addDays(t, 1);
    const plan = db.plans[t] || [];
    const left = plan.filter(x => !x.done);
    if (!left.length) { toast('今天没有未完成的任务', 'warn'); return; }
    const next = db.plans[m] || [];
    const have = new Set(next.map(x => x.key + '|' + x.type));
    left.forEach(x => { if (!have.has(x.key + '|' + x.type)) next.push(Object.assign({}, x, { id: m + '-' + x.type + '-' + x.key })); });
    db.plans[m] = next;
    db.plans[t] = plan.filter(x => x.done);
    save();
    toast('已顺延 ' + left.length + ' 项到明天', 'ok');
    render();
  }

  function resetAll() {
    if (!confirm('清空「' + curName() + '」的全部背诵进度和计划？\n目录保留，其他使用者的数据不受影响。清空前会自动留一份快照，可在「自动备份」里恢复。')) return;
    autoSnapshot('清空前快照', true);
    const cat = db.catalog, src = db.catalogSource;
    db = defaultDB();
    db.catalog = cat; db.catalogSource = src;
    invalidateFlat(); save(); render();
    toast('「' + curName() + '」的进度已清空', 'warn');
  }

  /* ---------------- 提醒 ---------------- */
  function askNotify() {
    if (!('Notification' in window)) { toast('这个浏览器不支持桌面通知', 'warn'); return; }
    Notification.requestPermission().then(p => {
      toast(p === 'granted' ? '已允许桌面通知' : '没有授权，页面内仍会提示', p === 'granted' ? 'ok' : 'warn');
    });
  }

  function checkRemind() {
    const st = db.settings;
    if (!st.remindOn) return;
    const now = new Date();
    const hm = pad(now.getHours()) + ':' + pad(now.getMinutes());
    if (hm !== st.remindTime) return;
    if (db.lastRemind === todayStr()) return;
    const due = dueList(todayStr(), planScope()).length;
    const plan = db.plans[todayStr()] || [];
    const left = plan.filter(t => !t.done).length;
    if (!due && !left) return;
    db.lastRemind = todayStr(); save();
    const msg = '今天还有 ' + (left || due) + ' 项没完成' + (due ? '，其中 ' + due + ' 首到期复习' : '');
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification('古诗背诵工作台', { body: msg });
    }
    toast(msg, 'warn');
  }

  /* ---------------- 启动 ---------------- */
  // 关键：Chrome 在 file:// 下按「完整 URL」给 localStorage 分区，
  // index.html 与 index.html#plan 是两份互不可见的存储。
  // 所以以文件方式打开时：地址必须干净，页面内导航也不写 hash，否则进度会"凭空消失"。
  if (IS_FILE && (location.search || location.hash)) {
    location.replace(location.pathname);
    return;
  }
  const startHash = (location.hash || '').replace('#', '');
  if (!IS_FILE && NAV.some(n => n.id === startHash)) ui.view = startHash;
  if (!IS_FILE) window.addEventListener('hashchange', function () {
    const h = (location.hash || '').replace('#', '');
    if (NAV.some(n => n.id === h) && h !== ui.view) { ui.view = h; render(); }
  });
  newQuiz();
  autoSnapshot('每日自动备份');
  render();
  offerPackagedRecords();
  setInterval(checkRemind, 30000);
  setInterval(function () {
    // 跨天自动换计划
    if (db.settings.lastDay !== todayStr()) {
      db.settings.lastDay = todayStr();
      save();
      if (ui.view === 'today') render();
    }
  }, 60000);

  window.__gushi = { db: () => db, flat: flat, buildPlanFor: buildPlanFor, audio: () => AUDIO };
})();
