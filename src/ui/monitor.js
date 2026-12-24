"use strict";

const monitorView = (() => {
  const $m = id => document.getElementById(id);
  const valid = Number.isFinite;
  const dash = "—";
  const digits = new Intl.NumberFormat("zh-CN", {maximumFractionDigits: 1});
  const clock = new Intl.DateTimeFormat("zh-CN", {hour: "2-digit", minute: "2-digit", second: "2-digit"});
  const dateTime = new Intl.DateTimeFormat("zh-CN", {month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"});
  const ns = "http://www.w3.org/2000/svg";
  const ui = {active: false, automatic: true, session: 0, tab: "overview", range: 120, nic: "",
    host: null, guests: null, storage: null, tasks: null, network: null,
    busy: {}, errors: {}, due: {}};

  function node(tag, content, className) {
    const element = document.createElement(tag);
    if (content !== null && content !== undefined) element.textContent = String(content);
    if (className) element.className = className;
    return element;
  }
  function text(id, value) { $m(id).textContent = value; }
  function svg(tag, attrs = {}, content) {
    const element = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
    if (content !== undefined) element.textContent = content;
    return element;
  }
  function amount(value, perSecond = false) {
    if (!valid(value) || value < 0) return dash;
    const units = perSecond ? ["B/s", "KB/s", "MB/s", "GB/s", "TB/s"] : ["B", "KB", "MB", "GB", "TB", "PB"];
    const order = value > 0 ? Math.min(units.length - 1, Math.max(0, Math.floor(Math.log10(value) / 3))) : 0;
    return digits.format(value / (1000 ** order)) + " " + units[order];
  }
  function pct(value) { return valid(value) ? `${digits.format(value)}%` : dash; }
  function ratio(used, total) { return valid(used) && valid(total) && total > 0 ? 100 * used / total : null; }
  function pair(a, b, rate = false) { return `${amount(a, rate)} / ${amount(b, rate)}`; }
  function temp(value) { return valid(value) ? `${digits.format(value)} °C` : dash; }
  function duration(seconds) {
    if (!valid(seconds) || seconds < 0) return dash;
    const d = Math.floor(seconds / 86400), h = Math.floor(seconds / 3600) % 24, m = Math.floor(seconds / 60) % 60;
    if (seconds < 60) return `${Math.floor(seconds)} 秒`;
    return (d ? `${d} 天 ` : "") + (h ? `${h} 小时 ` : "") + `${m} 分`;
  }
  function mark(id, value) { $m(id).style.width = valid(value) ? `${Math.max(0, Math.min(100, value))}%` : "0%"; }
  function pill(label, kind = "neutral") {
    const element = node("span", null, `pill pill-${kind}`);
    element.append(node("i"), node("span", label));
    return element;
  }
  function emptyRow(message, cols) {
    const row = node("tr"), cell = node("td", message, "guest-empty");
    cell.colSpan = cols; row.append(cell); return row;
  }
  function loading(data, key) {
    return data?.sampled_at ? `最近更新 ${clock.format(data.sampled_at)}` :
      ui.errors[key] || data?.fresh === false ? "暂时无法读取" : "正在读取…";
  }
  function taskStatus(task) {
    if (!task.endtime && (!task.status || task.status.toLowerCase() === "running")) return ["进行中", "neutral"];
    return task.status === "OK" ? ["成功", "good"] : [task.status || "未知", "warn"];
  }
  function taskName(kind) {
    return ({qmstart: "启动虚拟机", qmstop: "停止虚拟机", qmshutdown: "关闭虚拟机",
      qmreboot: "重启虚拟机", qmcreate: "创建虚拟机", qmdestroy: "删除虚拟机",
      vzstart: "启动容器", vzstop: "停止容器", vzshutdown: "关闭容器", vzreboot: "重启容器",
      vzdump: "备份", qmrestore: "恢复虚拟机", vzrestore: "恢复容器",
      aptupdate: "更新软件包", migrate: "迁移", download: "下载"})[kind] || kind || "任务";
  }
  function compactMessage(target, message) { target.replaceChildren(node("p", message, "compact-empty")); }
  function metricLine(title, value) {
    const row = node("div"); row.append(node("span", title), node("strong", value)); return row;
  }

  function renderHeader() {
    const host = ui.host?.host;
    const status = ui.errors.host ? "连接异常" : host && ui.host.fresh ? "已连接" : host ? "数据已过期" : "取样中";
    const p = $m("monStatus");
    p.className = `pill pill-${status === "已连接" ? "good" : host || ui.errors.host ? "warn" : "neutral"}`;
    p.lastElementChild.textContent = status;
    text("monNode", host?.node || "Proxmox VE");
    text("monModel", host?.cpu?.model || (host ? "Proxmox VE 宿主机" : "正在读取宿主机信息…"));
    text("monAddress", host?.address && host.address !== "0.0.0.0" ? host.address : location.hostname || dash);
    text("monUptime", duration(host?.uptime));
    text("monTemp", temp(host?.temperature?.c));
    text("monUpdated", host ? `最近采样 ${clock.format(host.time)}，每 ${ui.host.interval} 秒采样一次；曲线存于服务内存` : "");
    const notices = [];
    if (ui.errors.host || (host && !ui.host.fresh)) notices.push("宿主机采样未更新。");
    const relevant = ui.tab === "overview" ? ["guests", "storage", "tasks"] :
      ({guests: ["guests"], storage: ["storage"], network: ["network"], tasks: ["tasks"]})[ui.tab] || [];
    const labels = {guests: "客机", storage: "PVE 存储", tasks: "PVE 任务", network: "网络接口"};
    for (const key of relevant) if (ui.errors[key] || (ui[key] && !ui[key].fresh)) notices.push(`${labels[key]}数据暂不可用，可能显示上次结果。`);
    const notice = $m("monNotice"); notice.textContent = notices.join(" "); notice.hidden = !notices.length;
  }

  function renderOverview() {
    const h = ui.host?.host, mem = h?.memory, disk = h?.disk;
    const cpuPct = h?.cpu?.percent, memPct = ratio(mem?.used, mem?.total), diskPct = ratio(disk?.used, disk?.total);
    text("ovCpu", pct(cpuPct)); text("ovCpuMeta", h?.cpu?.threads ? `${h.cpu.threads} 逻辑核心` : "等待采样"); mark("ovCpuBar", cpuPct);
    text("ovMem", pct(memPct)); text("ovMemMeta", mem ? pair(mem.used, mem.total) : "等待采样"); mark("ovMemBar", memPct);
    text("ovDisk", pct(diskPct)); text("ovDiskMeta", disk ? pair(disk.used, disk.total) : "等待采样"); mark("ovDiskBar", diskPct);
    text("ovLoad", h?.load?.map(n => n.toFixed(2)).join(" / ") || dash);
    const disks = h?.disks || [];
    const sum = key => disks.length && disks.every(d => valid(d[key])) ? disks.reduce((total, d) => total + d[key], 0) : null;
    text("ovDiskIO", pair(sum("read_bps"), sum("write_bps"), true));
    const items = ui.guests?.guests || [], sampled = Boolean(ui.guests?.sampled_at);
    const running = items.filter(g => g.status === "running");
    text("ovGuests", sampled ? `${running.length} / ${items.length}` : dash);
    text("ovGuestMeta", sampled ? `${items.filter(g => g.kind === "qemu").length} 台虚拟机 · ${items.filter(g => g.kind === "lxc").length} 个容器` : loading(ui.guests, "guests"));
    text("ovGuestSummary", sampled ? `${running.length} 台运行中，共 ${items.length} 台` : loading(ui.guests, "guests"));
    const guestList = $m("ovGuestList");
    if (sampled && items.length) {
      const selected = [...items].sort((a, b) => Number(b.status === "running") - Number(a.status === "running") || a.id - b.id).slice(0, 5);
      guestList.replaceChildren(...selected.map(g => {
        const row = node("div", null, "compact-row"), info = node("div");
        info.append(node("strong", g.name), node("small", `${g.kind === "qemu" ? "VM" : "CT"} ${g.id}`));
        row.append(info, pill(g.status === "running" ? "运行中" : g.status === "stopped" ? "已停止" : g.status, g.status === "running" ? "good" : "neutral"));
        return row;
      }));
    } else compactMessage(guestList, sampled ? "本节点没有虚拟机或容器。" : loading(ui.guests, "guests"));
    const tasks = ui.tasks?.tasks || [], taskList = $m("ovTaskList");
    if (ui.tasks?.sampled_at && tasks.length) {
      taskList.replaceChildren(...tasks.slice(0, 5).map(t => {
        const row = node("div", null, "compact-row"), info = node("div"), [label, kind] = taskStatus(t);
        info.append(node("strong", taskName(t.type)), node("small", `${t.id || "节点"} · ${t.starttime ? dateTime.format(t.starttime * 1000) : dash}`));
        row.append(info, pill(label.length > 14 ? "非成功" : label, kind)); return row;
      }));
    } else compactMessage(taskList, ui.tasks?.sampled_at ? "暂无 PVE 任务记录。" : loading(ui.tasks, "tasks"));
    renderAttention(h, memPct, diskPct);
  }

  function renderAttention(host, memPct, diskPct) {
    const alerts = [];
    if ((ui.host && !ui.host.fresh) || ui.errors.host) alerts.push("宿主机采样未更新");
    if (valid(host?.cpu?.percent) && host.cpu.percent >= 90) alerts.push(`CPU 使用率较高：${pct(host.cpu.percent)}`);
    if (valid(host?.cpu?.iowait) && host.cpu.iowait >= 20) alerts.push(`I/O 等待较高：${pct(host.cpu.iowait)}`);
    if (valid(memPct) && memPct >= 90) alerts.push(`内存使用率较高：${pct(memPct)}`);
    if (valid(diskPct) && diskPct >= 90) alerts.push(`系统盘空间不足：${pct(diskPct)}`);
    if (valid(host?.temperature?.c) && host.temperature.c >= 80) alerts.push(`CPU 温度较高：${temp(host.temperature.c)}`);
    if (ui.storage?.fresh) {
      const inactive = (ui.storage.storage || []).filter(s => s.enabled === true && s.active === false).length;
      const full = (ui.storage.storage || []).filter(s => s.active && ratio(s.used, s.total) >= 90).length;
      if (inactive) alerts.push(`${inactive} 个 PVE 存储未激活`);
      if (full) alerts.push(`${full} 个 PVE 存储使用率达到 90%`);
    }
    if (ui.tasks?.fresh) {
      const failures = (ui.tasks.tasks || []).filter(t => t.endtime && t.status && t.status !== "OK").length;
      if (failures) alerts.push(`最近 PVE 任务中有 ${failures} 条非成功状态`);
    }
    if (!host) alerts.push("等待宿主机数据");
    if (!alerts.length) alerts.push("当前采样未发现明显异常");
    const list = $m("ovAttention");
    list.replaceChildren(...alerts.map(message => {
      const item = node("li", null, alerts.length === 1 && message === "当前采样未发现明显异常" ? "attention-good" : "attention-warn");
      item.append(node("i"), node("span", message)); return item;
    }));
    list.append(node("li", "提示依据当前采样，不代替硬件健康检查。", "attention-help"));
  }

  function renderHost() {
    const h = ui.host?.host, cpu = h?.cpu, mem = h?.memory;
    text("hostCpu", pct(cpu?.percent));
    text("hostCpuThreads", cpu?.threads ? `${cpu.threads} 逻辑核心` : dash);
    text("hostCpuModel", cpu?.model || dash);
    $m("hostCpuDetails").replaceChildren(
      metricLine("用户态", pct(cpu?.user)), metricLine("系统态", pct(cpu?.system)),
      metricLine("I/O 等待", pct(cpu?.iowait)), metricLine("虚拟化调度等待", pct(cpu?.steal)),
      metricLine("平均负载 1 / 5 / 15 分钟", h?.load?.map(n => n.toFixed(2)).join(" / ") || dash));
    const cores = cpu?.cores || [];
    $m("hostCores").replaceChildren(...(cores.length ? cores.map(core => {
      const item = node("div", null, "core-item"), label = node("div"), bar = node("div", null, "mini-meter");
      label.append(node("span", core.name.replace("cpu", "核心 ")), node("strong", pct(core.percent)));
      const fill = node("i"); fill.style.width = valid(core.percent) ? `${Math.max(0, Math.min(100, core.percent))}%` : "0%";
      bar.append(fill); item.append(label, bar); return item;
    }) : [node("p", "暂无核心采样", "metric-meta")]));
    text("hostMem", pct(ratio(mem?.used, mem?.total)));
    text("hostMemMeta", mem ? `${pair(mem.used, mem.total)} 已用 / 总量` : dash);
    $m("hostMemDetails").replaceChildren(
      metricLine("可用内存", amount(mem?.available)), metricLine("空闲内存", amount(mem?.free)),
      metricLine("文件缓存", amount(mem?.cached)), metricLine("缓冲区", amount(mem?.buffers)),
      metricLine("共享内存", amount(mem?.shared)),
      metricLine("交换区 已用 / 总量", mem?.swap ? pair(mem.swap.used, mem.swap.total) : dash));
    text("hostTemp", temp(h?.temperature?.c));
    const sensors = h?.temperature?.sensors || [];
    $m("hostSensors").replaceChildren(...(sensors.length ? sensors.map(s => {
      const li = node("li"); li.append(node("span", s.label.replace(/^Core /, "核心 ")), node("strong", temp(s.c))); return li;
    }) : [node("li", "未检测到 CPU 温度传感器")]));
    text("hostKernel", h?.kernel ? `内核版本：${h.kernel}` : "");
  }

  function renderGuests() {
    const data = ui.guests, all = data?.guests || [], sampled = Boolean(data?.sampled_at);
    const search = $m("monGuestSearch").value.trim().toLowerCase(), filter = $m("monGuestFilter").value;
    const items = all.filter(g => (!search || `${g.name} ${g.id}`.toLowerCase().includes(search)) &&
      (filter === "all" || g.status === filter || g.kind === filter));
    text("guestSummary", sampled ? `共 ${all.length} 台，${all.filter(g => g.status === "running").length} 台运行中 · ${loading(data, "guests")}` : loading(data, "guests"));
    const rows = items.map(g => {
      const tr = node("tr"), name = node("td"), status = node("td");
      name.append(node("strong", g.name), node("small", `${g.kind === "qemu" ? "VM" : "CT"} ${g.id}`));
      const label = ({running: "运行中", stopped: "已停止", paused: "已暂停"})[g.status] || g.status || "未知";
      status.append(pill(label, g.status === "running" ? "good" : "neutral"));
      const disk = valid(g.maxdisk) && g.maxdisk > 0 ?
        (g.kind === "lxc" && valid(g.disk) ? pair(g.disk, g.maxdisk) : amount(g.maxdisk)) : dash;
      tr.append(name, status, node("td", `${pct(g.cpu)} / ${valid(g.maxcpu) ? g.maxcpu : dash} 核`),
        node("td", pair(g.mem, g.maxmem)), node("td", disk),
        node("td", pair(g.disk_read_bps, g.disk_write_bps, true)),
        node("td", pair(g.net_rx_bps, g.net_tx_bps, true)), node("td", duration(g.uptime)));
      return tr;
    });
    $m("monGuestRows").replaceChildren(...(rows.length ? rows : [emptyRow(sampled ? "没有符合条件的客机。" : loading(data, "guests"), 8)]));
  }

  function renderStorage() {
    const data = ui.storage, items = data?.storage || [];
    text("storageTime", loading(data, "storage"));
    const rows = items.map(s => {
      const tr = node("tr"), name = node("td"), status = node("td");
      name.append(node("strong", s.name || dash), node("small", s.shared ? "共享存储" : "本地存储"));
      const label = s.enabled === false ? "已禁用" : s.active === true ? "可用" :
        s.active === false && s.enabled === true ? "未激活" : "未知";
      status.append(pill(label, label === "可用" ? "good" : label === "未激活" ? "warn" : "neutral"));
      const content = node("td"); content.append(node("strong", s.type || dash), node("small", s.content || dash));
      tr.append(name, status, content, node("td", pair(s.used, s.total)), node("td", amount(s.available)),
        node("td", pct(ratio(s.used, s.total)))); return tr;
    });
    $m("storageRows").replaceChildren(...(rows.length ? rows : [emptyRow(data?.sampled_at ? "本节点没有存储池。" : loading(data, "storage"), 6)]));
    const disks = ui.host?.host?.disks || [];
    const diskRows = disks.map(d => {
      const tr = node("tr"), name = node("td");
      name.append(node("strong", d.name), node("small", d.model || dash));
      tr.append(name, node("td", `${amount(d.size)} / ${d.rotational === "1" ? "机械" : d.rotational === "0" ? "固态" : dash}`),
        node("td", pair(d.read_bps, d.write_bps, true)),
        node("td", `${valid(d.read_iops) ? digits.format(d.read_iops) : dash} / ${valid(d.write_iops) ? digits.format(d.write_iops) : dash}`),
        node("td", pct(d.busy_percent)), node("td", pair(d.read_bytes, d.write_bytes)));
      return tr;
    });
    $m("diskRows").replaceChildren(...(diskRows.length ? diskRows : [emptyRow(ui.host?.host ? "未发现可读取计数的物理磁盘。" : "正在读取…", 6)]));
  }

  function interfaceOptions(host) {
    const select = $m("monInterface"), names = Object.keys(host?.interfaces || {}).sort();
    const defaultNic = host?.default_interface || "";
    const signature = JSON.stringify([defaultNic, names]);
    if (select.dataset.signature !== signature) {
      const option = (value, title) => { const o = node("option", title); o.value = value; return o; };
      select.replaceChildren(option("", defaultNic ? `自动 · ${defaultNic}` : "自动选择接口"), ...names.map(n => option(n, n)));
      if (ui.nic && !names.includes(ui.nic)) ui.nic = "";
      select.value = ui.nic; select.dataset.signature = signature;
    }
    select.disabled = !names.length;
    return ui.nic || defaultNic;
  }
  function renderNetwork() {
    const host = ui.host?.host, iface = interfaceOptions(host), current = host?.interfaces?.[iface];
    text("monRx", amount(current?.rx_bps, true)); text("monTx", amount(current?.tx_bps, true));
    text("monNetTotal", current ? `↓ ${amount(current.rx_bytes)}　↑ ${amount(current.tx_bytes)}` : dash);
    const data = ui.network, showAll = $m("showVirtualInterfaces").checked;
    const links = (data?.network || []).filter(n => showAll || !/^(tap|veth|fwbr|fwln|fwpr)/.test(n.name));
    const rows = links.map(n => {
      const tr = node("tr"), name = node("td"), state = node("td"), address = node("td");
      name.append(node("strong", n.name), node("small", n.kind || dash));
      const stateLabel = ({UP: "已连接", DOWN: "未连接", UNKNOWN: "未知", DORMANT: "等待"})[n.state] || n.state || "未知";
      state.append(pill(stateLabel, n.state === "UP" ? "good" : "neutral"));
      const speed = n.speed_mbps ? `${n.speed_mbps} Mbps${n.duplex === "full" ? " 全双工" : n.duplex === "half" ? " 半双工" : ""}` : "速率未知";
      state.append(node("small", speed));
      address.append(node("strong", n.addresses?.join(", ") || "无全局地址"), node("small", n.master ? `上级网桥：${n.master}` : ""));
      const counters = host?.interfaces?.[n.name];
      const errors = counters ? `${counters.rx_errors} / ${counters.tx_errors}；${counters.rx_drops} / ${counters.tx_drops}` : dash;
      const mtu = node("td"); mtu.append(node("strong", valid(n.mtu) ? `MTU ${n.mtu}` : dash), node("small", n.mac || dash));
      tr.append(name, state, address, node("td", counters ? pair(counters.rx_bps, counters.tx_bps, true) : dash),
        node("td", errors), mtu); return tr;
    });
    $m("networkRows").replaceChildren(...(rows.length ? rows : [emptyRow(data?.sampled_at ? "没有可显示的网络接口。" : loading(data, "network"), 6)]));
  }

  function renderTasks() {
    const data = ui.tasks, items = data?.tasks || [];
    text("taskTime", loading(data, "tasks"));
    const rows = items.map(t => {
      const tr = node("tr"), status = node("td"), [label, kind] = taskStatus(t);
      const statusPill = pill(label.length > 35 ? label.slice(0, 35) + "…" : label, kind); statusPill.title = label;
      status.append(statusPill);
      tr.append(node("td", t.starttime ? dateTime.format(t.starttime * 1000) : dash),
        node("td", taskName(t.type)), node("td", t.id || "节点"), node("td", t.user || dash),
        status, node("td", t.endtime && t.starttime ? duration(t.endtime - t.starttime) : dash));
      return tr;
    });
    $m("taskRows").replaceChildren(...(rows.length ? rows : [emptyRow(data?.sampled_at ? "暂无 PVE 任务记录。" : loading(data, "tasks"), 6)]));
  }

  function plot(id, series, mode) {
    const frame = $m(id), chart = svg("svg", {role: "img", "aria-label": frame.getAttribute("aria-label")});
    const width = Math.max(260, frame.clientWidth), height = mode === "temperature" ? 155 : 219;
    const left = mode === "bytes" ? 62 : 44, right = width - 10, top = 12, bottom = height - 26;
    chart.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const end = ui.host?.host?.time || Date.now(), start = end - ui.range * 1000;
    const visible = (ui.host?.history || []).filter(p => p.time >= start && p.time <= end);
    const values = visible.flatMap(p => series.map(s => s.value(p))).filter(valid);
    let min = 0, max = 100;
    if (mode === "temperature") {
      min = values.length ? Math.floor((Math.min(...values) - 2) / 5) * 5 : 30;
      max = values.length ? Math.max(min + 10, Math.ceil((Math.max(...values) + 2) / 5) * 5) : 60;
    } else if (mode === "bytes") {
      const biggest = Math.max(10, ...values), magnitude = 10 ** Math.floor(Math.log10(biggest));
      max = magnitude * ([1, 2, 2.5, 5, 10].find(f => f * magnitude >= biggest) || 10);
    }
    const sx = t => left + (t - start) * (right - left) / (end - start);
    const sy = v => top + (max - v) * (bottom - top) / (max - min);
    const format = v => mode === "bytes" ? amount(v, true) : mode === "temperature" ? `${digits.format(v)}°` : pct(v);
    for (const fraction of [0, .5, 1]) {
      const value = min + (max - min) * fraction, y = sy(value);
      chart.append(svg("line", {x1: left, y1: y, x2: right, y2: y, class: "chart-grid"}),
        svg("text", {x: left - 8, y: y + 4, "text-anchor": "end", class: "chart-label"}, format(value)));
    }
    chart.append(svg("text", {x: left, y: height - 5, class: "chart-label"}, `${ui.range / 60} 分钟前`),
      svg("text", {x: right, y: height - 5, "text-anchor": "end", class: "chart-label"}, "最新"));
    if (!values.length) {
      chart.append(svg("text", {x: (left + right) / 2, y: (top + bottom) / 2,
        "text-anchor": "middle", class: "chart-message"}, "暂无可用样本"));
    }
    for (const s of series) {
      let previous = null, latest = null, path = "";
      for (const row of visible) {
        const value = s.value(row);
        if (!valid(value)) { previous = null; continue; }
        const x = sx(row.time), y = sy(value), join = previous && row.time > previous.time && row.time - previous.time <= 12500;
        path += `${join ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)} `;
        previous = latest = {x, y, time: row.time, value};
      }
      if (path) chart.append(svg("path", {d: path, class: "chart-line " + s.color, "vector-effect": "non-scaling-stroke"}));
      if (latest) {
        const dot = svg("circle", {cx: latest.x, cy: latest.y, r: 3.7, class: "chart-dot " + s.color});
        dot.append(svg("title", {}, format(latest.value))); chart.append(dot);
      }
    }
    frame.replaceChildren(chart);
  }

  function drawPlots() {
    if (ui.tab === "overview") plot("monResourcePlot", [
      {color: "receive", value: p => p.cpu}, {color: "send", value: p => p.memory},
      {color: "thermal", value: p => p.iowait}], "percent");
    if (ui.tab === "host") plot("monTempPlot", [{color: "thermal", value: p => p.temperature}], "temperature");
    if (ui.tab === "network") {
      const iface = ui.nic || ui.host?.host?.default_interface;
      plot("monNetPlot", [{color: "receive", value: p => p.interfaces?.[iface]?.[0]},
        {color: "send", value: p => p.interfaces?.[iface]?.[1]}], "bytes");
    }
  }
  function render() {
    if (!ui.active) return;
    renderHeader();
    if (ui.tab === "overview") renderOverview();
    else if (ui.tab === "host") renderHost();
    else if (ui.tab === "guests") renderGuests();
    else if (ui.tab === "storage") renderStorage();
    else if (ui.tab === "network") renderNetwork();
    else if (ui.tab === "tasks") renderTasks();
    drawPlots();
  }
  function setTab(tab) {
    if (!document.querySelector(`[data-monitor-panel="${tab}"]`)) return;
    ui.tab = tab;
    document.querySelectorAll("[data-monitor-panel]").forEach(p => { p.hidden = p.dataset.monitorPanel !== tab; });
    document.querySelectorAll("[data-monitor-tab]").forEach(b => {
      if (b.dataset.monitorTab === tab) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });
    render(); refresh(true);
  }
  function refresh(force = false) {
    if (!ui.active || (document.hidden && !force)) return;
    const token = ui.session;
    const keys = ["host"];
    if (ui.tab === "overview") keys.push("guests", "storage", "tasks");
    else if (["guests", "storage", "tasks", "network"].includes(ui.tab)) keys.push(ui.tab);
    const intervals = {host: 5000, guests: 15000, storage: 30000, tasks: 30000, network: 30000};
    for (const key of keys) {
      if (ui.busy[key] || (!force && Date.now() < (ui.due[key] || 0))) continue;
      ui.busy[key] = true; ui.due[key] = Date.now() + intervals[key];
      const url = key === "host" ? "/api/monitor" : `/api/monitor/${key}`;
      api(url).then(data => {
        if (token !== ui.session) return;
        ui[key] = data; ui.errors[key] = false;
      }).catch(() => { if (token === ui.session) ui.errors[key] = true; }).finally(() => {
        if (token !== ui.session) return;
        ui.busy[key] = false; render();
      });
    }
  }
  function activate(on, reset = false) {
    const wasActive = ui.active;
    ui.active = on;
    if (reset) {
      ui.session++;
      for (const key of ["host", "guests", "storage", "tasks", "network"]) ui[key] = null;
      ui.busy = {}; ui.errors = {}; ui.due = {};
    }
    if (on && !wasActive) { render(); refresh(true); }
  }
  function setup() {
    document.querySelectorAll("[data-monitor-tab]").forEach(b => b.addEventListener("click", () => setTab(b.dataset.monitorTab)));
    document.querySelectorAll("[data-monitor-jump]").forEach(b => b.addEventListener("click", () => setTab(b.dataset.monitorJump)));
    $m("monitorRefresh").addEventListener("click", () => refresh(true));
    $m("monitorAuto").addEventListener("click", event => {
      ui.automatic = !ui.automatic;
      event.currentTarget.setAttribute("aria-pressed", String(ui.automatic));
      event.currentTarget.lastElementChild.textContent = ui.automatic ? "自动刷新" : "刷新已暂停";
      if (ui.automatic) refresh(true);
    });
    for (const id of ["monWindow", "monNetWindow"]) $m(id).addEventListener("change", e => {
      ui.range = Number(e.target.value);
      $m("monWindow").value = $m("monNetWindow").value = e.target.value;
      drawPlots();
    });
    $m("monInterface").addEventListener("change", e => { ui.nic = e.target.value; render(); });
    $m("monGuestSearch").addEventListener("input", renderGuests);
    $m("monGuestFilter").addEventListener("change", renderGuests);
    $m("showVirtualInterfaces").addEventListener("change", renderNetwork);
    const observer = new ResizeObserver(() => { if (ui.active && !document.hidden) drawPlots(); });
    ["monResourcePlot", "monTempPlot", "monNetPlot"].forEach(id => observer.observe($m(id)));
    setInterval(() => { if (ui.automatic) refresh(); }, 5000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden && ui.automatic) refresh(); });
  }
  return {setup, activate};
})();
