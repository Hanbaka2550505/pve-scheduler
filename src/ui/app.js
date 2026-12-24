"use strict";
const $ = id => document.getElementById(id);
const daysOfWeek = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const targets = {host: "宿主机", qemu: "虚拟机", lxc: "LXC 容器"};
const statuses = {queued: "排队中", running: "执行中", success: "成功", failed: "失败",
  interrupted: "已中断", submitted: "电源操作已提交"};
let state = null, page = "plans", toastTimer;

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
  state = null; $("app").hidden = true; $("login").hidden = false;
  document.querySelectorAll("dialog[open]").forEach(d => d.close());
}
async function api(path, data) {
  const opts = {credentials: "same-origin", headers: {}};
  if (data !== undefined) {
    opts.method = "POST"; opts.headers["Content-Type"] = "application/json";
    if (state) opts.headers["X-CSRF-Token"] = state.csrf;
    opts.body = JSON.stringify(data);
  }
  const response = await fetch(path, opts), body = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== "/api/login") showLogin();
    throw new Error(body.error || "请求失败");
  }
  return body;
}
async function refresh(quiet = false) {
  try {
    state = await api("/api/state");
    $("login").hidden = true; $("app").hidden = false; render();
  } catch (e) {
    if (!state && e.message !== "请登录") $("loginError").textContent = e.message;
    else if (!quiet && state) toast(e.message);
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
  if (!state) return;
  $("node").textContent = state.node; $("total").textContent = state.workflows.length;
  $("enabled").textContent = state.workflows.filter(p => p.enabled).length;
  $("scriptCount").textContent = state.scripts.length;
  $("clock").textContent = "节点时间：" + state.time;
  $("list").replaceChildren();
  document.querySelectorAll(".nav").forEach(b => b.classList.toggle("active", b.dataset.page === page));
  $("create").hidden = page === "history";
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
    $("password").value = ""; $("loginError").textContent = ""; await refresh();
  } catch (err) { $("loginError").textContent = err.message; }
});
$("logout").addEventListener("click", async () => {
  try { await api("/api/logout", {}); showLogin(); } catch (e) { toast(e.message); }
});
document.querySelectorAll(".nav").forEach(b => b.addEventListener("click", () => { page = b.dataset.page; render(); }));
$("create").addEventListener("click", () => page === "plans" ? openPlan() : openScript());
$("refresh").addEventListener("click", () => refresh());
$("detailClose").addEventListener("click", () => $("detail").close());
initEditors();
refresh(true);
setInterval(() => { if (state && !document.hidden) refresh(true); }, 15000);
