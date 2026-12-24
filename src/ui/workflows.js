const stepNames = {vm_start: "启动客机", vm_shutdown: "正常关闭客机", vm_reboot: "重启客机",
  host_script: "宿主机执行脚本", guest_script: "客机执行脚本",
  host_shutdown: "关闭宿主机", host_reboot: "重启宿主机"};
let editingPlan = null, editingScript = null, lastTarget = "qemu";

function option(value, title) {
  const n = el("option", title); n.value = value; return n;
}
function field(title, control) {
  const label = el("label", title); label.append(control); return label;
}
function planTargetFields() {
  const target = $("planTarget").value;
  $("planGuestField").hidden = target === "host";
  $("planGuest").required = target !== "host";
  $("planGuest").replaceChildren();
  state.guests.filter(g => g.kind === target && !g.template).forEach(g =>
    $("planGuest").append(option(g.vmid, g.vmid + " · " + g.name)));
}
function planModeFields() {
  const mode = $("planMode").value;
  $("planTimeField").hidden = mode === "boot"; $("planTime").required = mode !== "boot";
  $("planDaysField").hidden = mode !== "weekly";
  $("planDateField").hidden = mode !== "once"; $("planDate").required = mode === "once";
}
function addPlanStep(data = {}) {
  if ($("steps").children.length >= 12) return toast("最多 12 个步骤");
  const target = $("planTarget").value, row = el("section", null, "wf-step");
  const head = el("div", null, "panel-head"), type = el("select");
  Object.entries(stepNames).forEach(([key, title]) => {
    if (target !== "host" || !["vm_start", "vm_shutdown", "vm_reboot", "guest_script"].includes(key))
      type.append(option(key, title));
  });
  type.value = data.type || (target === "host" ? "host_script" : "vm_start");
  const actions = el("div", null, "actions");
  actions.append(button("↑", () => {
    if (row.previousElementSibling) row.parentNode.insertBefore(row, row.previousElementSibling);
  }), button("↓", () => {
    if (row.nextElementSibling) row.parentNode.insertBefore(row.nextElementSibling, row);
  }), button("移除", () => row.remove(), "mini danger"));
  head.append(type, actions);
  const fields = el("div", null, "wf-fields"), source = el("select"), shell = el("select");
  shell.append(option("sh", "Linux /bin/sh"), option("powershell", "Windows PowerShell"));
  const body = el("textarea"); body.rows = 6; body.spellcheck = false; body.value = data.script || "";
  const timeout = el("input"); timeout.type = "number"; timeout.min = "10"; timeout.max = "3600";
  timeout.value = data.timeout || 300;
  const shellField = field("脚本语言", shell), bodyField = field("直接编写脚本", body);
  const sourceField = field("脚本来源", source);
  fields.append(sourceField, shellField, bodyField, field("超时秒数", timeout));
  function updateSource() {
    const inline = source.value === "";
    const guestWindows = type.value === "guest_script" && target === "qemu";
    shellField.hidden = !inline || !guestWindows;
    bodyField.hidden = !inline;
    body.required = inline && !fields.hidden;
    body.disabled = !inline || fields.hidden;
    shell.value = guestWindows ? (data.shell || "sh") : "sh";
  }
  function updateType(initial = false) {
    const script = ["host_script", "guest_script"].includes(type.value);
    fields.hidden = !script; timeout.required = script; timeout.disabled = !script;
    const expected = type.value === "host_script" ? "host" : target;
    source.replaceChildren(option("", "直接编写"));
    if (script) state.scripts.filter(s => s.target === expected).forEach(s =>
      source.append(option(s.id, s.name)));
    if (initial && data.script_id != null) source.value = String(data.script_id);
    updateSource();
  }
  type.addEventListener("change", () => updateType());
  source.addEventListener("change", updateSource);
  row.append(head, fields);
  row.readStep = () => {
    const s = {type: type.value};
    if (["host_script", "guest_script"].includes(type.value)) {
      s.timeout = Number(timeout.value);
      if (source.value) s.script_id = Number(source.value);
      else {
        s.script = body.value;
        if (type.value === "guest_script") s.shell = target === "qemu" ? shell.value : "sh";
      }
    }
    return s;
  };
  updateType(true); $("steps").append(row);
}
function openPlan(p = null) {
  editingPlan = p ? p.id : null;
  $("planTitle").textContent = p ? "编辑计划" : "新建计划";
  $("planName").value = p ? p.name : "";
  $("planTarget").value = p ? p.target : "qemu"; lastTarget = $("planTarget").value;
  planTargetFields();
  if (p && p.target !== "host") $("planGuest").value = String(p.vmid);
  $("planMode").value = p ? p.mode : "daily";
  $("planTime").value = p && p.at ? p.at : "23:00";
  $("planDate").value = p && p.date ? p.date : state.time.slice(0, 10);
  $("planEnabled").checked = p ? p.enabled : true;
  $("planDays").querySelectorAll("input").forEach((n, i) => n.checked = !!p && p.days.includes(i));
  $("steps").replaceChildren();
  (p ? p.steps : [{type: lastTarget === "host" ? "host_script" : "vm_start"}]).forEach(addPlanStep);
  $("planError").textContent = ""; planModeFields(); $("planEditor").showModal();
}
async function planAction(p, op) {
  if ((op === "run" || op === "delete" || (op === "toggle" && !p.enabled)) &&
      !confirm((op === "run" ? "立即执行" : op === "delete" ? "删除" : "启用") + "计划“" + p.name + "”？")) return;
  try {
    await api("/api/workflows/" + p.id + "/" + op, {});
    toast(op === "run" ? "已加入执行队列" : "计划已更新"); await refresh();
  } catch (e) { toast(e.message); }
}
function stepText(s) {
  const script = s.script_id && state.scripts.find(x => x.id === s.script_id);
  return stepNames[s.type] + (script ? "（" + script.name + "）" : "");
}
function renderPlans() {
  if (!state.workflows.length) return $("list").append(el("p", "暂无计划，点击新建计划。", "empty"));
  const body = table(["计划", "执行对象", "触发", "步骤", "下次执行", "状态", "操作"]);
  state.workflows.forEach(p => {
    const tr = el("tr"); cell(tr, p.name); cell(tr, targetName(p.target, p.vmid));
    cell(tr, scheduleText(p)); cell(tr, p.steps.map(stepText).join(" → ")); cell(tr, p.next_run);
    cell(tr, p.enabled ? "启用" : "停用");
    const actions = el("div", null, "actions");
    actions.append(button("编辑", () => openPlan(p)), button(p.enabled ? "停用" : "启用", () => planAction(p, "toggle")),
      button("执行", () => planAction(p, "run")), button("删除", () => planAction(p, "delete"), "mini danger"));
    cell(tr, actions); body.append(tr);
  });
}
function scriptLanguageFields() {
  const qemu = $("scriptTarget").value === "qemu";
  $("scriptShell").querySelector('option[value="powershell"]').disabled = !qemu;
  if (!qemu) $("scriptShell").value = "sh";
}
function openScript(s = null) {
  editingScript = s ? s.id : null;
  $("scriptTitle").textContent = s ? "编辑脚本" : "新建脚本";
  $("scriptName").value = s ? s.name : "";
  $("scriptTarget").value = s ? s.target : "host";
  $("scriptShell").value = s ? s.shell : "sh";
  $("scriptTarget").disabled = $("scriptShell").disabled = !!s;
  $("scriptBody").value = s ? s.body : "";
  $("scriptError").textContent = ""; scriptLanguageFields(); $("scriptEditor").showModal();
}
function renderScripts() {
  if (!state.scripts.length) return $("list").append(el("p", "暂无脚本，点击新建脚本。", "empty"));
  const body = table(["脚本", "执行对象", "语言", "更新时间", "操作"]);
  state.scripts.forEach(s => {
    const tr = el("tr"); cell(tr, s.name); cell(tr, targets[s.target]);
    cell(tr, s.shell === "sh" ? "/bin/sh" : "PowerShell"); cell(tr, s.updated);
    const actions = el("div", null, "actions");
    actions.append(button("编辑", () => openScript(s)), button("删除", async () => {
      if (!confirm("删除脚本“" + s.name + "”？")) return;
      try { await api("/api/scripts/" + s.id + "/delete", {}); toast("脚本已删除"); await refresh(); }
      catch (e) { toast(e.message); }
    }, "mini danger"));
    cell(tr, actions); body.append(tr);
  });
}
function renderHistory() {
  if (!state.workflow_runs.length) return $("list").append(el("p", "暂无执行记录。", "empty"));
  const body = table(["计划", "执行对象", "时间", "状态", "详情"]);
  state.workflow_runs.forEach(r => {
    const tr = el("tr"); cell(tr, r.name); cell(tr, targetName(r.target, r.vmid));
    cell(tr, r.created); cell(tr, statuses[r.status] || r.status);
    cell(tr, button("查看", () => {
      $("detailMeta").textContent = r.name + " · " + (statuses[r.status] || r.status);
      $("detailText").textContent = r.output || "暂无输出"; $("detail").showModal();
    })); body.append(tr);
  });
}
function initEditors() {
  daysOfWeek.forEach((day, i) => {
    const label = el("label", null, "day"), input = el("input"); input.type = "checkbox"; input.value = i;
    label.append(input, document.createTextNode(day)); $("planDays").append(label);
  });
  $("planTarget").addEventListener("change", () => {
    const target = $("planTarget").value;
    if ($("steps").children.length && !confirm("切换执行对象会清空步骤，继续？")) {
      $("planTarget").value = lastTarget; return;
    }
    lastTarget = target; planTargetFields(); $("steps").replaceChildren(); addPlanStep();
  });
  $("planMode").addEventListener("change", planModeFields);
  $("addStep").addEventListener("click", () => addPlanStep());
  ["planClose", "planCancel"].forEach(id => $(id).addEventListener("click", () => $("planEditor").close()));
  ["scriptClose", "scriptCancel"].forEach(id => $(id).addEventListener("click", () => $("scriptEditor").close()));
  $("scriptTarget").addEventListener("change", scriptLanguageFields);
  $("planForm").addEventListener("submit", async e => {
    e.preventDefault();
    const steps = [...$("steps").children].map(row => row.readStep());
    if (!steps.length) { $("planError").textContent = "请添加步骤"; return; }
    if (steps.some(s => ["host_shutdown", "host_reboot"].includes(s.type)) &&
        !confirm("此计划会关闭或重启宿主机，影响其他客机。确定保存？")) return;
    const data = {name: $("planName").value, target: $("planTarget").value, vmid: Number($("planGuest").value),
      mode: $("planMode").value, at: $("planTime").value, date: $("planDate").value,
      days: [...$("planDays").querySelectorAll("input:checked")].map(n => Number(n.value)),
      enabled: $("planEnabled").checked, steps};
    try {
      await api(editingPlan ? "/api/workflows/" + editingPlan + "/edit" : "/api/workflows", data);
      $("planEditor").close(); toast("计划已保存"); await refresh();
    } catch (err) { $("planError").textContent = err.message; }
  });
  $("scriptForm").addEventListener("submit", async e => {
    e.preventDefault();
    const data = {name: $("scriptName").value, target: $("scriptTarget").value,
      shell: $("scriptShell").value, body: $("scriptBody").value};
    try {
      await api(editingScript ? "/api/scripts/" + editingScript + "/edit" : "/api/scripts", data);
      $("scriptEditor").close(); toast("脚本已保存"); await refresh();
    } catch (err) { $("scriptError").textContent = err.message; }
  });
}
