const $ = (s) => document.querySelector(s);
const fmt = (ms) => new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const PAGE = 10;
const PUROKS = ["Chrysanthemum", "Jasmin", "Ilang-Ilang", "Sampaguita", "Dama de Noche", "Dahlia", "Rosal"]; // keep identical to src/routes.ts
for (const p of PUROKS) document.querySelector('#rf select[name="purok"]').append(new Option(p, p));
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
function show(on) { document.body.classList.toggle("authed", on); window.scrollTo(0, 0); }
function logout() { token = null; sessionStorage.clear(); clearInterval(tick); show(false); }
function enter(name) {
  show(true); go("dashboard");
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
const SVG = "http://www.w3.org/2000/svg";
/** Dependency-free SVG pie chart + legend (CSP-safe: colours come from CSS classes, no inline styles). */
function pie(box, rows) {
  box.replaceChildren();
  const total = rows.reduce((a, r) => a + r[1], 0);
  if (!total) return box.append(el("div", "empty", "No data yet"));
  const wrap = el("div", "pie"), svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 120 120"); svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", rows.map(([l, n]) => `${l}: ${n}`).join(", "));
  const C = 60, R = 56; let angle = -Math.PI / 2;
  rows.forEach(([label, n], i) => {
    if (!n) return;
    const share = n / total; let shape;
    if (share > 0.9999) { shape = document.createElementNS(SVG, "circle"); shape.setAttribute("cx", C); shape.setAttribute("cy", C); shape.setAttribute("r", R); }
    else {
      const next = angle + share * 2 * Math.PI, pt = (a) => `${(C + R * Math.cos(a)).toFixed(2)} ${(C + R * Math.sin(a)).toFixed(2)}`;
      shape = document.createElementNS(SVG, "path");
      shape.setAttribute("d", `M${C} ${C} L${pt(angle)} A${R} ${R} 0 ${share > 0.5 ? 1 : 0} 1 ${pt(next)} Z`); angle = next;
    }
    shape.setAttribute("class", "slice c" + (i % 8));
    const tip = document.createElementNS(SVG, "title"); tip.textContent = `${label}: ${n} (${Math.round(share * 100)}%)`; shape.append(tip); svg.append(shape);
  });
  const legend = el("ul", "legend");
  rows.forEach(([label, n], i) => { const li = el("li"); li.append(el("i", "sw c" + (i % 8)), el("span", null, label), el("b", null, `${n} · ${Math.round((n / total) * 100)}%`)); legend.append(li); });
  wrap.append(svg, legend); box.append(wrap);
}
async function loadDashboard() {
  const s = await api("/admin/stats"); const box = $("#stats"); box.replaceChildren();
  const cards = [["Total residents", s.residents], ["Male", s.male], ["Female", s.female], ["Households", s.households],
    ["Pending approvals", s.pendingTrackers, s.pendingTrackers > 0], ["Trackers with live access", s.activeTrackers]];
  for (const [label, n, alert] of cards) { const c = el("div", "stat" + (alert ? " alert" : "")); c.append(el("span", null, label), el("b", null, String(n))); box.append(c); }
  pie($("#pieAge"), [["Minors (0–17)", s.ages.minor], ["Adults (18–59)", s.ages.adult], ["Seniors (60+)", s.ages.senior]]);
  pie($("#piePwd"), [["PWD", s.pwd.yes], ["Non-PWD", s.pwd.no]]);
  pie($("#pieSchool"), [["In school", s.school.in], ["Not in school", s.school.out]]);
  pie($("#pieAid"), [["Medical assistance", s.aid.medical], ["Financial assistance", s.aid.financial], ["Food assistance", s.aid.food]]);
  const purokRows = [...PUROKS.map((p) => [p, s.puroks[p] ?? 0]), ...Object.entries(s.puroks).filter(([k]) => !PUROKS.includes(k))];
  pie($("#purokPie"), purokRows); // fixed purok order keeps each purok's colour stable
  const tb = $("#recent"); tb.replaceChildren();
  for (const a of s.recent) { const tr = el("tr"); [fmt(a.at), a.actor, a.action, a.detail ?? ""].forEach((v) => tr.append(el("td", null, v))); tb.append(tr); }
  badge(s.pendingTrackers);
}
function badge(n) { $("#pend").hidden = !n; $("#pend").textContent = n; }

// ---------- residents ----------
async function loadResidents() {
  residents = await api("/admin/residents");
  const sel = $("#fpurok"), cur = sel.value; sel.replaceChildren(new Option("All purok", ""));
  [...PUROKS, ...[...new Set(residents.map((r) => r.purok).filter((p) => p && !PUROKS.includes(p)))].sort()].forEach((p) => sel.append(new Option(p, p))); sel.value = cur;
  const fby = $("#fby"), curBy = fby.value; fby.replaceChildren(new Option("All collector", ""));
  [...new Set(residents.map((r) => r.collectedBy))].sort().forEach((n) => fby.append(new Option(n, n))); fby.value = curBy;
  page = 1; renderResidents();
}
function filtered() {
  const q = $("#q").value.trim().toLowerCase(), p = $("#fpurok").value, s = $("#fsex").value, c = $("#fby").value;
  return residents.filter((r) => (!p || r.purok === p) && (!s || r.sex === s) && (!c || r.collectedBy === c) &&
    (!q || [r.fullName, r.alias, r.address, r.householdNo].some((v) => (v ?? "").toLowerCase().includes(q))));
}
function renderResidents() {
  const list = filtered(), pages = Math.max(1, Math.ceil(list.length / PAGE)); page = Math.min(page, pages);
  const tb = $("#rows"); tb.replaceChildren();
  if (!list.length) { const tr = el("tr"), td = el("td", "empty", "No residents found"); td.colSpan = 7; tr.append(td); tb.append(tr); }
  for (const r of list.slice((page - 1) * PAGE, page * PAGE)) {
    const tr = el("tr"), n = el("td"), who = el("div", "person");
    const nm = el("div"); nm.append(el("div", null, r.fullName)); if (r.alias) nm.append(el("small", "muted", `“${r.alias}”`));
    who.append(el("span", "avatar", initials(r.fullName)), nm); n.append(who); tr.append(n);
    tr.append(el("td", null, `${age(r.birthdate)} · ${r.sex === "M" ? "Male" : "Female"}`), el("td", null, [r.address, r.purok].filter(Boolean).join(" · ")),
      el("td", null, r.householdNo ?? "—"), el("td", null, r.contactNo ?? "—"), el("td", null, r.collectedBy));
    const a = el("td"), acts = el("div", "acts");
    const edit = el("button", "btn ghost sm", "Edit"); edit.onclick = () => openForm(r);
    const del = el("button", "btn danger sm", "Delete");
    del.onclick = async () => { if (await confirmBox("Delete resident?", `${r.fullName} will be permanently removed. This cannot be undone.`, "Delete")) run(async () => { await api("/admin/residents/" + r.id, "DELETE"); toast("Resident deleted"); await loadResidents(); }); };
    acts.append(edit, del); a.append(acts); tr.append(a); tb.append(tr);
  }
  $("#count").textContent = `${list.length} resident${list.length === 1 ? "" : "s"}`; $("#pg").textContent = `Page ${page} of ${pages}`;
  $("#prev").disabled = page <= 1; $("#next").disabled = page >= pages;
}
$("#q").oninput = () => { page = 1; renderResidents(); }; $("#fpurok").onchange = $("#fsex").onchange = $("#fby").onchange = () => { page = 1; renderResidents(); };
$("#prev").onclick = () => { page--; renderResidents(); }; $("#next").onclick = () => { page++; renderResidents(); };
$("#add").onclick = () => openForm(null);
function openForm(r) {
  editingId = r?.id ?? null; $("#dt").textContent = r ? "Edit resident" : "Add resident"; $("#derr").textContent = "";
  const f = $("#rf"); f.reset(); if (r) for (const [k, v] of Object.entries(r)) { const f1 = f.elements[k]; if (!f1) continue; if (f1.type === "checkbox") f1.checked = !!v; else { f1.value = v ?? ""; if (f1.value !== (v ?? "")) f1.value = ""; } }
  $("#dlg").showModal();
}
$("#dcancel").onclick = () => $("#dlg").close();
$("#rf").onsubmit = async (e) => {
  e.preventDefault(); const body = Object.fromEntries(new FormData(e.target)); for (const k in body) if (body[k] === "") body[k] = null;
  for (const k of ["isPwd", "inSchool", "medicalAid", "financialAid", "foodAid"]) body[k] = e.target.elements[k].checked;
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
      const c = el("div", "pending-card"), info = el("div"); info.append(el("b", null, t.fullName), el("div", "muted", `@${t.username} · requested ${fmt(t.requestedAt ?? t.createdAt)}`));
      if (t.reRequest) info.append(el("div", "pill pending", "Access renewal request"));
      const acts = el("div", "acts"), sel = hoursSelect(), ok = el("button", "btn ok sm", "Approve"), no = el("button", "btn ghost sm", "Reject");
      ok.onclick = () => run(async () => { await api(`/admin/trackers/${t.id}/approve`, "POST", { hours: Number(sel.value) }); toast(`${t.fullName} approved for ${sel.value}h`); loadTrackers(); });
      no.onclick = async () => { if (await confirmBox("Reject request?", `${t.fullName} will not get access.`, "Reject")) run(async () => { await api(`/admin/trackers/${t.id}/reject`, "POST"); loadTrackers(); }); };
      acts.append(sel, ok, no); c.append(info, acts); p.append(c);
    }
    pb.append(p);
  }
  const tb = $("#trows"); tb.replaceChildren();
  if (!list.length) { const tr = el("tr"), td = el("td", "empty", "No field trackers have registered yet"); td.colSpan = 4; tr.append(td); tb.append(tr); }
  for (const t of list.filter((x) => x.status !== "pending")) {
    const live = !!t.accessExpiresAt, tr = el("tr"), n = el("td"), who = el("div", "person"), nm = el("div");
    nm.append(el("div", null, t.fullName), el("small", "muted", "@" + t.username)); who.append(el("span", "avatar", initials(t.fullName)), nm); n.append(who); tr.append(n);
    const st = el("td"), label = t.status === "revoked" ? "blocked" : t.status; st.append(el("span", "pill " + (label === "blocked" ? "blocked" : t.status), label));
    if (t.online) st.append(el("span", "pill online", "● Active now")); tr.append(st);
    const ac = el("td");
    if (live) { const s = el("span", null, left(t.accessExpiresAt)); s.dataset.exp = t.accessExpiresAt; ac.append(s, el("div", "muted", "until " + fmt(t.accessExpiresAt))); }
    else ac.textContent = t.status === "approved" ? "Logged out / expired" : "No access";
    tr.append(ac);
    const a = el("td"), acts = el("div", "acts"), sel = hoursSelect();
    const grant = el("button", "btn sm", t.status === "approved" ? (live ? "Re-issue" : "Grant access") : "Approve");
    grant.title = live ? "Starts a fresh window. The tracker must sign in again." : "Give access for the selected hours";
    grant.onclick = () => run(async () => { await api(`/admin/trackers/${t.id}/approve`, "POST", { hours: Number(sel.value) }); toast(`Access granted for ${sel.value}h`); loadTrackers(); });
    acts.append(sel, grant);
    if (live) {
      const out = el("button", "btn warn sm", "Log out now");
      out.onclick = async () => { if (await confirmBox("Log out this tracker?", `${t.fullName} is signed out immediately and the data is cleared from their phone. You can grant access again later.`, "Log out")) run(async () => { await api(`/admin/trackers/${t.id}/logout`, "POST"); toast(t.fullName + " logged out"); loadTrackers(); }); };
      acts.append(out);
    }
    if (t.status === "approved") {
      const bl = el("button", "btn danger sm", "Block");
      bl.onclick = async () => { if (await confirmBox("Block this account?", `${t.fullName} loses access immediately and cannot sign in until you approve again.`, "Block")) run(async () => { await api(`/admin/trackers/${t.id}/revoke`, "POST"); toast(t.fullName + " blocked"); loadTrackers(); }); };
      acts.append(bl);
    }
    a.append(acts); tr.append(a); tb.append(tr);
  }
}
$("#logoutAll").onclick = async () => {
  if (await confirmBox("Log out ALL field trackers?", "Every field tracker is signed out right now and their phones are cleared. Use this for end-of-day or an emergency.", "Log out everyone"))
    run(async () => { const r = await api("/admin/trackers/logout-all", "POST"); toast(`${r.loggedOut} session(s) ended`); loadTrackers(); });
};
$("#pwtoggle").onclick = () => {
  const i = $("#lp"), b = $("#pwtoggle"), show = i.type === "password";
  i.type = show ? "text" : "password"; b.classList.toggle("on", show);
  b.setAttribute("aria-label", show ? "Hide password" : "Show password"); b.title = show ? "Hide password" : "Show password"; i.focus();
};
async function loadAudit() {
  const list = await api("/admin/audit"), tb = $("#arows"); tb.replaceChildren();
  for (const a of list) { const tr = el("tr"); [fmt(a.at), a.actor, a.action, a.detail ?? ""].forEach((v) => tr.append(el("td", null, v))); tb.append(tr); }
}
setInterval(() => { if (token && !$("#t-trackers").hidden) loadTrackers().catch(() => {}); }, 15000);

if (token) enter(sessionStorage.getItem("rbi_name") || "Administrator");
