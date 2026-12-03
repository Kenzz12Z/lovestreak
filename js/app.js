/* LoveStreak Frontend Controller (GitHub Pages + Supabase Edition) */
(() => {
  const BUCKET = "lovestreak-photos";

  const state = {
    supabase: null,
    user: null,
    coupleStatus: null,
    photos: [],
    signedUrlMap: {},
    photoFilter: "all",
    composerBlob: null,
    composerAnalysis: null,
    enrollBlob: null,
    enrollDescriptor: null,
    composerStream: null,
    enrollStream: null,
    composerCam: { facingMode: "user", mirror: true },
    enrollCam: { facingMode: "user", mirror: true },
    regOpenedAt: Date.now(),
    regCaptchaExpected: 0,
    cropImg: null,
    cropZoom: 1,
    cropPanX: 0,
    cropPanY: 0,
    cropDragging: false,
    cropDragStartX: 0,
    cropDragStartY: 0,
  };

  const CROP_SIZE = 280;

  const REG_HISTORY_KEY = "lovestreak_reg_history";
  const REG_COOLDOWN_MS = 60 * 1000;
  const REG_DAILY_LIMIT = 3;
  const REG_WINDOW_MS = 24 * 60 * 60 * 1000;

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function makeUuid() {
    if (crypto?.randomUUID) return crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 3500);
  }

  function showAlert(el, msg, type = "error") {
    if (!msg) {
      el.classList.add("hidden");
      return;
    }
    el.className = `alert alert-${type}`;
    el.textContent = msg;
    el.classList.remove("hidden");
  }

  function refreshRegCaptcha() {
    const a = 2 + Math.floor(Math.random() * 8);
    const b = 1 + Math.floor(Math.random() * 9);
    state.regCaptchaExpected = a + b;
    const qEl = $("regCaptchaQuestion");
    const aEl = $("regCaptchaAnswer");
    if (qEl) qEl.textContent = `Berapa hasil ${a} + ${b} ?`;
    if (aEl) aEl.value = "";
  }

  function getRegHistory() {
    try {
      const raw = JSON.parse(localStorage.getItem(REG_HISTORY_KEY) || "[]");
      if (!Array.isArray(raw)) return [];
      const cutoff = Date.now() - REG_WINDOW_MS;
      return raw.filter((ts) => typeof ts === "number" && ts > cutoff);
    } catch {
      return [];
    }
  }

  function checkDeviceRegCooldown() {
    const history = getRegHistory();
    if (history.length >= REG_DAILY_LIMIT) {
      return `Batas maksimal ${REG_DAILY_LIMIT} akun per hari dari perangkat ini tercapai. Coba lagi besok.`;
    }
    const lastTs = history[history.length - 1];
    if (lastTs) {
      const remainingMs = REG_COOLDOWN_MS - (Date.now() - lastTs);
      if (remainingMs > 0) {
        const secs = Math.ceil(remainingMs / 1000);
        return `Tunggu ${secs} detik lagi sebelum membuat akun baru dari perangkat ini.`;
      }
    }
    return null;
  }

  function recordDeviceRegistration() {
    const history = getRegHistory();
    history.push(Date.now());
    try {
      localStorage.setItem(REG_HISTORY_KEY, JSON.stringify(history));
    } catch {
      // ignore storage errors
    }
  }

  function getConfig() {
    const cfg = window.LOVESTREAK_CONFIG || {};
    const lsUrl = localStorage.getItem("lovestreak_supabase_url") || "";
    const lsKey = localStorage.getItem("lovestreak_supabase_key") || "";
    const url =
      cfg.SUPABASE_URL && !cfg.SUPABASE_URL.includes("MASUKKAN_") ? cfg.SUPABASE_URL.trim() : lsUrl.trim();
    const key =
      cfg.SUPABASE_ANON_KEY && !cfg.SUPABASE_ANON_KEY.includes("MASUKKAN_")
        ? cfg.SUPABASE_ANON_KEY.trim()
        : lsKey.trim();
    return { url, key };
  }

  function initSupabaseClient() {
    const { url, key } = getConfig();
    if (!url || !key || !url.startsWith("http")) {
      return null;
    }
    if (!window.supabase?.createClient) {
      throw new Error("SDK Supabase gagal dimuat dari CDN.");
    }
    return window.supabase.createClient(url, key);
  }

  async function rpc(fnName, params = {}) {
    const { data, error } = await state.supabase.rpc(fnName, params);
    if (error) throw new Error(error.message || `Gagal memanggil ${fnName}`);
    return data;
  }

  async function resolveSignedUrls(paths) {
    const unique = [...new Set(paths.filter(Boolean))].filter((p) => !state.signedUrlMap[p]);
    if (unique.length === 0) return;
    const { data, error } = await state.supabase.storage.from(BUCKET).createSignedUrls(unique, 3600);
    if (error || !data) return;
    data.forEach((item) => {
      if (item.path && item.signedUrl) {
        state.signedUrlMap[item.path] = item.signedUrl;
      }
    });
  }

  function setAvatar(el, user) {
    if (!el) return;
    const url = user?.avatar_path ? state.signedUrlMap[user.avatar_path] : null;
    if (url) {
      el.innerHTML = `<img src="${escapeHtml(url)}" alt="${escapeHtml(user.display_name)}" style="width:100%;height:100%;object-fit:cover;">`;
    } else {
      const initial = (user?.display_name || user?.username || "?")[0].toUpperCase();
      el.textContent = initial;
    }
  }

  function stopStream(streamKey) {
    if (state[streamKey]) {
      state[streamKey].getTracks().forEach((t) => t.stop());
      state[streamKey] = null;
    }
  }

  async function openCamera(videoEl, boxEl, streamKey, camKey) {
    stopStream(streamKey);
    if (!navigator.mediaDevices?.getUserMedia) {
      showToast("Browser tidak mendukung akses kamera.");
      return;
    }
    const cam = state[camKey];
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: cam.facingMode }, width: { ideal: 960 }, height: { ideal: 720 } },
        audio: false,
      });
      state[streamKey] = stream;
      videoEl.srcObject = stream;
      videoEl.classList.toggle("mirrored", cam.mirror);
      boxEl.classList.remove("hidden");
    } catch (err) {
      showToast("Gagal membuka kamera: " + err.message);
    }
  }

  function captureVideoToBlob(videoEl, flipHorizontal = false) {
    return new Promise((resolve) => {
      const canvas = document.createElement("canvas");
      canvas.width = videoEl.videoWidth || 640;
      canvas.height = videoEl.videoHeight || 480;
      const ctx = canvas.getContext("2d");
      if (flipHorizontal) {
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.92);
    });
  }

  function blobToImageElement(blob, imgEl) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      imgEl.onload = () => {
        URL.revokeObjectURL(url);
        resolve(imgEl);
      };
      imgEl.onerror = (e) => {
        URL.revokeObjectURL(url);
        reject(e);
      };
      imgEl.src = url;
    });
  }

  function hideAllViews() {
    $("topbar").classList.add("hidden");
    $("setupView").classList.add("hidden");
    $("authView").classList.add("hidden");
    $("pairingView").classList.add("hidden");
    $("dashboardView").classList.add("hidden");
  }

  function formatAnniversarySummary(annivIso, todayIso) {
    if (!annivIso) {
      return "📅 Tanggal jadian belum diatur";
    }
    const [ay, am, ad] = annivIso.split("-").map(Number);
    const [ty, tm, td] = (todayIso || new Date().toISOString().slice(0, 10)).split("-").map(Number);
    const months = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
    const dateLabel = `${ad} ${months[(am || 1) - 1]} ${ay}`;

    const startUtc = Date.UTC(ay, (am || 1) - 1, ad);
    const todayUtc = Date.UTC(ty, (tm || 1) - 1, td);
    const diffDays = Math.max(0, Math.floor((todayUtc - startUtc) / 86400000));
    const dayCountLabel = diffDays === 0 ? "Hari ke-1 jadian 💖" : `${diffDays + 1} hari bersama 💖`;
    return `💑 Jadian sejak <strong>${escapeHtml(dateLabel)}</strong> · <span style="color:var(--gold); font-weight:700;">${dayCountLabel}</span>`;
  }

  // ------------------------------------------------------------------
  // Navigation & State Sync
  // ------------------------------------------------------------------
  function renderTopbar() {
    if (!state.user) {
      $("topbar").classList.add("hidden");
      return;
    }
    $("topbar").classList.remove("hidden");
    setAvatar($("topAvatar"), state.user);
    $("topUserName").textContent = `${state.user.display_name} (@${state.user.username})`;
    $("btnOpenFaceModal").textContent = state.user.has_face_enrolled ? "🎭 Wajah Terdaftar" : "🎭 Daftar Wajah";
  }

  async function refreshApp() {
    if (!state.supabase) {
      hideAllViews();
      $("setupView").classList.remove("hidden");
      return;
    }

    const { data: sessData } = await state.supabase.auth.getSession();
    if (!sessData?.session) {
      state.user = null;
      state.coupleStatus = null;
      stopStream("composerStream");
      stopStream("enrollStream");
      hideAllViews();
      $("authView").classList.remove("hidden");
      return;
    }

    const dash = await rpc("get_couple_dashboard");
    if (!dash || !dash.user) {
      // Edge case: auth user exists without profile row
      state.user = null;
      hideAllViews();
      $("authView").classList.remove("hidden");
      return;
    }

    state.user = dash.user;
    state.coupleStatus = dash;

    const avatarPaths = [dash.user.avatar_path, dash.couple?.partner?.avatar_path];
    await resolveSignedUrls(avatarPaths);

    hideAllViews();
    renderTopbar();

    if (!dash.paired) {
      $("pairingView").classList.remove("hidden");
      renderPairingView();
    } else {
      $("dashboardView").classList.remove("hidden");
      renderDashboard();
      await loadPhotos();
    }
  }

  function renderPairingView() {
    $("myInviteCode").textContent = state.user.invite_code;
    $("faceEnrollBanner").classList.toggle("hidden", state.user.has_face_enrolled);

    const pending = state.coupleStatus.pending || { incoming: [], outgoing: [] };
    const inEl = $("incomingRequestsList");
    const outEl = $("outgoingRequestsList");

    if (pending.incoming.length === 0) {
      inEl.innerHTML = `<div style="font-size:0.86rem; color:var(--text-dim);">Belum ada undangan masuk.</div>`;
    } else {
      inEl.innerHTML = pending.incoming
        .map(
          (req) => `
        <div class="request-item">
          <div>
            <strong>${escapeHtml(req.other_user.display_name)}</strong>
            <div style="font-size:0.8rem; color:var(--text-muted);">@${escapeHtml(req.other_user.username)} · ${escapeHtml(req.other_user.invite_code)}</div>
          </div>
          <div style="display:flex; gap:6px;">
            <button class="btn btn-primary btn-sm" onclick="window.AppActions.respondPair(${req.couple_id}, 'accept')">Terima</button>
            <button class="btn btn-danger-ghost btn-sm" onclick="window.AppActions.respondPair(${req.couple_id}, 'reject')">Tolak</button>
          </div>
        </div>`
        )
        .join("");
    }

    if (pending.outgoing.length === 0) {
      outEl.innerHTML = `<div style="font-size:0.86rem; color:var(--text-dim);">Belum ada undangan terkirim.</div>`;
    } else {
      outEl.innerHTML = pending.outgoing
        .map(
          (req) => `
        <div class="request-item">
          <div>
            <strong>${escapeHtml(req.other_user.display_name)}</strong>
            <div style="font-size:0.8rem; color:var(--text-muted);">Menunggu konfirmasi (@${escapeHtml(req.other_user.username)})</div>
          </div>
          <button class="btn btn-ghost btn-sm" onclick="window.AppActions.cancelPair(${req.couple_id})">Batalkan</button>
        </div>`
        )
        .join("");
    }
  }

  function renderDashboard() {
    const c = state.coupleStatus.couple;
    const partner = c.partner;

    $("meFaceWarning").classList.toggle("hidden", state.user.has_face_enrolled);
    $("warnPartnerName").textContent = partner.display_name;
    $("partnerFaceWarning").classList.toggle("hidden", partner.has_face_enrolled);

    const hasPendingUnpair = Boolean(c.unpair_requested_by_me || c.unpair_requested_by_partner);
    $("btnUnpair").classList.toggle("hidden", hasPendingUnpair);
    const unpairBanner = $("unpairBanner");
    if (c.unpair_requested_by_me) {
      unpairBanner.className = "alert alert-warning";
      unpairBanner.innerHTML = `
        <span>⏳ Kamu mengajukan permintaan untuk mengakhiri pasangan &amp; streak. Menunggu persetujuan <strong>${escapeHtml(partner.display_name)}</strong>.</span>
        <button class="btn btn-ghost btn-sm" type="button" onclick="window.AppActions.cancelUnpair()">Batalkan Permintaan</button>
      `;
      unpairBanner.classList.remove("hidden");
    } else if (c.unpair_requested_by_partner) {
      unpairBanner.className = "alert alert-error";
      unpairBanner.innerHTML = `
        <span>💔 <strong>${escapeHtml(partner.display_name)}</strong> mengajukan permintaan untuk mengakhiri pasangan &amp; streak kalian. Setuju?</span>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn btn-danger-ghost btn-sm" type="button" onclick="window.AppActions.respondUnpair('accept')">Setujui Putus</button>
          <button class="btn btn-primary btn-sm" type="button" onclick="window.AppActions.respondUnpair('reject')">Tolak (Tetap Bersama)</button>
        </div>
      `;
      unpairBanner.classList.remove("hidden");
    } else {
      unpairBanner.classList.add("hidden");
      unpairBanner.innerHTML = "";
    }

    $("streakNumber").textContent = c.current_streak;
    $("longestStreak").textContent = c.longest_streak;

    const flameOrb = $("flameOrb");
    const statusText = $("streakStatusText");
    flameOrb.classList.remove("broken");

    if (c.streak_status === "active_today") {
      statusText.innerHTML = `<span style="color:var(--emerald); font-weight:700;">🔥 Streak Aman Hari Ini!</span> Kalian sudah menjaga nyala api hari ini.`;
    } else if (c.streak_status === "at_risk") {
      statusText.innerHTML = `<span style="color:var(--gold); font-weight:700;">⏳ Hampir Hangus!</span> Kirim foto berdua (atau masing-masing 1 foto) sebelum tengah malam.`;
    } else if (c.streak_status === "broken") {
      flameOrb.classList.add("broken");
      statusText.innerHTML = `<span style="color:var(--danger); font-weight:700;">💔 Streak Terputus!</span> Ada hari yang terlewat. Kirim foto hari ini untuk mulai dari 1 lagi.`;
    } else {
      statusText.textContent =
        "Belum ada streak aktif. Kirim foto berdua atau masing-masing 1 foto untuk menyalakan streak!";
    }

    setAvatar($("pairAvatarMe"), state.user);
    setAvatar($("pairAvatarPartner"), partner);
    $("pairNameMe").textContent = state.user.display_name;
    $("pairNamePartner").textContent = partner.display_name;

    $("anniversaryText").innerHTML = formatAnniversarySummary(c.anniversary_date, c.effective_today);
    $("btnEditAnniversary").textContent = c.anniversary_date ? "✏️ Ubah" : "📅 Atur Tanggal Jadian";
    $("anniversaryInput").max = c.effective_today || "";
    $("anniversaryInput").value = c.anniversary_date || "";
    $("btnClearAnniversary").classList.toggle("hidden", !c.anniversary_date);
    $("anniversaryEditForm").classList.add("hidden");

    const slotMe = $("slotMe");
    const slotPartner = $("slotPartner");
    slotMe.className = "check-slot";
    slotPartner.className = "check-slot";

    $("slotMeTitle").textContent = `${state.user.display_name} (Kamu)`;
    $("slotPartnerTitle").textContent = partner.display_name;

    if (c.has_couple_photo) {
      slotMe.classList.add("couple-done");
      slotPartner.classList.add("couple-done");
      $("slotMeSub").textContent = "Terverifikasi lewat Foto Berdua 💑";
      $("slotPartnerSub").textContent = "Terverifikasi lewat Foto Berdua 💑";
      $("slotMeIcon").textContent = "💑";
      $("slotPartnerIcon").textContent = "💑";
    } else {
      if (c.me_sent_today) {
        slotMe.classList.add("done");
        $("slotMeSub").textContent = "Sudah kirim foto hari ini";
        $("slotMeIcon").textContent = "✅";
      } else {
        $("slotMeSub").textContent = "Belum kirim foto hari ini";
        $("slotMeIcon").textContent = "⏳";
      }

      if (c.partner_sent_today) {
        slotPartner.classList.add("done");
        $("slotPartnerSub").textContent = "Sudah kirim foto hari ini";
        $("slotPartnerIcon").textContent = "✅";
      } else {
        $("slotPartnerSub").textContent = "Belum kirim foto hari ini";
        $("slotPartnerIcon").textContent = "⏳";
      }
    }

    const strip = $("historyStrip");
    strip.innerHTML = (c.history_14d || [])
      .map((d) => {
        const dayNum = d.date.slice(8, 10);
        const isToday = d.date === c.effective_today;
        const cls = [
          "history-day",
          isToday ? "today" : "",
          d.couple_photo ? "couple" : d.completed ? "completed" : "",
        ]
          .filter(Boolean)
          .join(" ");
        const icon = d.couple_photo ? "💑" : d.completed ? "🔥" : d.photo_count > 0 ? "•" : "·";
        return `<div class="${cls}" title="${escapeHtml(d.date)}"><span>${icon}</span><span>${escapeHtml(dayNum)}</span></div>`;
      })
      .join("");
  }

  function updateCountdown() {
    const el = $("countdownTimer");
    if (!el) return;
    const now = new Date();
    const midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    const diff = Math.max(0, Math.floor((midnight - now) / 1000));
    const h = String(Math.floor(diff / 3600)).padStart(2, "0");
    const m = String(Math.floor((diff % 3600) / 60)).padStart(2, "0");
    const s = String(diff % 60).padStart(2, "0");
    el.textContent = `${h}:${m}:${s}`;
  }
  setInterval(updateCountdown, 1000);
  updateCountdown();

  // ------------------------------------------------------------------
  // Composer AI Face Scanning
  // ------------------------------------------------------------------
  function verdictText(analysis) {
    const partnerName = state.coupleStatus?.couple?.partner?.display_name || "Pasangan";
    if (analysis.matchCategory === "couple_verified") {
      return {
        type: "success",
        text: `💑 Foto Berdua Terverifikasi! Wajahmu & wajah ${partnerName} terdeteksi (${analysis.detectedFaces} wajah). Mengirim foto ini langsung menyalakan streak hari ini untuk berdua!`,
      };
    }
    if (analysis.matchCategory === "solo_self") {
      return {
        type: "info",
        text: `🤳 Terdeteksi Foto Sendiri (${state.user.display_name}). Progresmu hari ini akan tercatat; streak bertambah setelah ${partnerName} juga mengirim foto.`,
      };
    }
    if (analysis.matchCategory === "with_other") {
      return {
        type: "warning",
        text: `👥 Terdeteksi kamu bersama ${analysis.unknownFaces} orang lain (bukan wajah ${partnerName}). Tetap dihitung sebagai kiriman kamu saja, tidak otomatis menyelesaikan streak berdua.`,
      };
    }
    if (analysis.matchCategory === "solo_partner") {
      return {
        type: "info",
        text: `📸 Terdeteksi wajah ${partnerName} (1 wajah). Tercatat sebagai kiriman akunmu hari ini.`,
      };
    }
    return {
      type: "error",
      text: `⚠️ Tidak ada wajah kamu atau ${partnerName} yang cocok (${analysis.detectedFaces} wajah terdeteksi). Foto ini TIDAK akan dihitung untuk streak.`,
    };
  }

  async function processComposerBlob(blob) {
    state.composerBlob = null;
    state.composerAnalysis = null;
    $("btnSendPhoto").disabled = true;

    const wrap = $("photoPreviewWrap");
    const img = $("photoPreviewImg");
    const canvas = $("photoPreviewCanvas");
    const statusEl = $("aiScanStatus");

    wrap.classList.remove("hidden");
    await blobToImageElement(blob, img);

    if (!state.user.has_face_enrolled || !state.coupleStatus?.couple?.partner?.has_face_enrolled) {
      showAlert(
        statusEl,
        "Kedua akun harus mendaftarkan wajah referensi dulu sebelum mengirim foto streak.",
        "warning"
      );
      return;
    }

    try {
      showAlert(statusEl, "🤖 Memindai wajah & mencocokkan dengan wajah kamu dan pasangan...", "info");
      await window.FaceEngine.loadModels((msg) => showAlert(statusEl, `🤖 ${msg}`, "info"));

      const analysis = await window.FaceEngine.analyzeCoupleImage(
        img,
        state.user,
        state.coupleStatus.couple.partner
      );
      state.composerBlob = await window.FaceEngine.compressImageToJpegBlob(img, 1280, 0.85);
      state.composerAnalysis = analysis;

      window.FaceEngine.drawFaceOverlay(canvas, img, analysis.annotatedBoxes);
      const v = verdictText(analysis);
      showAlert(statusEl, v.text, v.type);
      $("btnSendPhoto").disabled = false;
    } catch (err) {
      showAlert(statusEl, "Gagal memindai wajah: " + err.message, "error");
    }
  }

  // ------------------------------------------------------------------
  // Gallery
  // ------------------------------------------------------------------
  function categoryBadgeHtml(photo) {
    if (photo.match_category === "couple_verified") {
      return `<span class="badge badge-couple">💑 Foto Berdua Terverifikasi</span>`;
    }
    if (photo.match_category === "solo_self") {
      return `<span class="badge badge-solo">🤳 Foto Sendiri</span>`;
    }
    if (photo.match_category === "with_other") {
      return `<span class="badge badge-other">👥 Bersama Orang Lain</span>`;
    }
    if (photo.match_category === "solo_partner") {
      return `<span class="badge badge-solo">📸 Foto Pasangan</span>`;
    }
    return `<span class="badge badge-unknown">❓ Wajah Tidak Dikenali</span>`;
  }

  async function loadPhotos() {
    const photos = await rpc("get_couple_photos", { p_filter: state.photoFilter });
    state.photos = photos || [];
    await resolveSignedUrls(state.photos.map((p) => p.storage_path));
    renderGallery();
  }

  function renderGallery() {
    const grid = $("photoGallery");
    const empty = $("galleryEmpty");
    if (state.photos.length === 0) {
      grid.innerHTML = "";
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");

    grid.innerHTML = state.photos
      .map((p) => {
        const dt = new Date(p.created_at);
        const timeStr = isNaN(dt.getTime())
          ? p.photo_date
          : dt.toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
        const imgUrl = state.signedUrlMap[p.storage_path] || "";
        return `
        <article class="photo-card" data-photo-id="${p.id}">
          <div class="photo-media">
            <div class="media-frame">
              <img src="${escapeHtml(imgUrl)}" alt="Foto streak" data-img-id="${p.id}" />
              <canvas class="overlay-canvas hidden" data-canvas-id="${p.id}"></canvas>
            </div>
          </div>
          <div class="photo-body">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:6px;">
              ${categoryBadgeHtml(p)}
              <button class="btn btn-ghost btn-sm" style="padding:4px 8px; font-size:0.74rem;" onclick="window.AppActions.toggleOverlay(${p.id})">
                Overlay AI
              </button>
            </div>
            ${p.caption ? `<div style="font-size:0.88rem;">${escapeHtml(p.caption)}</div>` : ""}
            <div class="photo-footer">
              <span>Oleh <strong>${escapeHtml(p.sender_name)}</strong> · ${escapeHtml(p.photo_date)}</span>
              <span>${escapeHtml(timeStr)}</span>
            </div>
            ${
              p.is_mine
                ? `<button class="btn btn-danger-ghost btn-sm" style="padding:4px 8px; font-size:0.74rem; width:fit-content;" onclick="window.AppActions.deletePhoto(${p.id})">Hapus</button>`
                : ""
            }
          </div>
        </article>`;
      })
      .join("");
  }

  // ------------------------------------------------------------------
  // Face Enrollment Modal & Interactive 1:1 Cropper
  // ------------------------------------------------------------------
  function getCropMetrics() {
    const img = state.cropImg;
    if (!img) return null;
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    const baseScale = Math.max(CROP_SIZE / natW, CROP_SIZE / natH);
    const effScale = baseScale * state.cropZoom;
    const drawW = natW * effScale;
    const drawH = natH * effScale;
    const maxPanX = Math.max(0, (drawW - CROP_SIZE) / 2);
    const maxPanY = Math.max(0, (drawH - CROP_SIZE) / 2);
    state.cropPanX = Math.max(-maxPanX, Math.min(maxPanX, state.cropPanX));
    state.cropPanY = Math.max(-maxPanY, Math.min(maxPanY, state.cropPanY));
    const dx = (CROP_SIZE - drawW) / 2 + state.cropPanX;
    const dy = (CROP_SIZE - drawH) / 2 + state.cropPanY;
    return { effScale, drawW, drawH, dx, dy };
  }

  function drawCropCanvas() {
    const canvas = $("enrollCropCanvas");
    if (!canvas || !state.cropImg) return;
    const ctx = canvas.getContext("2d");
    const m = getCropMetrics();
    ctx.clearRect(0, 0, CROP_SIZE, CROP_SIZE);
    ctx.drawImage(state.cropImg, m.dx, m.dy, m.drawW, m.drawH);

    // Dimmed overlay outside centered guide circle
    ctx.save();
    ctx.fillStyle = "rgba(9, 6, 13, 0.5)";
    ctx.beginPath();
    ctx.rect(0, 0, CROP_SIZE, CROP_SIZE);
    ctx.arc(CROP_SIZE / 2, CROP_SIZE / 2, CROP_SIZE * 0.43, 0, Math.PI * 2, true);
    ctx.fill();

    ctx.strokeStyle = "rgba(251, 113, 133, 0.9)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(CROP_SIZE / 2, CROP_SIZE / 2, CROP_SIZE * 0.43, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function exportCroppedFaceBlob() {
    return new Promise((resolve, reject) => {
      const m = getCropMetrics();
      if (!m || !state.cropImg) {
        reject(new Error("Belum ada foto yang dipilih."));
        return;
      }
      const OUT_SIZE = 640;
      const sx = -m.dx / m.effScale;
      const sy = -m.dy / m.effScale;
      const sSize = CROP_SIZE / m.effScale;
      const out = document.createElement("canvas");
      out.width = OUT_SIZE;
      out.height = OUT_SIZE;
      const ctx = out.getContext("2d");
      ctx.drawImage(state.cropImg, sx, sy, sSize, sSize, 0, 0, OUT_SIZE, OUT_SIZE);
      out.toBlob(
        (blob) => {
          if (!blob) reject(new Error("Gagal memotong gambar."));
          else resolve(blob);
        },
        "image/jpeg",
        0.9
      );
    });
  }

  function openCropperUI() {
    $("enrollPreviewWrap").classList.add("hidden");
    $("btnRecropFace").classList.add("hidden");
    $("enrollCropWrap").classList.remove("hidden");
    $("btnSaveFace").disabled = true;
    state.enrollBlob = null;
    state.enrollDescriptor = null;
    $("enrollCropZoom").value = String(state.cropZoom);
    $("enrollCropZoomLabel").textContent = `${Math.round(state.cropZoom * 100)}%`;
    drawCropCanvas();
    showAlert($("enrollStatus"), "✂️ Geser & zoom agar wajahmu pas di lingkaran, lalu klik 'Pakai Area Ini'.", "info");
  }

  async function loadBlobIntoCropper(blob) {
    const img = new Image();
    await blobToImageElement(blob, img);
    state.cropImg = img;
    state.cropZoom = 1;
    state.cropPanX = 0;
    state.cropPanY = 0;
    openCropperUI();
  }

  function openFaceModal() {
    state.enrollBlob = null;
    state.enrollDescriptor = null;
    state.cropImg = null;
    state.cropZoom = 1;
    state.cropPanX = 0;
    state.cropPanY = 0;
    $("btnSaveFace").disabled = true;
    $("enrollCropWrap").classList.add("hidden");
    $("enrollPreviewWrap").classList.add("hidden");
    $("btnRecropFace").classList.add("hidden");
    $("enrollCameraBox").classList.add("hidden");
    showAlert($("enrollStatus"), "", "info");
    $("faceModal").classList.remove("hidden");
  }

  function closeFaceModal() {
    stopStream("enrollStream");
    state.cropDragging = false;
    $("enrollCameraBox").classList.add("hidden");
    $("faceModal").classList.add("hidden");
  }

  async function processEnrollBlob(blob) {
    state.enrollBlob = null;
    state.enrollDescriptor = null;
    $("btnSaveFace").disabled = true;
    $("enrollCropWrap").classList.add("hidden");

    const wrap = $("enrollPreviewWrap");
    const img = $("enrollPreviewImg");
    const canvas = $("enrollPreviewCanvas");
    const statusEl = $("enrollStatus");

    wrap.classList.remove("hidden");
    $("btnRecropFace").classList.toggle("hidden", !state.cropImg);
    await blobToImageElement(blob, img);

    try {
      showAlert(statusEl, "🤖 Memuat AI dan mendeteksi wajah referensi...", "info");
      await window.FaceEngine.loadModels((msg) => showAlert(statusEl, `🤖 ${msg}`, "info"));

      const res = await window.FaceEngine.detectSingleEnrollmentFace(img);
      if (!res.ok) {
        window.FaceEngine.drawFaceOverlay(canvas, img, []);
        showAlert(statusEl, res.error, "error");
        return;
      }

      state.enrollBlob = await window.FaceEngine.compressImageToJpegBlob(img, 800, 0.85);
      state.enrollDescriptor = res.descriptor;
      window.FaceEngine.drawFaceOverlay(canvas, img, [
        { ...res.box, role: "sender", label: state.user.display_name, similarity_pct: 100 },
      ]);
      showAlert(statusEl, "✅ 1 wajah terdeteksi dengan jelas! Siap disimpan sebagai wajah referensi.", "success");
      $("btnSaveFace").disabled = false;
    } catch (err) {
      showAlert(statusEl, "Gagal memproses foto wajah: " + err.message, "error");
    }
  }

  // ------------------------------------------------------------------
  // Event Wiring
  // ------------------------------------------------------------------
  function initEvents() {
    $("setupConfigForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const url = $("cfgUrl").value.trim().replace(/\/+$/, "");
        const key = $("cfgKey").value.trim();
        localStorage.setItem("lovestreak_supabase_url", url);
        localStorage.setItem("lovestreak_supabase_key", key);
        state.supabase = initSupabaseClient();
        showAlert($("setupAlert"), "");
        await refreshApp();
      } catch (err) {
        showAlert($("setupAlert"), err.message, "error");
      }
    });

    $("tabLogin").addEventListener("click", () => {
      $("tabLogin").classList.add("active");
      $("tabRegister").classList.remove("active");
      $("loginForm").classList.remove("hidden");
      $("registerForm").classList.add("hidden");
      showAlert($("authAlert"), "");
    });

    $("tabRegister").addEventListener("click", () => {
      $("tabRegister").classList.add("active");
      $("tabLogin").classList.remove("active");
      $("registerForm").classList.remove("hidden");
      $("loginForm").classList.add("hidden");
      showAlert($("authAlert"), "");
      state.regOpenedAt = Date.now();
      refreshRegCaptcha();
    });

    $("btnRefreshCaptcha").addEventListener("click", () => {
      refreshRegCaptcha();
    });

    $("loginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      $("btnLoginSubmit").disabled = true;
      try {
        const username = $("loginUsername").value.trim().toLowerCase();
        const password = $("loginPassword").value;
        const { error } = await state.supabase.auth.signInWithPassword({
          email: `${username}@lovestreak.app`,
          password,
        });
        if (error) {
          throw new Error("Username atau password salah.");
        }
        showAlert($("authAlert"), "");
        await refreshApp();
      } catch (err) {
        showAlert($("authAlert"), err.message, "error");
      } finally {
        $("btnLoginSubmit").disabled = false;
      }
    });

    $("registerForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      $("btnRegSubmit").disabled = true;
      try {
        if ($("regHoneypot").value.trim() !== "") {
          throw new Error("Pendaftaran ditolak oleh sistem anti-bot.");
        }
        if (Date.now() - state.regOpenedAt < 2000) {
          throw new Error("Terlalu cepat. Pastikan kamu bukan bot dan coba lagi.");
        }

        const rawAns = $("regCaptchaAnswer").value.trim();
        const parsedAns = Number(rawAns);
        if (rawAns === "" || !Number.isFinite(parsedAns) || parsedAns !== state.regCaptchaExpected) {
          refreshRegCaptcha();
          throw new Error("Jawaban verifikasi manusia salah. Silakan hitung ulang soal baru.");
        }

        const cooldownMsg = checkDeviceRegCooldown();
        if (cooldownMsg) {
          throw new Error(cooldownMsg);
        }

        const displayName = $("regDisplayName").value.trim();
        const username = $("regUsername").value.trim().toLowerCase();
        const password = $("regPassword").value;

        if (!/^[a-z0-9_]{3,24}$/.test(username)) {
          throw new Error("Username harus 3–24 karakter (hanya huruf kecil, angka, atau garis bawah).");
        }
        if (displayName.length < 2 || displayName.length > 40) {
          throw new Error("Nama tampilan harus 2–40 karakter.");
        }
        if (password.length < 6) {
          throw new Error("Password minimal 6 karakter.");
        }

        const { data, error } = await state.supabase.auth.signUp({
          email: `${username}@lovestreak.app`,
          password,
        });
        if (error) {
          if (error.message?.toLowerCase().includes("already")) {
            throw new Error("Username sudah terdaftar. Silakan login atau pilih username lain.");
          }
          if (error.message?.toLowerCase().includes("rate limit")) {
            throw new Error("Terlalu banyak percobaan daftar. Tunggu beberapa menit lalu coba lagi.");
          }
          throw new Error(error.message);
        }
        if (!data.session) {
          throw new Error(
            "Di Supabase Dashboard -> Authentication -> Providers -> Email, matikan opsi 'Confirm email' agar akun langsung aktif tanpa verifikasi email."
          );
        }

        try {
          await rpc("register_profile", {
            p_username: username,
            p_display_name: displayName,
          });
        } catch (profileErr) {
          await state.supabase.auth.signOut().catch(() => {});
          throw profileErr;
        }

        recordDeviceRegistration();
        $("regCaptchaAnswer").value = "";
        showAlert($("authAlert"), "");
        await refreshApp();
        openFaceModal();
      } catch (err) {
        showAlert($("authAlert"), err.message, "error");
      } finally {
        $("btnRegSubmit").disabled = false;
      }
    });

    $("btnLogout").addEventListener("click", async () => {
      await state.supabase.auth.signOut();
      state.signedUrlMap = {};
      await refreshApp();
    });

    $("btnCopyInvite").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(state.user.invite_code);
        showToast("Kode undangan disalin: " + state.user.invite_code);
      } catch {
        showToast("Kode undangan: " + state.user.invite_code);
      }
    });

    $("pairRequestForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const res = await rpc("request_couple", { p_identifier: $("pairIdentifier").value });
        $("pairIdentifier").value = "";
        showAlert($("pairAlert"), res.message, "success");
        await refreshApp();
      } catch (err) {
        showAlert($("pairAlert"), err.message, "error");
      }
    });

    $("btnUnpair").addEventListener("click", async () => {
      if (
        !confirm(
          "Ajukan permintaan putus ke pasangan? Pasanganmu harus menyetujui terlebih dahulu sebelum streak & status pasangan berakhir."
        )
      )
        return;
      try {
        const res = await rpc("request_unpair");
        showToast(res.message);
        await refreshApp();
      } catch (err) {
        showToast(err.message);
      }
    });

    $("btnEditAnniversary").addEventListener("click", () => {
      $("anniversaryEditForm").classList.toggle("hidden");
    });
    $("btnCancelAnniversary").addEventListener("click", () => {
      $("anniversaryEditForm").classList.add("hidden");
    });
    $("anniversaryEditForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const val = $("anniversaryInput").value;
      if (!val) {
        showToast("Pilih tanggal jadian terlebih dahulu.");
        return;
      }
      $("btnSaveAnniversary").disabled = true;
      try {
        const res = await rpc("update_anniversary_date", { p_date: val });
        showToast(res.message);
        await refreshApp();
      } catch (err) {
        showToast(err.message);
      } finally {
        $("btnSaveAnniversary").disabled = false;
      }
    });
    $("btnClearAnniversary").addEventListener("click", async () => {
      if (!confirm("Hapus tanggal jadian?")) return;
      try {
        const res = await rpc("update_anniversary_date", { p_date: null });
        showToast(res.message);
        await refreshApp();
      } catch (err) {
        showToast(err.message);
      }
    });

    $("btnOpenFaceModal").addEventListener("click", openFaceModal);
    $("btnBannerEnroll").addEventListener("click", openFaceModal);
    $("btnDashEnroll").addEventListener("click", openFaceModal);
    $("btnCloseFaceModal").addEventListener("click", closeFaceModal);

    $("enrollFileInput").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (file) loadBlobIntoCropper(file).catch((err) => showToast("Gagal memuat foto: " + err.message));
      e.target.value = "";
    });

    $("btnEnrollCamera").addEventListener("click", () => {
      openCamera($("enrollVideo"), $("enrollCameraBox"), "enrollStream", "enrollCam");
    });
    $("btnEnrollSwitchCam").addEventListener("click", () => {
      const cam = state.enrollCam;
      cam.facingMode = cam.facingMode === "user" ? "environment" : "user";
      cam.mirror = cam.facingMode === "user";
      openCamera($("enrollVideo"), $("enrollCameraBox"), "enrollStream", "enrollCam");
      showToast(cam.facingMode === "user" ? "Kamera Depan aktif" : "Kamera Belakang aktif");
    });
    $("btnEnrollFlipCam").addEventListener("click", () => {
      const cam = state.enrollCam;
      cam.mirror = !cam.mirror;
      $("enrollVideo").classList.toggle("mirrored", cam.mirror);
      showToast(cam.mirror ? "Kamera dibalik (cermin)" : "Kamera normal");
    });
    $("btnEnrollCloseCam").addEventListener("click", () => {
      stopStream("enrollStream");
      $("enrollCameraBox").classList.add("hidden");
    });
    $("btnEnrollCapture").addEventListener("click", async () => {
      const blob = await captureVideoToBlob($("enrollVideo"), state.enrollCam.mirror);
      stopStream("enrollStream");
      $("enrollCameraBox").classList.add("hidden");
      if (blob) loadBlobIntoCropper(blob).catch((err) => showToast("Gagal memuat foto: " + err.message));
    });

    const cropCanvas = $("enrollCropCanvas");
    cropCanvas.addEventListener("pointerdown", (e) => {
      if (!state.cropImg) return;
      state.cropDragging = true;
      state.cropDragStartX = e.clientX - state.cropPanX;
      state.cropDragStartY = e.clientY - state.cropPanY;
      cropCanvas.setPointerCapture(e.pointerId);
    });
    cropCanvas.addEventListener("pointermove", (e) => {
      if (!state.cropDragging) return;
      state.cropPanX = e.clientX - state.cropDragStartX;
      state.cropPanY = e.clientY - state.cropDragStartY;
      drawCropCanvas();
    });
    const endCropDrag = () => {
      state.cropDragging = false;
    };
    cropCanvas.addEventListener("pointerup", endCropDrag);
    cropCanvas.addEventListener("pointercancel", endCropDrag);

    $("enrollCropZoom").addEventListener("input", (e) => {
      state.cropZoom = Number(e.target.value) || 1;
      $("enrollCropZoomLabel").textContent = `${Math.round(state.cropZoom * 100)}%`;
      drawCropCanvas();
    });
    $("btnResetCrop").addEventListener("click", () => {
      state.cropZoom = 1;
      state.cropPanX = 0;
      state.cropPanY = 0;
      $("enrollCropZoom").value = "1";
      $("enrollCropZoomLabel").textContent = "100%";
      drawCropCanvas();
    });
    $("btnApplyCrop").addEventListener("click", async () => {
      try {
        const croppedBlob = await exportCroppedFaceBlob();
        await processEnrollBlob(croppedBlob);
      } catch (err) {
        showAlert($("enrollStatus"), err.message, "error");
      }
    });
    $("btnRecropFace").addEventListener("click", () => {
      if (state.cropImg) openCropperUI();
    });

    $("btnSaveFace").addEventListener("click", async () => {
      if (!state.enrollBlob || !state.enrollDescriptor) return;
      $("btnSaveFace").disabled = true;
      try {
        const storagePath = `avatars/${state.user.id}/${makeUuid()}.jpg`;
        const { error: upErr } = await state.supabase.storage
          .from(BUCKET)
          .upload(storagePath, state.enrollBlob, { contentType: "image/jpeg", upsert: false });
        if (upErr) throw new Error(upErr.message);

        const res = await rpc("save_face_reference", {
          p_avatar_path: storagePath,
          p_face_descriptor: state.enrollDescriptor,
        });

        if (res?.old_avatar_path) {
          await state.supabase.storage.from(BUCKET).remove([res.old_avatar_path]);
        }

        closeFaceModal();
        showToast("Wajah referensi berhasil disimpan!");
        await refreshApp();
      } catch (err) {
        showAlert($("enrollStatus"), err.message, "error");
        $("btnSaveFace").disabled = false;
      }
    });

    $("photoFileInput").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (file) processComposerBlob(file);
      e.target.value = "";
    });

    $("btnToggleCamera").addEventListener("click", () => {
      openCamera($("cameraVideo"), $("cameraBox"), "composerStream", "composerCam");
    });
    $("btnSwitchCamera").addEventListener("click", () => {
      const cam = state.composerCam;
      cam.facingMode = cam.facingMode === "user" ? "environment" : "user";
      cam.mirror = cam.facingMode === "user";
      openCamera($("cameraVideo"), $("cameraBox"), "composerStream", "composerCam");
      showToast(cam.facingMode === "user" ? "Kamera Depan aktif" : "Kamera Belakang aktif");
    });
    $("btnFlipCamera").addEventListener("click", () => {
      const cam = state.composerCam;
      cam.mirror = !cam.mirror;
      $("cameraVideo").classList.toggle("mirrored", cam.mirror);
      showToast(cam.mirror ? "Kamera dibalik (cermin)" : "Kamera normal");
    });
    $("btnCloseCamera").addEventListener("click", () => {
      stopStream("composerStream");
      $("cameraBox").classList.add("hidden");
    });
    $("btnCapturePhoto").addEventListener("click", async () => {
      const blob = await captureVideoToBlob($("cameraVideo"), state.composerCam.mirror);
      stopStream("composerStream");
      $("cameraBox").classList.add("hidden");
      if (blob) processComposerBlob(blob);
    });

    $("btnSendPhoto").addEventListener("click", async () => {
      if (!state.composerBlob || !state.composerAnalysis) return;
      $("btnSendPhoto").disabled = true;
      try {
        const coupleId = state.coupleStatus.couple.id;
        const storagePath = `couples/${coupleId}/${state.user.id}/${makeUuid()}.jpg`;
        const { error: upErr } = await state.supabase.storage
          .from(BUCKET)
          .upload(storagePath, state.composerBlob, { contentType: "image/jpeg", upsert: false });
        if (upErr) throw new Error(upErr.message);

        const res = await rpc("submit_streak_photo", {
          p_storage_path: storagePath,
          p_caption: $("photoCaption").value,
          p_face_descriptors: state.composerAnalysis.descriptors,
          p_face_boxes: state.composerAnalysis.boxes,
        });

        $("photoCaption").value = "";
        $("photoPreviewWrap").classList.add("hidden");
        showAlert($("aiScanStatus"), "");
        state.composerBlob = null;
        state.composerAnalysis = null;

        if (res.streak_just_incremented) {
          showToast(`🔥 Streak bertambah menjadi ${res.streak.current_streak} hari!`);
        } else {
          showToast("Foto berhasil dikirim!");
        }
        await refreshApp();
      } catch (err) {
        showToast(err.message);
        $("btnSendPhoto").disabled = false;
      }
    });

    document.querySelectorAll(".pill-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        document.querySelectorAll(".pill-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.photoFilter = btn.dataset.filter;
        await loadPhotos();
      });
    });

    window.addEventListener("resize", () => {
      if (state.composerAnalysis && !$("photoPreviewWrap").classList.contains("hidden")) {
        window.FaceEngine.drawFaceOverlay(
          $("photoPreviewCanvas"),
          $("photoPreviewImg"),
          state.composerAnalysis.annotatedBoxes
        );
      }
    });
  }

  window.AppActions = {
    async respondPair(coupleId, action) {
      try {
        const res = await rpc("respond_couple", { p_couple_id: coupleId, p_action: action });
        showToast(res.message);
        await refreshApp();
      } catch (err) {
        showToast(err.message);
      }
    },
    async cancelPair(coupleId) {
      try {
        const res = await rpc("cancel_couple", { p_couple_id: coupleId });
        showToast(res.message);
        await refreshApp();
      } catch (err) {
        showToast(err.message);
      }
    },
    async cancelUnpair() {
      try {
        const res = await rpc("cancel_unpair");
        showToast(res.message);
        await refreshApp();
      } catch (err) {
        showToast(err.message);
      }
    },
    async respondUnpair(action) {
      if (action === "accept" && !confirm("Yakin menyetujui putus? Streak dan galeri pasangan ini akan diakhiri.")) {
        return;
      }
      try {
        const res = await rpc("respond_unpair", { p_action: action });
        showToast(res.message);
        await refreshApp();
      } catch (err) {
        showToast(err.message);
      }
    },
    toggleOverlay(photoId) {
      const photo = state.photos.find((p) => p.id === photoId);
      const canvas = document.querySelector(`canvas[data-canvas-id="${photoId}"]`);
      const img = document.querySelector(`img[data-img-id="${photoId}"]`);
      if (!photo || !canvas || !img) return;
      const isHidden = canvas.classList.contains("hidden");
      if (isHidden) {
        canvas.classList.remove("hidden");
        window.FaceEngine.drawFaceOverlay(canvas, img, photo.face_boxes || []);
      } else {
        canvas.classList.add("hidden");
      }
    },
    async deletePhoto(photoId) {
      if (!confirm("Hapus foto ini dari galeri?")) return;
      try {
        const res = await rpc("delete_my_photo", { p_photo_id: photoId });
        if (res?.storage_path) {
          await state.supabase.storage.from(BUCKET).remove([res.storage_path]);
        }
        showToast("Foto dihapus.");
        await refreshApp();
      } catch (err) {
        showToast(err.message);
      }
    },
  };

  initEvents();
  refreshRegCaptcha();
  try {
    state.supabase = initSupabaseClient();
    refreshApp().catch((err) => showToast(err.message));
  } catch (err) {
    showToast(err.message);
  }
})();
