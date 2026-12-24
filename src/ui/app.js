"use strict";
const $ = id => document.getElementById(id);
const daysOfWeek = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const targets = {host: "宿主机", qemu: "虚拟机", lxc: "LXC 容器"};
const statuses = {queued: "排队中", running: "执行中", success: "成功", failed: "失败",
  interrupted: "已中断", submitted: "电源操作已提交"};
const pages = {monitor: "监控概览", plans: "计划任务", scripts: "自定义脚本", history: "执行记录"};
const currentPage = () => Object.keys(pages).includes(location.hash.slice(1)) ? location.hash.slice(1) : "monitor";
let session = null, state = null, page = currentPage(), toastTimer;

function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = String(text);
  if (cls) n.className = cls;
  return n;
}
function button(text, fn, cls = "mini") {
  const b = el("button", text, cls); b.type = "button";
  b.addEventListener("click", fn); return b;
}
function toast(text) {
  $("toast").textContent = text; $("toast").hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $("toast").hidden = true, 3500);
}
function showLogin() {
  session = state = null; monitorView.activate(false, true); $("app").hidden = true; $("login").hidden = false;
  document.querySelectorAll("dialog[open]").forEach(d => d.close());
}
async function api(path, data) {
  const opts = {credentials: "same-origin", headers: {}};
  if (data !== undefined) {
    opts.method = "POST"; opts.headers["Content-Type"] = "application/json";
    if (session) opts.headers["X-CSRF-Token"] = session.csrf;
    opts.body = JSON.stringify(data);
  }
  const response = await fetch(path, opts), body = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== "/api/login") showLogin();
    throw new Error(body.error || "请求失败");
  }
  return body;
}
async function openSession() {
  session = await api("/api/session");
  $("login").hidden = true; $("app").hidden = false; render();
  if (page !== "monitor") await refresh();
}
async function refresh(quiet = false) {
  const active = session;
  if (!active) return;
  try {
    const data = await api("/api/state");
    if (active === session) { state = data; render(); }
  } catch (e) {
    if (active !== session) return;
    if (!state && page !== "monitor") $("list").replaceChildren(el("p", "暂时无法读取任务。请点击刷新重试。", "empty"));
    if (!quiet) toast(e.message);
  }
}
function table(headers) {
  const wrap = el("div", null, "table-wrap"), t = el("table"), head = el("thead"), tr = el("tr");
  headers.forEach(h => tr.append(el("th", h))); head.append(tr);
  const body = el("tbody"); t.append(head, body); wrap.append(t); $("list").append(wrap); return body;
}
function cell(row, content) {
  const td = el("td");
  if (content instanceof Node) td.append(content); else td.textContent = content == null ? "—" : String(content);
  row.append(td);
}
function targetName(target, vmid) {
  if (target === "host") return "宿主机";
  const g = state.guests.find(x => x.kind === target && x.vmid === vmid);
  return (target === "qemu" ? "VM " : "CT ") + vmid + (g ? " · " + g.name : "");
}
function scheduleText(p) {
  if (p.mode === "boot") return "宿主机启动后";
  if (p.mode === "once") return p.date + " " + p.at;
  if (p.mode === "weekly") return p.days.map(d => daysOfWeek[d]).join("、") + " " + p.at;
  return "每天 " + p.at;
}
function render() {
  if (!session) return;
  $("node").textContent = session.node;
  $("mainView").dataset.page = page;
  $("title").textContent = pages[page];
  $("crumb").textContent = page === "monitor" ? "监控" : "自动化";
  $("monitorView").hidden = $("monitorControls").hidden = page !== "monitor";
  $("schedulerView").hidden = $("subtitle").hidden = page === "monitor";
  $("create").hidden = !state || page === "history" || page === "monitor";
  document.querySelectorAll(".nav").forEach(b => {
    const active = b.dataset.page === page;
    b.classList.toggle("active", active);
    if (active) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  });
  monitorView.activate(page === "monitor");
  if (page === "monitor") return;
  $("panelTitle").textContent = pages[page];
  if (!state) {
    $("subtitle").textContent = "";
    $("list").replaceChildren(el("p", "正在读取任务…", "empty"));
    return;
  }
  $("total").textContent = state.workflows.length;
  $("enabled").textContent = state.workflows.filter(p => p.enabled).length;
  $("scriptCount").textContent = state.scripts.length;
  $("clock").textContent = "节点时间：" + state.time;
  $("list").replaceChildren();
  if (page === "plans") {
    $("title").textContent = $("panelTitle").textContent = "计划任务";
    $("subtitle").textContent = "统一管理宿主机、虚拟机和容器的操作与脚本。";
    $("create").textContent = "＋ 新建计划"; renderPlans();
  } else if (page === "scripts") {
    $("title").textContent = $("panelTitle").textContent = "自定义脚本";
    $("subtitle").textContent = "编写可重复加入计划的脚本。";
    $("create").textContent = "＋ 新建脚本"; renderScripts();
  } else {
    $("title").textContent = $("panelTitle").textContent = "执行记录";
    $("subtitle").textContent = "查看最近 100 次计划执行结果。"; renderHistory();
  }
}
$( "loginForm" ).addEventListener("submit", async e => {
  e.preventDefault();
  try {
    await api("/api/login", {password: $("password").value});
    $("password").value = ""; $("loginError").textContent = ""; await openSession();
  } catch (err) { $("loginError").textContent = err.message; }
});
$("logout").addEventListener("click", async () => {
  try { await api("/api/logout", {}); showLogin(); } catch (e) { toast(e.message); }
});
document.querySelectorAll(".nav").forEach(b => b.addEventListener("click", () => {
  if (b.dataset.page !== page) location.hash = b.dataset.page;
}));
window.addEventListener("hashchange", () => {
  page = currentPage();
  render();
  if (session && page !== "monitor") refresh(true);
});
$("create").addEventListener("click", () => page === "plans" ? openPlan() : openScript());
$("refresh").addEventListener("click", () => refresh());
$("detailClose").addEventListener("click", () => $("detail").close());
function selectTheme(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const label = dark ? "切换浅色模式" : "切换深色模式";
  $("themeSwitch").setAttribute("aria-pressed", String(dark));
  $("themeSwitch").setAttribute("aria-label", label);
  $("themeSwitch").title = label;
  $("themeIcon").setAttribute("href", dark ? "#i-sun" : "#i-moon");
}
let dark = false;
try { dark = localStorage.getItem("pve-theme") === "dark"; } catch (_) { /* storage may be blocked */ }
selectTheme(dark);
$("themeSwitch").addEventListener("click", () => {
  dark = !dark;
  selectTheme(dark);
  try { localStorage.setItem("pve-theme", dark ? "dark" : "light"); } catch (_) { /* storage may be blocked */ }
});
monitorView.setup();
initEditors();
openSession().catch(err => { if (err.message !== "请登录") $("loginError").textContent = err.message; });
setInterval(() => { if (session && page !== "monitor" && !document.hidden) refresh(true); }, 15000);
