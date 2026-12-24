"use strict";
const $ = id => document.getElementById(id);
const labels = {
  start: "启动", shutdown: "正常关机", reboot: "重启",
  daily: "每天", weekly: "每周", once: "单次",
  queued: "排队中", running: "执行中", success: "成功",
  failed: "失败", interrupted: "已中断", schedule: "定时", manual: "手动"
};
const weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
let state = null, page = "schedules", editing = null, toastTimer;

function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text !== undefined && text !== null) n.textContent = String(text);
  if (cls) n.className = cls;
  return n;
}
function button(text, fn, cls = "mini") {
  const b = el("button", text, cls);
  b.type = "button";
  b.addEventListener("click", fn);
  return b;
}
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").hidden = true, 3500);
}
function showLogin() {
  state = null;
  $("app").hidden = true;
  $("login").hidden = false;
  if ($("editor").open) $("editor").close();
  if ($("detail").open) $("detail").close();
  if ($("workflowEditor").open) $("workflowEditor").close();
}
async function api(path, data) {
  const opts = {credentials: "same-origin", headers: {}};
  if (data !== undefined) {
    opts.method = "POST";
    opts.headers["Content-Type"] = "application/json";
    if (state) opts.headers["X-CSRF-Token"] = state.csrf;
    opts.body = JSON.stringify(data);
  }
  const response = await fetch(path, opts);
  const body = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== "/api/login") showLogin();
    throw new Error(body.error || "请求失败");
  }
  return body;
}
async function refresh(quiet = false) {
  try {
    state = await api("/api/state");
    $("login").hidden = true;
    $("app").hidden = false;
    render();
  } catch (e) {
    if (!quiet && state) toast(e.message);
    if (!state && e.message !== "请登录") $("loginError").textContent = e.message;
  }
}
function guestName(kind, id) {
  const g = state.guests.find(x => x.kind === kind && x.vmid === id);
  return (kind === "qemu" ? "VM" : "CT") + " " + id + (g ? " · " + g.name : "");
}
function badge(text, cls) { return el("span", text, "badge " + cls); }
function cell(row, content) {
  const td = el("td");
  if (content instanceof Node) td.append(content);
  else td.textContent = content == null ? "—" : String(content);
  row.append(td);
  return td;
}
function table(headers) {
  const wrap = el("div", null, "table-wrap"), t = el("table"), head = el("thead"), tr = el("tr");
  headers.forEach(h => tr.append(el("th", h)));
  head.append(tr);
  const body = el("tbody");
  t.append(head, body); wrap.append(t);
  $("list").append(wrap);
  return body;
}
function scheduleText(s) {
  if (s.mode === "once") return s.date + " " + s.at;
  if (s.mode === "weekly") return s.days.map(d => weekdays[d]).join("、") + " " + s.at;
  return "每天 " + s.at;
}
async function operate(s, op) {
  if (op === "delete" && !confirm("删除计划“" + s.name + "”？执行记录会保留。")) return;
  if (op === "run" && !confirm("立即执行“" + s.name + "”： " + labels[s.action] + " " + guestName(s.kind, s.vmid) + "？")) return;
  try {
    await api("/api/schedules/" + s.id + "/" + op, {});
    toast(op === "run" ? "已加入执行队列" : op === "delete" ? "计划已删除" : "计划已更新");
    await refresh(true);
  } catch (e) { toast(e.message); }
}
function render() {
  if (!state) return;
  if (page === "workflows") return renderWorkflows();
  $("node").textContent = state.node;
  $("total").textContent = state.schedules.length;
  $("enabled").textContent = state.schedules.filter(s => s.enabled).length;
  $("recent").textContent = state.runs.length ? labels[state.runs[0].status] : "—";
  $("clock").textContent = "节点时间：" + state.time + " · 按宿主机本地时间执行";
  $("list").replaceChildren();
  const history = page === "history";
  $("title").textContent = history ? "执行记录" : "计划任务";
  $("subtitle").textContent = history ? "查看最近 100 次操作的结果。" : "管理本节点虚拟机与容器的定时操作。";
  $("panelTitle").textContent = history ? "最近执行" : "计划列表";
  $("create").hidden = history;
  document.querySelectorAll(".nav").forEach(b => b.classList.toggle("active", b.dataset.page === page));
  if (history) {
    if (!state.runs.length) return $("list").append(el("p", "暂无执行记录", "empty"));
    const body = table(["任务", "客机", "操作", "创建时间", "状态", "详情"]);
    state.runs.forEach(r => {
      const tr = el("tr");
      cell(tr, r.name); cell(tr, guestName(r.kind, r.vmid)); cell(tr, labels[r.action]);
      cell(tr, r.created.replace("T", " ").slice(0, 19));
      cell(tr, badge(labels[r.status] || r.status, r.status));
      cell(tr, button("查看", () => {
        $("detailMeta").textContent = r.name + " · " + labels[r.source] + " · " + (labels[r.status] || r.status);
        $("detailText").textContent = r.output || "暂无输出";
        $("detail").showModal();
      }));
      body.append(tr);
    });
    return;
  }
  if (!state.schedules.length) return $("list").append(el("p", "暂无计划，点击“新建计划”开始。", "empty"));
  const body = table(["任务", "客机 / 操作", "计划", "下次执行", "状态", "操作"]);
  state.schedules.forEach(s => {
    const tr = el("tr"), info = el("div");
    info.append(el("strong", guestName(s.kind, s.vmid)), el("small", labels[s.action]));
    cell(tr, s.name); cell(tr, info); cell(tr, scheduleText(s)); cell(tr, s.next_run);
    cell(tr, badge(s.enabled ? "启用" : "停用", s.enabled ? "on" : ""));
    const actions = el("div", null, "actions");
    actions.append(button("编辑", () => openEditor(s)),
      button(s.enabled ? "停用" : "启用", () => operate(s, "toggle")),
      button("执行", () => operate(s, "run")),
      button("删除", () => operate(s, "delete"), "mini danger"));
    cell(tr, actions); body.append(tr);
  });
}
function modeFields() {
  const mode = $("mode").value;
  $("weekdays").hidden = mode !== "weekly";
  $("dateField").hidden = mode !== "once";
  $("date").required = mode === "once";
}
function openEditor(s = null) {
  if (!state || !state.guests.some(g => !g.template)) return toast("当前节点没有可选客机");
  editing = s ? s.id : null;
  $("editorTitle").textContent = s ? "编辑计划" : "新建计划";
  $("name").value = s ? s.name : "";
  $("guest").replaceChildren();
  state.guests.filter(g => !g.template).forEach(g => {
    const opt = el("option", guestName(g.kind, g.vmid));
    opt.value = g.kind + ":" + g.vmid;
    $("guest").append(opt);
  });
  if (s) $("guest").value = s.kind + ":" + s.vmid;
  $("action").value = s ? s.action : "start";
  $("mode").value = s ? s.mode : "daily";
  $("at").value = s ? s.at : "23:00";
  $("date").value = s && s.date ? s.date : state.time.slice(0, 10);
  $("isEnabled").checked = s ? s.enabled : true;
  document.querySelectorAll(".day input").forEach((input, i) => input.checked = !!s && s.days.includes(i));
  $("editError").textContent = "";
  modeFields();
  $("editor").showModal();
}
weekdays.forEach((day, i) => {
  const label = el("label", null, "day"), input = el("input");
  input.type = "checkbox"; input.value = i;
  label.append(input, document.createTextNode(day));
  document.querySelector(".days").append(label);
});
$("loginForm").addEventListener("submit", async e => {
  e.preventDefault();
  try {
    await api("/api/login", {password: $("password").value});
    $("password").value = ""; $("loginError").textContent = "";
    await refresh();
  } catch (err) { $("loginError").textContent = err.message; }
});
$("logout").addEventListener("click", async () => {
  try { await api("/api/logout", {}); showLogin(); }
  catch (e) { toast(e.message); }
});
document.querySelectorAll(".nav").forEach(b => b.addEventListener("click", () => {
  page = b.dataset.page; render();
}));
$("refresh").addEventListener("click", () => refresh());
$("create").addEventListener("click", () => page === "workflows" ? openWorkflow() : openEditor());
$("mode").addEventListener("change", modeFields);
["close", "cancel"].forEach(id => $(id).addEventListener("click", () => $("editor").close()));
$("detailClose").addEventListener("click", () => $("detail").close());
$("editForm").addEventListener("submit", async e => {
  e.preventDefault();
  const [kind, id] = $("guest").value.split(":");
  const data = {name: $("name").value, kind, vmid: Number(id), action: $("action").value,
    mode: $("mode").value, at: $("at").value, date: $("date").value,
    days: [...document.querySelectorAll(".day input:checked")].map(x => Number(x.value)),
    enabled: $("isEnabled").checked};
  try {
    await api(editing ? "/api/schedules/" + editing + "/edit" : "/api/schedules", data);
    $("editor").close(); toast("计划已保存"); await refresh(true);
  } catch (err) { $("editError").textContent = err.message; }
});
initWorkflowUI();
refresh(true);
setInterval(() => { if (state && !document.hidden) refresh(true); }, 15000);
