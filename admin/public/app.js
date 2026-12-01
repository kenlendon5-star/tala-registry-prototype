const $ = (s) => document.querySelector(s);
const fmt = (ms) => new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const PAGE = 10;
let token = sessionStorage.getItem("rbi_token");
let residents = [], page = 1, editingId = null, tick = null;

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function toast(msg, bad) { const t = $("#toast"); t.textContent = msg; t.className = "toast" + (bad ? " bad" : ""); t.hidden = false; clearTimeout(t._t); t._t = setTimeout(() => (t.hidden = true), 3200); }
function confirmBox(title, msg, label = "Confirm") {
  return new Promise((resolve) => {
    $("#ctitle").textContent = title; $("#cmsg").textContent = msg; $("#cyes").textContent = label;
    const d = $("#cdlg"); const done = (v) => { d.close(); resolve(v); };
    $("#cyes").onclick = () => done(true); $("#cno").onclick = () => done(false); d.showModal();
  });
}
async function api(path, method = "GET", body) {
  const res = await fetch("/api" + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token) { logout(); throw new Error("Session expired. Please sign in again."); }
  if (!res.ok) throw new Error(data.issues?.join(", ") || data.error || "Request failed");
  return data;
}
const run = (fn) => fn().catch((e) => toast(e.message, true));
const initials = (n) => n.split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
const age = (b) => { const d = new Date(b), n = new Date(); let a = n.getFullYear() - d.getFullYear(); if (n < new Date(n.getFullYear(), d.getMonth(), d.getDate())) a--; return a; };
const left = (ms) => { const m = Math.floor((ms - Date.now()) / 60000); return m <= 0 ? "Expired" : `${Math.floor(m / 60)}h ${m % 60}m left`; };

// ---------- auth ----------
function show(on) { $("#login").hidden = on; $("#app").hidden = !on; }
function logout() { token = null; sessionStorage.clear(); clearInterval(tick); show(false); }
function enter(name) {
  $("#wname").textContent = name; $("#av").textContent = initials(name); show(true); go("dashboard");
  clearInterval(tick); tick = setInterval(() => {
    $("#clock").textContent = new Date().toLocaleString([], { dateStyle: "full", timeStyle: "short" });
    document.querySelectorAll("[data-exp]").forEach((n) => (n.textContent = left(Number(n.dataset.exp))));
  }, 1000);
}
$("#lform").onsubmit = async (e) => {
  e.preventDefault(); $("#lerr").textContent = "";
  try {
    const r = await api("/auth/login", "POST", { username: $("#lu").value, password: $("#lp").value });
    if (r.role !== "admin") throw new Error("This console is for administrators only");
    token = r.token; sessionStorage.setItem("rbi_token", token); sessionStorage.setItem("rbi_name", r.name); $("#lp").value = ""; enter(r.name);
  } catch (err) { $("#lerr").textContent = err.message; }
};
$("#logout").onclick = logout;

// ---------- navigation ----------
const loaders = { dashboard: loadDashboard, residents: loadResidents, trackers: loadTrackers, audit: loadAudit };
const titles = { dashboard: "Dashboard", residents: "Residents", trackers: "Field Trackers", audit: "Audit Log" };
function go(tab) {
  document.querySelectorAll("#nav button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  for (const t in titles) $("#t-" + t).hidden = t !== tab;
  $("#title").textContent = titles[tab]; run(loaders[tab]);
}
document.querySelectorAll("#nav button").forEach((b) => (b.onclick = () => go(b.dataset.tab)));

// ---------- dashboard ----------
function bars(box, rows) {
  box.replaceChildren(); const max = Math.max(1, ...rows.map((r) => r[1]));
  if (!rows.length) return box.append(el("div", "empty", "No data yet"));
  for (const [label, n] of rows) {
    const row = el("div", "hb"), track = el("i"), fill = el("b");
    fill.style.width = (n / max) * 100 + "%"; track.append(fill);
    row.append(el("span", null, label), track, el("span", null, String(n))); box.append(row);
  }
}
async function loadDashboard() {
  const s = await api("/admin/stats"); const box = $("#stats"); box.replaceChildren();
  const cards = [["Total residents", s.residents], ["Male", s.male], ["Female", s.female], ["Households", s.households],
    ["Pending approvals", s.pendingTrackers, s.pendingTrackers > 0], ["Trackers with live access", s.activeTrackers]];
  for (const [label, n, alert] of cards) { const c = el("div", "stat" + (alert ? " alert" : "")); c.append(el("span", null, label), el("b", null, String(n))); box.append(c); }
  bars($("#ageBars"), [["Minors (0–17)", s.ages.minor], ["Adults (18–59)", s.ages.adult], ["Seniors (60+)", s.ages.senior]]);
  bars($("#purokBars"), Object.entries(s.puroks).sort((a, b) => b[1] - a[1]).slice(0, 6));
  const tb = $("#recent"); tb.replaceChildren();
  for (const a of s.recent) { const tr = el("tr"); [fmt(a.at), a.actor, a.action, a.detail ?? ""].forEach((v) => tr.append(el("td", null, v))); tb.append(tr); }
  badge(s.pendingTrackers);
}
function badge(n) { $("#pend").hidden = !n; $("#pend").textContent = n; }

// ---------- residents ----------
async function loadResidents() {
  residents = await api("/admin/residents");
  const sel = $("#fpurok"), cur = sel.value; sel.replaceChildren(new Option("All puroks", ""));
  [...new Set(residents.map((r) => r.purok).filter(Boolean))].sort().forEach((p) => sel.append(new Option(p, p))); sel.value = cur;
  page = 1; renderResidents();
}
function filtered() {
  const q = $("#q").value.trim().toLowerCase(), p = $("#fpurok").value, s = $("#fsex").value;
  return residents.filter((r) => (!p || r.purok === p) && (!s || r.sex === s) &&
    (!q || [r.fullName, r.address, r.householdNo].some((v) => (v ?? "").toLowerCase().includes(q))));
}
function renderResidents() {
  const list = filtered(), pages = Math.max(1, Math.ceil(list.length / PAGE)); page = Math.min(page, pages);
  const tb = $("#rows"); tb.replaceChildren();
  if (!list.length) { const tr = el("tr"), td = el("td", "empty", "No residents found"); td.colSpan = 6; tr.append(td); tb.append(tr); }
  for (const r of list.slice((page - 1) * PAGE, page * PAGE)) {
    const tr = el("tr"), n = el("td"), who = el("div", "person");
    who.append(el("span", "avatar", initials(r.fullName)), el("span", null, r.fullName)); n.append(who); tr.append(n);
    tr.append(el("td", null, `${age(r.birthdate)} · ${r.sex === "M" ? "Male" : "Female"}`), el("td", null, [r.address, r.purok].filter(Boolean).join(" · ")),
      el("td", null, r.householdNo ?? "—"), el("td", null, r.contactNo ?? "—"));
    const a = el("td"), acts = el("div", "acts");
    const edit = el("button", "btn ghost sm", "Edit"); edit.onclick = () => openForm(r);
    const del = el("button", "btn danger sm", "Delete");
    del.onclick = async () => { if (await confirmBox("Delete resident?", `${r.fullName} will be permanently removed. This cannot be undone.`, "Delete")) run(async () => { await api("/admin/residents/" + r.id, "DELETE"); toast("Resident deleted"); await loadResidents(); }); };
    acts.append(edit, del); a.append(acts); tr.append(a); tb.append(tr);
  }
  $("#count").textContent = `${list.length} resident${list.length === 1 ? "" : "s"}`; $("#pg").textContent = `Page ${page} of ${pages}`;
  $("#prev").disabled = page <= 1; $("#next").disabled = page >= pages;
}
$("#q").oninput = () => { page = 1; renderResidents(); }; $("#fpurok").onchange = $("#fsex").onchange = () => { page = 1; renderResidents(); };
$("#prev").onclick = () => { page--; renderResidents(); }; $("#next").onclick = () => { page++; renderResidents(); };
$("#add").onclick = () => openForm(null);
function openForm(r) {
  editingId = r?.id ?? null; $("#dt").textContent = r ? "Edit resident" : "Add resident"; $("#derr").textContent = "";
  const f = $("#rf"); f.reset(); if (r) for (const [k, v] of Object.entries(r)) if (f.elements[k]) f.elements[k].value = v ?? "";
  $("#dlg").showModal();
}
$("#dcancel").onclick = () => $("#dlg").close();
$("#rf").onsubmit = async (e) => {
  e.preventDefault(); const body = Object.fromEntries(new FormData(e.target)); for (const k in body) if (body[k] === "") body[k] = null;
  try { await api(editingId ? "/admin/residents/" + editingId : "/admin/residents", editingId ? "PUT" : "POST", body); $("#dlg").close(); toast(editingId ? "Resident updated" : "Resident added"); await loadResidents(); }
  catch (err) { $("#derr").textContent = err.message; }
};

// ---------- field trackers ----------
const hoursSelect = () => { const s = el("select"); for (const h of [8, 12, 24]) s.append(new Option(h + " hours", h)); s.style.width = "auto"; return s; };
async function loadTrackers() {
  const list = await api("/admin/trackers"), pend = list.filter((t) => t.status === "pending"); badge(pend.length);
  const pb = $("#pendingBox"); pb.replaceChildren();
  if (pend.length) {
    const p = el("div", "panel"); p.append(el("h3", null, `Pending approval (${pend.length})`));
    for (const t of pend) {
      const c = el("div", "pending-card"), info = el("div"); info.append(el("b", null, t.fullName), el("div", "muted", `@${t.username} · requested ${fmt(t.createdAt)}`));
      const acts = el("div", "acts"), sel = hoursSelect(), ok = el("button", "btn ok sm", "Approve"), no = el("button", "btn ghost sm", "Reject");
      ok.onclick = () => run(async () => { await api(`/admin/trackers/${t.id}/approve`, "POST", { hours: Number(sel.value) }); toast(`${t.fullName} approved for ${sel.value}h`); loadTrackers(); });
      no.onclick = async () => { if (await confirmBox("Reject request?", `${t.fullName} will not get access.`, "Reject")) run(async () => { await api(`/admin/trackers/${t.id}/reject`, "POST"); loadTrackers(); }); };
      acts.append(sel, ok, no); c.append(info, acts); p.append(c);
    }
    pb.append(p);
  }
  const tb = $("#trows"); tb.replaceChildren();
  if (!list.length) { const tr = el("tr"), td = el("td", "empty", "No field trackers have registered yet"); td.colSpan = 4; tr.append(td); tb.append(tr); }
  for (const t of list) {
    const tr = el("tr"), n = el("td"), who = el("div", "person"), nm = el("div");
    nm.append(el("div", null, t.fullName), el("small", "muted", "@" + t.username)); who.append(el("span", "avatar", initials(t.fullName)), nm); n.append(who); tr.append(n);
    const st = el("td"); st.append(el("span", "pill " + t.status, t.status)); tr.append(st);
    const ac = el("td"); if (t.accessExpiresAt) { const s = el("span", null, left(t.accessExpiresAt)); s.dataset.exp = t.accessExpiresAt; ac.append(s, el("div", "muted", "until " + fmt(t.accessExpiresAt))); } else ac.textContent = t.status === "approved" ? "Expired – re-approve" : "—"; tr.append(ac);
    const a = el("td"), acts = el("div", "acts");
    if (t.status !== "pending") {
      const sel = hoursSelect(), go = el("button", "btn sm", t.accessExpiresAt ? "Renew" : "Grant access");
      go.onclick = () => run(async () => { await api(`/admin/trackers/${t.id}/approve`, "POST", { hours: Number(sel.value) }); toast("Access granted for " + sel.value + "h"); loadTrackers(); });
      acts.append(sel, go);
    }
    if (t.accessExpiresAt) { const rv = el("button", "btn danger sm", "Revoke now"); rv.onclick = async () => { if (await confirmBox("Revoke access?", `${t.fullName} loses access immediately.`, "Revoke")) run(async () => { await api(`/admin/trackers/${t.id}/revoke`, "POST"); toast("Access revoked"); loadTrackers(); }); }; acts.append(rv); }
    a.append(acts); tr.append(a); tb.append(tr);
  }
}
async function loadAudit() {
  const list = await api("/admin/audit"), tb = $("#arows"); tb.replaceChildren();
  for (const a of list) { const tr = el("tr"); [fmt(a.at), a.actor, a.action, a.detail ?? ""].forEach((v) => tr.append(el("td", null, v))); tb.append(tr); }
}
setInterval(() => { if (token && !$("#t-trackers").hidden) loadTrackers().catch(() => {}); }, 20000);

if (token) enter(sessionStorage.getItem("rbi_name") || "Administrator");
