const wfTypes = {
  vm_start: "启动虚拟机", vm_shutdown: "正常关闭虚拟机", vm_reboot: "重启虚拟机",
  host_script: "宿主机执行脚本", guest_script: "虚拟机执行脚本",
  host_shutdown: "关闭宿主机", host_reboot: "重启宿主机"
};
let wfEditing = null;

function wfModeFields() {
  const mode = $("wfMode").value;
  $("wfTimeField").hidden = mode === "boot";
  $("wfTime").required = mode !== "boot";
  $("wfDaysField").hidden = mode !== "weekly";
  $("wfDateField").hidden = mode !== "once";
  $("wfDate").required = mode === "once";
}

function wfStep(data = {type: "vm_start"}) {
  const row = el("section", null, "wf-step");
  const head = el("div", null, "panel-head");
  const select = el("select");
  Object.entries(wfTypes).forEach(([value, title]) => {
    const opt = el("option", title); opt.value = value; select.append(opt);
  });
  select.value = data.type;
  const actions = el("div", null, "actions");
  actions.append(button("↑", () => {
    if (row.previousElementSibling) row.parentNode.insertBefore(row, row.previousElementSibling);
  }), button("↓", () => {
    if (row.nextElementSibling) row.parentNode.insertBefore(row.nextElementSibling, row);
  }), button("移除", () => row.remove(), "mini danger"));
  head.append(select, actions);
  const fields = el("div", null, "wf-fields");
  const script = el("textarea");
  script.rows = 6; script.placeholder = "输入脚本内容"; script.value = data.script || "";
  const scriptLabel = el("label", "脚本内容"); scriptLabel.append(script);
  const timeout = el("input"); timeout.type = "number"; timeout.min = "10"; timeout.max = "3600";
  timeout.value = data.timeout || 300;
  const timeoutLabel = el("label", "超时秒数"); timeoutLabel.append(timeout);
  const shell = el("select");
  [["sh", "Linux /bin/sh"], ["powershell", "Windows PowerShell"]].forEach(([value, title]) => {
    const opt = el("option", title); opt.value = value; shell.append(opt);
  });
  shell.value = data.shell || "sh";
  const shellLabel = el("label", "虚拟机脚本语言"); shellLabel.append(shell);
  fields.append(shellLabel, scriptLabel, timeoutLabel);
  const update = () => {
    const type = select.value;
    const isScript = type === "host_script" || type === "guest_script";
    fields.hidden = !isScript;
    shellLabel.hidden = type !== "guest_script";
    script.required = isScript;
    timeout.required = isScript;
    if (!isScript) { script.required = false; timeout.required = false; }
  };
  select.addEventListener("change", update);
  row.append(head, fields);
  row.readStep = () => {
    const result = {type: select.value};
    if (["host_script", "guest_script"].includes(result.type)) {
      result.script = script.value; result.timeout = Number(timeout.value);
      if (result.type === "guest_script") result.shell = shell.value;
    }
    return result;
  };
  update();
  return row;
}

function openWorkflow(item = null) {
  const vms = state.guests.filter(g => g.kind === "qemu" && !g.template);
  if (!vms.length) return toast("当前节点没有可选虚拟机");
  wfEditing = item ? item.id : null;
  $("workflowTitle").textContent = item ? "编辑协同任务" : "新建协同任务";
  $("wfName").value = item ? item.name : "";
  $("wfGuest").replaceChildren();
  vms.forEach(g => {
    const opt = el("option", g.vmid + " · " + g.name); opt.value = g.vmid; $("wfGuest").append(opt);
  });
  if (item) $("wfGuest").value = item.vmid;
  $("wfMode").value = item ? item.mode : "daily";
  $("wfTime").value = item && item.at ? item.at : "23:00";
  $("wfDate").value = item && item.date ? item.date : state.time.slice(0, 10);
  $("wfEnabled").checked = item ? item.enabled : true;
  $("wfDays").querySelectorAll("input").forEach((input, i) => input.checked = !!item && item.days.includes(i));
  $("wfSteps").replaceChildren(...(item ? item.steps : [{type: "vm_start"}]).map(wfStep));
  $("wfPreset").value = "";
  $("wfError").textContent = "";
  wfModeFields();
  $("workflowEditor").showModal();
}

function renderWorkflows() {
  const items = state.workflows || [];
  const runs = state.workflow_runs || [];
  $("node").textContent = state.node;
  $("total").textContent = items.length;
  $("enabled").textContent = items.filter(w => w.enabled).length;
  $("recent").textContent = runs.length ? (labels[runs[0].status] || runs[0].status) : "—";
  $("clock").textContent = "节点时间：" + state.time;
  $("title").textContent = "协同任务";
  $("subtitle").textContent = "编排宿主机与指定虚拟机的操作和脚本。";
  $("panelTitle").textContent = "协同计划";
  $("create").hidden = false;
  document.querySelectorAll(".nav").forEach(b => b.classList.toggle("active", b.dataset.page === page));
  $("list").replaceChildren();
  async function operateWf(w, op) {
    if ((op === "run" || op === "delete") && !confirm((op === "run" ? "立即执行" : "删除") + "协同任务“" + w.name + "”？")) return;
    try {
      await api("/api/workflows/" + w.id + "/" + op, {});
      toast(op === "run" ? "已加入执行队列" : "任务已更新");
      await refresh(true);
    } catch (e) { toast(e.message); }
  }
  if (!items.length) $("list").append(el("p", "暂无协同任务，点击新建计划开始。", "empty"));
  else {
    const body = table(["任务", "虚拟机", "触发", "步骤", "状态", "操作"]);
    items.forEach(w => {
      const tr = el("tr");
      cell(tr, w.name); cell(tr, guestName("qemu", w.vmid));
      cell(tr, w.mode === "boot" ? "宿主机启动后" : scheduleText(w));
      cell(tr, w.steps.map(s => wfTypes[s.type]).join(" → "));
      cell(tr, badge(w.enabled ? "启用" : "停用", w.enabled ? "on" : ""));
      const actions = el("div", null, "actions");
      actions.append(button("编辑", () => openWorkflow(w)), button(w.enabled ? "停用" : "启用", () => operateWf(w, "toggle")),
        button("执行", () => operateWf(w, "run")), button("删除", () => operateWf(w, "delete"), "mini danger"));
      cell(tr, actions); body.append(tr);
    });
  }
  $("list").append(el("h3", "协同执行记录"));
  if (!runs.length) return $("list").append(el("p", "暂无执行记录", "empty"));
  const body = table(["任务", "虚拟机", "时间", "状态", "详情"]);
  runs.forEach(r => {
    const tr = el("tr");
    cell(tr, r.name); cell(tr, r.vmid); cell(tr, r.created);
    cell(tr, badge(labels[r.status] || (r.status === "submitted" ? "电源操作已提交" : r.status), r.status));
    cell(tr, button("查看", () => {
      $("detailMeta").textContent = r.name;
      $("detailText").textContent = r.output || "暂无输出";
      $("detail").showModal();
    }));
    body.append(tr);
  });
}

function initWorkflowUI() {
  weekdays.forEach((day, i) => {
    const label = el("label", null, "day"), input = el("input");
    input.type = "checkbox"; input.value = i;
    label.append(input, document.createTextNode(day)); $("wfDays").append(label);
  });
  $("wfMode").addEventListener("change", wfModeFields);
  $("wfAdd").addEventListener("click", () => {
    if ($("wfSteps").children.length >= 12) return toast("最多 12 个步骤");
    $("wfSteps").append(wfStep());
  });
  $("wfPreset").addEventListener("change", () => {
    const preset = $("wfPreset").value;
    const plans = {shutdown: ["vm_shutdown", "host_shutdown"], reboot: ["vm_shutdown", "host_reboot"], boot: ["vm_start"], custom: ["host_script", "guest_script"]};
    if (!plans[preset]) return;
    $("wfSteps").replaceChildren(...plans[preset].map(type => wfStep({type})));
    if (preset === "boot") { $("wfMode").value = "boot"; wfModeFields(); }
  });
  ["workflowClose", "wfCancel"].forEach(id => $(id).addEventListener("click", () => $("workflowEditor").close()));
  $("workflowForm").addEventListener("submit", async e => {
    e.preventDefault();
    const steps = [...$("wfSteps").children].map(row => row.readStep());
    if (steps.some(s => s.type === "host_shutdown" || s.type === "host_reboot") &&
        !confirm("此计划会关闭或重启宿主机，并影响其他客机。确定保存？")) return;
    const data = {name: $("wfName").value, vmid: Number($("wfGuest").value), mode: $("wfMode").value,
      at: $("wfTime").value, date: $("wfDate").value, enabled: $("wfEnabled").checked, steps,
      days: [...$("wfDays").querySelectorAll("input:checked")].map(x => Number(x.value))};
    try {
      await api(wfEditing ? "/api/workflows/" + wfEditing + "/edit" : "/api/workflows", data);
      $("workflowEditor").close(); toast("协同任务已保存"); await refresh(true);
    } catch (err) { $("wfError").textContent = err.message; }
  });
}
