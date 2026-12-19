"use strict";
(() => {
  // ---------- utilidades ----------
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (t) => new Date(t).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const WATERMARK = "NÃO COMPARTILHAR";
  const LOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>';

  function left(t) {
    if (!t) return "Sem prazo";
    const m = Math.round((new Date(t) - Date.now()) / 60000);
    if (m <= 0) return "Expirada";
    if (m < 60) return "Expira em " + m + " min";
    const h = Math.round(m / 60);
    if (h < 48) return "Expira em " + h + " h";
    return "Expira em " + Math.round(h / 24) + " dias";
  }
  const isExpired = (p) => p.expires_at && new Date(p.expires_at) <= new Date();

  function msg(text, err) {
    const m = $("#msg");
    m.textContent = text || "";
    m.classList.toggle("hide", !text);
    m.classList.toggle("err", !!err);
  }
  const show = (id) => ["#login", "#owner", "#viewer"].forEach((s) => $(s).classList.toggle("hide", s !== id));
  const linkFor = (token) => location.origin + location.pathname + "#g=" + token;

  // ---------- Supabase ----------
  const C = window.CONFIG || {};
  if (!window.supabase || /SEU-PROJETO|COLE-AQUI/.test(String(C.SUPABASE_URL) + String(C.SUPABASE_KEY))) {
    $("#sub").textContent = "Configuração pendente";
    msg("Preencha o arquivo config.js com a URL e a chave pública do seu projeto Supabase (veja o README).", true);
    return;
  }
  // usa só https://xxxx.supabase.co, mesmo que a URL tenha barra no fim ou /rest/v1
  let baseUrl = "";
  try { baseUrl = new URL(String(C.SUPABASE_URL).trim()).origin; } catch (_) {}
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(baseUrl)) {
    $("#sub").textContent = "Configuração pendente";
    msg("A SUPABASE_URL em config.js deve ser só a Project URL, no formato https://xxxx.supabase.co", true);
    return;
  }
  const sb = window.supabase.createClient(baseUrl, String(C.SUPABASE_KEY).trim());

  let role = null; // "owner" | "viewer"
  let cur = null, curImg = null;

  // ======================================================================
  //  Início
  // ======================================================================
  async function start() {
    const m = location.hash.match(/^#[gc]=([a-f0-9]{16,})$/i);
    let { data: { session } } = await sb.auth.getSession();

    if (m) {
      history.replaceState(null, "", location.pathname + location.search); // tira o token da barra de endereço
      if (session && !session.user.is_anonymous) {
        const { data: own } = await sb.rpc("is_owner");
        if (own) {
          msg("Você está conectado como dono. Para ver a galeria como convidado, abra o link numa janela anônima.");
          return owner();
        }
        await sb.auth.signOut();
        session = null;
      }
      if (!session) {
        const r = await sb.auth.signInAnonymously();
        if (r.error) return fatal("Não foi possível abrir o link: " + r.error.message);
      }
      const { error } = await sb.rpc("open_gallery", { p_token: m[1] });
      if (error) return fatal(error.message);
      return viewer();
    }

    if (session && session.user.is_anonymous) {
      const { data: ok } = await sb.rpc("is_guest");
      if (ok) return viewer();
      return fatal("Este acesso foi desativado. Peça o link novo a quem compartilhou as fotos com você.");
    }
    if (session) {
      const { data: own } = await sb.rpc("is_owner");
      if (own) return owner();
      await sb.auth.signOut();
      msg("Esta conta não é a dona deste site.", true);
    }
    showLogin();
  }

  function fatal(text) {
    $("#sub").textContent = "";
    show(null);
    msg(text, true);
  }

  function showLogin() {
    $("#sub").textContent = "Fotos compartilhadas só com quem tem o link.";
    show("#login");
  }

  $("#login").addEventListener("submit", async (e) => {
    e.preventDefault();
    const b = e.submitter; if (b) b.disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email: $("#lemail").value.trim(), password: $("#lpass").value });
    if (b) b.disabled = false;
    if (error) return msg("Não foi possível entrar: " + error.message, true);
    $("#lpass").value = "";
    const { data: own } = await sb.rpc("is_owner");
    if (!own) { await sb.auth.signOut(); return msg("Esta conta não é a dona deste site. Confira o e-mail em settings (schema.sql).", true); }
    msg("");
    owner();
  });

  $("#logout").onclick = async () => { await sb.auth.signOut(); location.reload(); };

  // ======================================================================
  //  Galeria (quem tem o link)
  // ======================================================================
  let viewerPhotos = [];

  async function viewer() {
    role = "viewer";
    $("#sub").textContent = "Estas fotos foram compartilhadas só com você. Por favor, não compartilhe.";
    show("#viewer");
    await loadViewer();
    setInterval(loadViewer, 60000);
  }

  async function loadViewer() {
    const { data, error } = await sb.from("photos").select("id,path,caption,created_at,expires_at").order("created_at", { ascending: false });
    if (error) return msg("Não foi possível carregar as fotos: " + error.message, true);
    viewerPhotos = data || [];
    const g = $("#viewerGrid");
    if (!viewerPhotos.length) { g.innerHTML = '<p class="empty">Nenhuma foto disponível no momento.</p>'; return; }
    g.innerHTML = viewerPhotos.map((p) => `
      <article class="ph">
        <button class="th" type="button" data-open="${esc(p.id)}" aria-label="Ver foto">${LOCK}<span>Ver</span></button>
        <div class="bd"><b>${esc(p.caption || "Sem legenda")}</b>
          <span class="meta">${esc(fmt(p.created_at))} · <span class="exp" data-exp="${esc(p.expires_at || "")}">${esc(left(p.expires_at))}</span></span></div>
      </article>`).join("");
  }

  $("#viewerGrid").addEventListener("click", (e) => {
    const b = e.target.closest("[data-open]");
    if (b) openPhoto(viewerPhotos.find((p) => p.id === b.dataset.open), b);
  });

  async function openPhoto(p, btn) {
    if (!p) return;
    if (btn) btn.disabled = true;
    try {
      const d = await sb.storage.from("photos").download(p.path);
      if (d.error) return msg("Não foi possível carregar a foto (ela pode ter expirado).", true);
      showPhoto(p, await createImageBitmap(d.data));
    } catch (err) {
      msg("Não foi possível abrir a foto.", true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ---------- visualização com marca d'água ----------
  function showPhoto(p, img) {
    cur = p;
    curImg = img;
    msg("");
    $("#vcap").textContent = p.caption || "";
    $("#veil").classList.add("hide");
    $("#view").classList.remove("hide");
    draw();
  }

  function watermark(x, w, h, scale) {
    const fs = Math.max(14 * scale, Math.min(w, h) / 14);
    x.save();
    x.translate(w / 2, h / 2);
    x.rotate(-Math.PI / 7);
    x.font = `800 ${fs}px Manrope, sans-serif`;
    x.textAlign = "center";
    x.textBaseline = "middle";
    const tw = x.measureText(WATERMARK).width + fs * 2.5, step = fs * 3.4, R = Math.hypot(w, h) / 2 + tw;
    x.lineWidth = Math.max(1, fs / 16);
    x.strokeStyle = "rgba(0,0,0,.30)";
    x.fillStyle = "rgba(255,255,255,.34)";
    for (let y = -R, r = 0; y < R; y += step, r++)
      for (let xx = -R + (r % 2) * tw / 2; xx < R; xx += tw) { x.strokeText(WATERMARK, xx, y); x.fillText(WATERMARK, xx, y); }
    x.restore();
  }

  function draw() {
    if (!curImg) return;
    const st = $("#stage"), c = $("#cv"), i = curImg, d = devicePixelRatio || 1;
    const s = Math.min(st.clientWidth / i.width, st.clientHeight / i.height, 1);
    const w = Math.max(1, Math.floor(i.width * s)), h = Math.max(1, Math.floor(i.height * s));
    c.width = w * d; c.height = h * d; c.style.width = w + "px"; c.style.height = h + "px";
    const x = c.getContext("2d");
    x.drawImage(i, 0, 0, c.width, c.height);
    watermark(x, c.width, c.height, d);
  }

  function closeView() {
    cur = null;
    if (role === "viewer" && curImg && curImg.close) curImg.close(); // no dono a imagem fica em cache
    curImg = null;
    $("#view").classList.add("hide");
    const c = $("#cv"); c.width = c.height = 1;
  }

  // ---------- proteções ----------
  function veil(text) {
    if (!cur) return;
    $("#vmsg").textContent = text;
    $("#veil").classList.remove("hide");
  }

  $("#close").onclick = closeView;
  $("#resume").onclick = () => { $("#veil").classList.add("hide"); draw(); };
  addEventListener("resize", () => cur && draw());
  addEventListener("contextmenu", (e) => { if (!e.target.closest("input,textarea")) e.preventDefault(); });
  addEventListener("dragstart", (e) => e.preventDefault());
  addEventListener("blur", () => veil("A foto foi ocultada porque esta janela saiu de foco."));
  document.addEventListener("visibilitychange", () => { if (document.hidden) veil("A foto foi ocultada porque você saiu da tela."); });
  addEventListener("keydown", (e) => {
    const k = (e.key || "").toLowerCase();
    if ((e.ctrlKey || e.metaKey) && ["s", "p", "u"].includes(k)) e.preventDefault();
    if (e.key === "Escape" && cur) closeView();
    if (cur && e.metaKey && e.shiftKey) veil("Captura de tela não permitida.");
  }, true);
  addEventListener("keyup", (e) => {
    if (e.key === "PrintScreen" && cur) {
      veil("Captura de tela não permitida.");
      try { navigator.clipboard.writeText(""); } catch (_) {}
    }
  }, true);

  // fecha a foto se ela expirar aberta e atualiza os prazos na tela
  setInterval(() => {
    if (cur && isExpired(cur)) { closeView(); msg("Essa foto expirou."); }
    document.querySelectorAll("[data-exp]").forEach((el) => { el.textContent = left(el.dataset.exp || null); });
  }, 20000);

  // ======================================================================
  //  Área do dono
  // ======================================================================
  let photos = [], galleryToken = "";
  const thumbs = {}; // id -> Promise<ImageBitmap>

  async function owner() {
    role = "owner";
    $("#sub").textContent = "Envie fotos, defina por quanto tempo ficam disponíveis e compartilhe o link da galeria.";
    $("#logout").classList.remove("hide");
    show("#owner");
    await Promise.all([loadLink(), loadOwner()]);
  }

  async function loadLink() {
    const { data, error } = await sb.rpc("gallery_token");
    if (error) { $("#glink").textContent = "Não foi possível carregar o link: " + error.message; return; }
    galleryToken = data;
    $("#glink").textContent = linkFor(galleryToken);
  }

  $("#gcopy").onclick = async (e) => {
    if (!galleryToken) return;
    const b = e.currentTarget;
    try { await navigator.clipboard.writeText(linkFor(galleryToken)); b.textContent = "Copiado!"; setTimeout(() => (b.textContent = "Copiar link"), 2000); }
    catch (_) { msg("Copie o link manualmente: " + linkFor(galleryToken)); }
  };

  $("#gnew").onclick = async (e) => {
    const b = e.currentTarget;
    if (!confirmClick(b, "Confirmar: o link atual para de funcionar")) return;
    b.disabled = true;
    const { data, error } = await sb.rpc("new_gallery_link");
    b.disabled = false;
    if (error) return msg("Não foi possível gerar o link: " + error.message, true);
    galleryToken = data;
    $("#glink").textContent = linkFor(galleryToken);
    msg("Novo link gerado. O link antigo não funciona mais.");
  };

  async function loadOwner() {
    const { data, error } = await sb.from("photos").select("id,path,caption,created_at,expires_at").order("created_at", { ascending: false });
    if (error) return msg("Erro ao carregar: " + error.message, true);
    photos = data;
    await cleanup();
    renderPhotos();
  }

  // apaga fotos vencidas (o GitHub Action também faz isso de hora em hora)
  async function cleanup() {
    const old = photos.filter(isExpired);
    if (!old.length) return;
    await sb.storage.from("photos").remove(old.map((p) => p.path));
    await sb.from("photos").delete().in("id", old.map((p) => p.id));
    photos = photos.filter((p) => !isExpired(p));
  }

  const armed = new WeakSet(); // confirmação em dois cliques
  function confirmClick(btn, label) {
    if (armed.has(btn)) { armed.delete(btn); btn.textContent = btn.dataset.old; btn.classList.remove("pri"); return true; }
    armed.add(btn);
    btn.dataset.old = btn.textContent;
    btn.textContent = label;
    btn.classList.add("pri");
    setTimeout(() => { if (armed.has(btn)) { armed.delete(btn); btn.textContent = btn.dataset.old; btn.classList.remove("pri"); } }, 5000);
    return false;
  }

  // ---------- envio ----------
  $("#exp").onchange = () => $("#untilL").classList.toggle("hide", $("#exp").value !== "custom");

  $("#up").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = $("#file").files[0]; if (!f) return;
    let expires_at = null;
    const v = $("#exp").value;
    if (v === "custom") {
      const d = new Date($("#until").value);
      if (isNaN(d) || d <= new Date()) return msg("Escolha uma data futura.", true);
      expires_at = d.toISOString();
    } else if (+v) expires_at = new Date(Date.now() + +v).toISOString();

    const b = $("#send"); b.disabled = true; b.textContent = "Enviando…";
    try {
      // reduz para no máximo 2400 px e remove metadados (localização etc.)
      const bmp = await createImageBitmap(f);
      const s = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.88));
      const path = crypto.randomUUID() + ".jpg";
      const up = await sb.storage.from("photos").upload(path, blob, { contentType: "image/jpeg" });
      if (up.error) throw up.error;
      const ins = await sb.from("photos").insert({ path, caption: $("#cap").value.trim() || null, expires_at });
      if (ins.error) { await sb.storage.from("photos").remove([path]); throw ins.error; }
      $("#up").reset(); $("#untilL").classList.add("hide");
      msg("Foto enviada. Ela já aparece para quem tem o link da galeria.");
      loadOwner();
    } catch (err) {
      msg("Não foi possível enviar: " + (err.message || err), true);
    } finally {
      b.disabled = false; b.textContent = "Enviar";
    }
  });

  // ---------- fotos do dono ----------
  function thumb(p) {
    if (!thumbs[p.id]) thumbs[p.id] = sb.storage.from("photos").download(p.path).then((r) => { if (r.error) throw r.error; return createImageBitmap(r.data); });
    return thumbs[p.id];
  }

  function renderPhotos() {
    const g = $("#ownerGrid");
    if (!photos.length) { g.innerHTML = '<p class="empty">Nenhuma foto ainda. Envie a primeira acima.</p>'; return; }
    g.innerHTML = photos.map((p) => `<article class="ph" data-p="${esc(p.id)}">
        <button class="th" type="button" data-open="${esc(p.id)}" aria-label="Ver foto"><canvas width="360" height="270"></canvas><span>Ver</span></button>
        <div class="bd"><b>${esc(p.caption || "Sem legenda")}</b>
          <span class="meta">Enviada ${esc(fmt(p.created_at))} · <span class="exp" data-exp="${esc(p.expires_at || "")}">${esc(left(p.expires_at))}</span></span>
          <div class="row"><button class="sm" type="button" data-del="${esc(p.id)}">Excluir foto</button></div>
        </div></article>`).join("");
    photos.forEach((p) => {
      const c = g.querySelector(`[data-p="${CSS.escape(p.id)}"] canvas`);
      thumb(p).then((i) => {
        const x = c.getContext("2d"), s = Math.max(c.width / i.width, c.height / i.height);
        x.drawImage(i, (c.width - i.width * s) / 2, (c.height - i.height * s) / 2, i.width * s, i.height * s);
      }).catch(() => {});
    });
  }

  $("#ownerGrid").addEventListener("click", async (e) => {
    const o = e.target.closest("[data-open]");
    if (o) {
      const p = photos.find((x) => x.id === o.dataset.open);
      try { showPhoto(p, await thumb(p)); } catch (_) { msg("Não foi possível abrir.", true); }
      return;
    }
    const d = e.target.closest("[data-del]");
    if (d) {
      if (!confirmClick(d, "Confirmar exclusão")) return;
      d.disabled = true;
      const p = photos.find((x) => x.id === d.dataset.del);
      const r = await sb.storage.from("photos").remove([p.path]);
      if (r.error) { d.disabled = false; return msg("Não foi possível excluir: " + r.error.message, true); }
      await sb.from("photos").delete().eq("id", p.id);
      delete thumbs[p.id];
      loadOwner();
    }
  });

  start().catch((err) => fatal("Erro inesperado: " + (err.message || err)));
})();
