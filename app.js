"use strict";
(() => {
  // ---------- utilidades ----------
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (t) => new Date(t).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const LABEL = { abriu: "abriu a foto", print: "possível print", saiu: "saiu da tela" };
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
  const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, "0")).join("");
  const linkFor = (token) => location.origin + location.pathname + "#c=" + token;

  // ---------- Supabase ----------
  const C = window.CONFIG || {};
  if (!window.supabase || !/^https:\/\/.+/.test(C.SUPABASE_URL || "") || /SEU-PROJETO|COLE-AQUI/.test(C.SUPABASE_URL + C.SUPABASE_KEY)) {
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

  let role = null;            // "owner" | "viewer"
  let viewerName = "";
  let cur = null, curImg = null;

  // ======================================================================
  //  Início
  // ======================================================================
  async function start() {
    const m = location.hash.match(/^#c=([a-f0-9]{16,})$/i);
    let { data: { session } } = await sb.auth.getSession();

    if (m) {
      history.replaceState(null, "", location.pathname + location.search); // tira o token da barra de endereço
      if (session && !session.user.is_anonymous) {
        const { data: own } = await sb.rpc("is_owner");
        if (own) {
          msg("Você está conectado como dono. Para testar um link de convidado, abra-o numa janela anônima.");
          return owner();
        }
        await sb.auth.signOut();
        session = null;
      }
      if (!session) {
        const r = await sb.auth.signInAnonymously();
        if (r.error) return fatal("Não foi possível abrir o link: " + r.error.message);
      }
      const { data: name, error } = await sb.rpc("claim", { p_token: m[1] });
      if (error) return fatal(error.message);
      return viewer(name);
    }

    if (session && session.user.is_anonymous) {
      const { data: name } = await sb.rpc("whoami");
      if (name) return viewer(name);
      return fatal("Seu acesso foi removido. Peça um novo link a quem compartilhou as fotos com você.");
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
    $("#sub").textContent = "Fotos compartilhadas só com quem você escolher.";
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
  //  Área de quem vê
  // ======================================================================
  let viewerPhotos = [];

  async function viewer(name) {
    role = "viewer";
    viewerName = name || "Convidado";
    $("#sub").textContent = "Olá, " + viewerName + ". As fotos abrem com o seu nome como marca d'água, e cada acesso fica registrado para quem compartilhou.";
    show("#viewer");
    await loadViewer();
    setInterval(loadViewer, 60000);
  }

  async function loadViewer() {
    const { data, error } = await sb.from("photos").select("id,path,caption,created_at,expires_at").order("created_at", { ascending: false });
    if (error) return msg("Não foi possível carregar as fotos: " + error.message, true);
    viewerPhotos = data || [];
    const g = $("#viewerGrid");
    if (!viewerPhotos.length) { g.innerHTML = '<p class="empty">Nenhuma foto disponível para você no momento.</p>'; return; }
    g.innerHTML = viewerPhotos.map((p) => `
      <article class="ph">
        <button class="th" type="button" data-open="${esc(p.id)}" aria-label="Ver foto">${LOCK}<span>Ver</span></button>
        <div class="bd"><b>${esc(p.caption || "Sem legenda")}</b>
          <span class="meta">${esc(fmt(p.created_at))} · <span class="exp">${esc(left(p.expires_at))}</span></span></div>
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
      const r = await sb.rpc("log_event", { p_photo: p.id, p_event: "abriu" });
      if (r.error) return msg(r.error.message, true);
      const d = await sb.storage.from("photos").download(p.path);
      if (d.error) return msg("Não foi possível carregar a foto.", true);
      curImg = await createImageBitmap(d.data);
      cur = p;
      msg("");
      $("#vcap").textContent = p.caption || "";
      $("#veil").classList.add("hide");
      $("#view").classList.remove("hide");
      draw();
    } catch (err) {
      msg("Não foi possível abrir a foto.", true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ---------- desenho com marca d'água ----------
  function watermark(x, w, h, text, scale) {
    const fs = Math.max(13 * scale, Math.min(w, h) / 20);
    x.save();
    x.translate(w / 2, h / 2);
    x.rotate(-Math.PI / 7);
    x.font = `800 ${fs}px Manrope, sans-serif`;
    x.textAlign = "center";
    x.textBaseline = "middle";
    const tw = x.measureText(text).width + fs * 2.5, step = fs * 3.6, R = Math.hypot(w, h) / 2 + tw;
    x.lineWidth = Math.max(1, fs / 16);
    x.strokeStyle = "rgba(0,0,0,.30)";
    x.fillStyle = "rgba(255,255,255,.34)";
    for (let y = -R, r = 0; y < R; y += step, r++)
      for (let xx = -R + (r % 2) * tw / 2; xx < R; xx += tw) { x.strokeText(text, xx, y); x.fillText(text, xx, y); }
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
    const who = role === "owner" ? "Prévia do dono" : viewerName;
    watermark(x, c.width, c.height, who + " · " + fmt(Date.now()), d);
  }

  function closeView() {
    cur = null;
    if (role === "viewer" && curImg && curImg.close) curImg.close(); // no dono a imagem fica em cache
    curImg = null;
    $("#view").classList.add("hide");
    const c = $("#cv"); c.width = c.height = 1;
  }

  // ---------- proteções e alertas ----------
  const lastFlag = {};
  function flag(type) {
    if (!cur || role !== "viewer") return;
    const k = cur.id + type, t = Date.now();
    if (lastFlag[k] && t - lastFlag[k] < 4000) return;
    lastFlag[k] = t;
    sb.rpc("log_event", { p_photo: cur.id, p_event: type }).then(() => {}, () => {});
  }
  function veil(text, type) {
    if (!cur) return;
    $("#vmsg").textContent = text;
    $("#veil").classList.remove("hide");
    flag(type);
  }

  $("#close").onclick = closeView;
  $("#resume").onclick = () => { $("#veil").classList.add("hide"); draw(); };
  addEventListener("resize", () => cur && draw());
  addEventListener("contextmenu", (e) => { if (!e.target.closest("input,textarea")) e.preventDefault(); });
  addEventListener("dragstart", (e) => e.preventDefault());
  addEventListener("blur", () => veil("A foto foi ocultada porque esta janela saiu de foco.", "saiu"));
  document.addEventListener("visibilitychange", () => { if (document.hidden) veil("A foto foi ocultada porque você saiu da tela.", "saiu"); });
  addEventListener("keydown", (e) => {
    const k = (e.key || "").toLowerCase();
    if ((e.ctrlKey || e.metaKey) && ["s", "p", "u"].includes(k)) e.preventDefault();
    if (e.key === "Escape" && cur) closeView();
    if (cur && e.metaKey && e.shiftKey) veil("Atalho de captura de tela detectado. Quem compartilhou foi avisado.", "print");
  }, true);
  addEventListener("keyup", (e) => {
    if (e.key === "PrintScreen" && cur) {
      veil("Tecla Print Screen detectada. Quem compartilhou foi avisado.", "print");
      try { navigator.clipboard.writeText(""); } catch (_) {}
    }
  }, true);

  // expira enquanto está aberta
  setInterval(() => {
    if (cur && isExpired(cur)) { closeView(); msg("Essa foto expirou."); }
    document.querySelectorAll("[data-exp]").forEach((el) => { el.textContent = left(el.dataset.exp || null); });
  }, 20000);

  // ======================================================================
  //  Área do dono
  // ======================================================================
  let contacts = [], photos = [], logs = [];
  const thumbs = {}; // id -> Promise<ImageBitmap>
  const openLogs = new Set();

  async function owner() {
    role = "owner";
    $("#sub").textContent = "Envie fotos, escolha quem vê, defina o prazo e acompanhe os acessos.";
    $("#logout").classList.remove("hide");
    show("#owner");
    await loadOwner();
    setInterval(loadLogs, 30000);
  }

  async function loadOwner() {
    const [c, p] = await Promise.all([
      sb.from("contacts").select("id,name,token,max_devices,created_at,devices(count)").order("created_at"),
      sb.from("photos").select("id,path,caption,created_at,expires_at,photo_viewers(contact_id)").order("created_at", { ascending: false }),
    ]);
    if (c.error || p.error) return msg("Erro ao carregar: " + (c.error || p.error).message, true);
    contacts = c.data;
    photos = p.data;
    await cleanup();
    renderContacts();
    renderUploadViewers();
    renderPhotos();
    await loadLogs();
  }

  async function loadLogs() {
    const { data, error } = await sb.from("access_log").select("*").order("at", { ascending: false }).limit(400);
    if (error) return;
    logs = data;
    renderLogs();
  }

  // apaga fotos vencidas (o GitHub Action também faz isso de hora em hora)
  async function cleanup() {
    const old = photos.filter(isExpired);
    if (!old.length) return;
    await sb.storage.from("photos").remove(old.map((p) => p.path));
    await sb.from("photos").delete().in("id", old.map((p) => p.id));
    photos = photos.filter((p) => !isExpired(p));
  }

  // ---------- pessoas ----------
  function renderContacts() {
    const box = $("#contacts");
    if (!contacts.length) { box.innerHTML = '<p class="meta">Nenhuma pessoa ainda. Adicione alguém para gerar o link.</p>'; return; }
    box.innerHTML = contacts.map((c) => {
      const used = (c.devices && c.devices[0] && c.devices[0].count) || 0;
      return `<div class="ct" data-c="${esc(c.id)}">
        <div class="row" style="justify-content:space-between"><b>${esc(c.name)}</b>
          <span class="meta">${used} de ${c.max_devices} aparelho${c.max_devices === 1 ? "" : "s"} usando o link</span></div>
        <span class="link">${esc(linkFor(c.token))}</span>
        <div class="row">
          <button class="sm pri" type="button" data-act="copy">Copiar link</button>
          <button class="sm" type="button" data-act="regen">Gerar novo link</button>
          <button class="sm" type="button" data-act="unlink">Desconectar aparelhos</button>
          <button class="sm" type="button" data-act="del">Remover pessoa</button>
        </div></div>`;
    }).join("");
  }

  $("#addC").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#cname").value.trim();
    if (!name) return;
    const { error } = await sb.from("contacts").insert({ name, max_devices: +$("#cmax").value });
    if (error) return msg("Não foi possível adicionar: " + error.message, true);
    $("#cname").value = "";
    msg("");
    loadOwner();
  });

  const armed = new WeakSet(); // confirmação em dois cliques
  function confirmClick(btn, label) {
    if (armed.has(btn)) return true;
    armed.add(btn);
    btn.dataset.old = btn.textContent;
    btn.textContent = label;
    btn.classList.add("pri");
    setTimeout(() => { if (btn.isConnected) { armed.delete(btn); btn.textContent = btn.dataset.old; btn.classList.remove("pri"); } }, 5000);
    return false;
  }

  $("#contacts").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-act]"); if (!b) return;
    const id = b.closest("[data-c]").dataset.c;
    const c = contacts.find((x) => x.id === id); if (!c) return;
    const act = b.dataset.act;
    if (act === "copy") {
      try { await navigator.clipboard.writeText(linkFor(c.token)); b.textContent = "Copiado!"; setTimeout(() => (b.textContent = "Copiar link"), 2000); }
      catch (_) { msg("Copie o link manualmente: " + linkFor(c.token)); }
      return;
    }
    if (act === "regen") {
      if (!confirmClick(b, "Confirmar: o link antigo para de funcionar")) return;
      const { error } = await sb.from("contacts").update({ token: randomToken() }).eq("id", id);
      if (error) return msg(error.message, true);
    }
    if (act === "unlink") {
      if (!confirmClick(b, "Confirmar desconexão")) return;
      const { error } = await sb.from("devices").delete().eq("contact_id", id);
      if (error) return msg(error.message, true);
    }
    if (act === "del") {
      if (!confirmClick(b, "Confirmar remoção")) return;
      const { error } = await sb.from("contacts").delete().eq("id", id);
      if (error) return msg(error.message, true);
    }
    loadOwner();
  });

  // ---------- envio ----------
  function renderUploadViewers() {
    $("#upViewers").innerHTML = contacts.length
      ? contacts.map((c) => `<label class="chk"><input type="checkbox" value="${esc(c.id)}">${esc(c.name)}</label>`).join("")
      : '<span class="meta">Adicione pessoas lá embaixo para poder escolher quem vê.</span>';
  }

  $("#exp").onchange = () => $("#untilL").classList.toggle("hide", $("#exp").value !== "custom");

  $("#up").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = $("#file").files[0]; if (!f) return;
    const who = [...document.querySelectorAll("#upViewers input:checked")].map((i) => i.value);
    if (!who.length) return msg("Escolha pelo menos uma pessoa que pode ver a foto.", true);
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
      const ins = await sb.from("photos").insert({ path, caption: $("#cap").value.trim() || null, expires_at }).select("id").single();
      if (ins.error) throw ins.error;
      const pv = await sb.from("photo_viewers").insert(who.map((contact_id) => ({ photo_id: ins.data.id, contact_id })));
      if (pv.error) throw pv.error;
      $("#up").reset(); $("#untilL").classList.add("hide");
      msg("Foto enviada.");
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
    g.innerHTML = photos.map((p) => {
      const sel = new Set((p.photo_viewers || []).map((v) => v.contact_id));
      return `<article class="ph" data-p="${esc(p.id)}">
        <button class="th" type="button" data-open="${esc(p.id)}" aria-label="Ver foto"><canvas width="360" height="270"></canvas><span>Ver</span></button>
        <div class="bd"><b>${esc(p.caption || "Sem legenda")}</b>
          <span class="meta">Enviada ${esc(fmt(p.created_at))} · <span class="exp" data-exp="${esc(p.expires_at || "")}">${esc(left(p.expires_at))}</span></span>
          <div class="checks">${contacts.map((c) => `<label class="chk"><input type="checkbox" data-pv="${esc(c.id)}" ${sel.has(c.id) ? "checked" : ""}>${esc(c.name)}</label>`).join("")}</div>
          <div class="row"><button class="sm" type="button" data-del="${esc(p.id)}">Excluir foto</button></div>
          <details data-log="${esc(p.id)}" ${openLogs.has(p.id) ? "open" : ""}><summary>Acessos</summary><div class="lg"></div></details>
        </div></article>`;
    }).join("");
    photos.forEach((p) => {
      const c = g.querySelector(`[data-p="${CSS.escape(p.id)}"] canvas`);
      thumb(p).then((i) => {
        const x = c.getContext("2d"), s = Math.max(c.width / i.width, c.height / i.height);
        x.drawImage(i, (c.width - i.width * s) / 2, (c.height - i.height * s) / 2, i.width * s, i.height * s);
      }).catch(() => {});
    });
    renderLogs();
  }

  $("#ownerGrid").addEventListener("click", async (e) => {
    const o = e.target.closest("[data-open]");
    if (o) {
      const p = photos.find((x) => x.id === o.dataset.open);
      try { curImg = await thumb(p); cur = p; $("#vcap").textContent = p.caption || ""; $("#veil").classList.add("hide"); $("#view").classList.remove("hide"); draw(); } catch (_) { msg("Não foi possível abrir.", true); }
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

  // marcar/desmarcar quem vê uma foto já enviada
  $("#ownerGrid").addEventListener("change", async (e) => {
    const i = e.target.closest("[data-pv]"); if (!i) return;
    const photo_id = i.closest("[data-p]").dataset.p, contact_id = i.dataset.pv;
    i.disabled = true;
    const r = i.checked
      ? await sb.from("photo_viewers").insert({ photo_id, contact_id })
      : await sb.from("photo_viewers").delete().eq("photo_id", photo_id).eq("contact_id", contact_id);
    i.disabled = false;
    if (r.error) { i.checked = !i.checked; msg(r.error.message, true); }
  });

  $("#ownerGrid").addEventListener("toggle", (e) => {
    const d = e.target;
    if (d.dataset && d.dataset.log) d.open ? openLogs.add(d.dataset.log) : openLogs.delete(d.dataset.log);
  }, true);

  // ---------- registros ----------
  function line(l, withCaption) {
    const who = l.contact_name || "Alguém";
    const what = LABEL[l.event] || l.event;
    const cap = withCaption ? " · " + (l.caption || "foto") : "";
    return `<div class="ev ${l.event !== "abriu" ? "alert" : ""}"><span>${esc(who)} — ${esc(what)}${esc(cap)}</span><span>${esc(fmt(l.at))}</span></div>`;
  }

  function renderLogs() {
    document.querySelectorAll("[data-log]").forEach((d) => {
      const evs = logs.filter((l) => l.photo_id === d.dataset.log);
      const people = new Set(evs.filter((l) => l.event === "abriu").map((l) => l.contact_id)).size;
      const alerts = evs.filter((l) => l.event !== "abriu").length;
      d.querySelector("summary").textContent = `Acessos: ${people} pessoa${people === 1 ? "" : "s"}` + (alerts ? ` · ${alerts} alerta${alerts === 1 ? "" : "s"}` : "");
      d.querySelector(".lg").innerHTML = evs.length ? evs.slice(0, 60).map((l) => line(l, false)).join("") : '<span class="meta">Ninguém abriu ainda.</span>';
    });
    $("#activity").innerHTML = logs.length ? logs.slice(0, 40).map((l) => line(l, true)).join("") : '<p class="meta">Ainda não há acessos registrados.</p>';
  }

  start().catch((err) => fatal("Erro inesperado: " + (err.message || err)));
})();
