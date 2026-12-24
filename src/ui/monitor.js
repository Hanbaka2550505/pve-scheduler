"use strict";

const monitorView = (() => {
  const byId = id => document.getElementById(id);
  const text = (id, value) => { byId(id).textContent = value; };
  const valid = Number.isFinite;
  const dash = "—";
  const digits = new Intl.NumberFormat("zh-CN", {maximumFractionDigits: 1});
  const time = new Intl.DateTimeFormat("zh-CN", {hour: "2-digit", minute: "2-digit", second: "2-digit"});
  const svgNS = "http://www.w3.org/2000/svg";
  const ui = {active: false, automatic: true, session: 0, range: 120, nic: "", filter: "all",
    host: null, inventory: null, hostBusy: false, guestBusy: false, guestDue: 0, hostError: false, guestError: false};

  function svg(tag, attrs = {}, content) {
    const node = document.createElementNS(svgNS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (content !== undefined) node.textContent = content;
    return node;
  }
  function node(tag, content, className) {
    const element = document.createElement(tag);
    if (content != null) element.textContent = content;
    if (className) element.className = className;
    return element;
  }
  function amount(value, rate = false) {
    if (!valid(value)) return dash;
    const units = rate ? ["B/s", "KB/s", "MB/s", "GB/s", "TB/s"] : ["B", "KB", "MB", "GB", "TB", "PB"];
    const order = value > 0 ? Math.min(units.length - 1, Math.max(0, Math.floor(Math.log10(value) / 3))) : 0;
    return digits.format(value / (1000 ** order)) + " " + units[order];
  }
  function duration(seconds) {
    if (!valid(seconds)) return dash;
    const d = Math.floor(seconds / 86400), h = Math.floor(seconds / 3600) % 24, m = Math.floor(seconds / 60) % 60;
    return (d ? `${d} 天 ` : "") + (h ? `${h} 小时 ` : "") + `${m} 分`;
  }
  function percent(part) {
    return part && part.total > 0 && valid(part.used) ? Math.min(100, 100 * part.used / part.total) : null;
  }
  function temperature(value) { return valid(value) ? `${digits.format(value)} °C` : dash; }
  function setPill(id, kind, label) {
    const p = byId(id);
    p.className = "pill pill-" + kind;
    if (p.lastElementChild.textContent !== label) p.lastElementChild.textContent = label;
  }
  function rate(id, value) {
    const formatted = amount(value, true), parts = formatted.split(" ");
    byId(id).replaceChildren(document.createTextNode(parts[0]), node("small", parts[1]));
  }
  function ring(color, title, value, detail) {
    const card = node("div", null, "ring-item");
    const diagram = svg("svg", {viewBox: "0 0 100 100", "aria-hidden": "true", class: "resource-ring " + color});
    const options = {cx: 50, cy: 50, r: 39, fill: "none", "stroke-width": 9};
    diagram.append(svg("circle", {...options, class: "ring-track"}));
    if (valid(value) && value > 0) {
      diagram.append(svg("circle", {...options, class: "ring-fill", pathLength: 100,
        "stroke-dasharray": `${Math.min(100, value)} 100`, "stroke-linecap": "round", transform: "rotate(-90 50 50)"}));
    }
    const label = node("div", null, "ring-number");
    label.append(document.createTextNode(valid(value) ? String(Math.round(value)) : dash));
    if (valid(value)) label.append(node("small", "%"));
    const face = node("div", null, "ring-face"); face.append(diagram, label);
    card.append(face, node("strong", title), node("small", detail, "metric-meta"));
    return card;
  }
  function interfaceOptions(host) {
    const select = byId("monInterface"), names = Object.keys(host?.interfaces ?? {}).sort();
    const defaultNic = host?.default_interface ?? "";
    const signature = JSON.stringify([defaultNic, names]);
    if (select.dataset.signature !== signature) {
      const option = (value, title) => { const n = node("option", title); n.value = value; return n; };
      select.replaceChildren(option("", defaultNic ? `自动 · ${defaultNic}` : "自动选择网卡"), ...names.map(n => option(n, n)));
      if (ui.nic && !names.includes(ui.nic)) ui.nic = "";
      select.value = ui.nic;
      select.dataset.signature = signature;
    }
    select.disabled = !names.length;
    return ui.nic || defaultNic;
  }
  function roundedMax(value) {
    const magnitude = 10 ** Math.floor(Math.log10(Math.max(value, 2)));
    return magnitude * ([1, 2, 2.5, 5, 10].find(factor => factor * magnitude >= value) ?? 10);
  }
  function plot(frame, samples, end, series, thermal) {
    const chart = svg("svg", {role: "img", "aria-label": frame.getAttribute("aria-label")});
    const w = Math.max(260, frame.clientWidth), h = thermal ? 155 : 219;
    const left = thermal ? 43 : 57, right = w - 10, top = 12, bottom = h - 26;
    chart.setAttribute("viewBox", `0 0 ${w} ${h}`);
    const start = end - ui.range * 1000;
    const visible = samples.filter(p => p.time >= start && p.time <= end);
    const values = visible.flatMap(p => series.map(s => s.value(p))).filter(valid);
    let min = 0, max = 1000;
    if (thermal) {
      min = values.length ? Math.floor((Math.min(...values) - 2) / 5) * 5 : 30;
      max = values.length ? Math.max(min + 10, Math.ceil((Math.max(...values) + 2) / 5) * 5) : 60;
    } else if (values.length) max = roundedMax(Math.max(10, ...values));
    const sx = t => left + (t - start) * (right - left) / (end - start);
    const sy = value => top + (max - value) * (bottom - top) / (max - min);
    for (const fraction of [0, .5, 1]) {
      const value = min + (max - min) * fraction, y = sy(value);
      chart.append(svg("line", {x1: left, y1: y, x2: right, y2: y, class: "chart-grid"}),
        svg("text", {x: left - 9, y: y + 4, "text-anchor": "end", class: "chart-label"},
          thermal ? `${digits.format(value)}°` : amount(value, true)));
    }
    chart.append(svg("text", {x: left, y: h - 5, class: "chart-label"}, `${ui.range / 60} 分钟前`),
      svg("text", {x: right, y: h - 5, "text-anchor": "end", class: "chart-label"}, "最新"));
    if (!values.length) {
      chart.append(svg("text", {x: (left + right) / 2, y: (top + bottom) / 2,
        "text-anchor": "middle", class: "chart-message"}, thermal ? "暂无温度样本" : "正在积累流量样本"));
      frame.replaceChildren(chart); return;
    }
    for (const s of series) {
      let latest = null, path = "";
      for (const row of visible) {
        const value = s.value(row);
        if (!valid(value)) { latest = null; continue; }
        const x = sx(row.time), y = sy(value);
        const join = latest && row.time - latest.time <= 12500 && row.time > latest.time;
        path += `${join ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)} `;
        latest = {x, y, time: row.time, value};
      }
      if (path) chart.append(svg("path", {d: path, class: "chart-line " + s.color, "vector-effect": "non-scaling-stroke"}));
      if (latest) {
        const dot = svg("circle", {cx: latest.x, cy: latest.y, r: 3.7, class: "chart-dot " + s.color});
        dot.append(svg("title", {}, thermal ? temperature(latest.value) : amount(latest.value, true)));
        chart.append(dot);
      }
    }
    frame.replaceChildren(chart);
  }
  function drawPlots() {
    const host = ui.host?.host, histories = ui.host?.history ?? [];
    const iface = ui.nic || host?.default_interface;
    const end = host?.time ?? Date.now();
    plot(byId("monNetPlot"), histories, end, [
      {color: "receive", value: p => p.interfaces[iface]?.[0]},
      {color: "send", value: p => p.interfaces[iface]?.[1]},
    ], false);
    plot(byId("monTempPlot"), histories, end, [{color: "thermal", value: p => p.temperature}], true);
  }
  function renderHost() {
    const host = ui.host?.host;
    const label = ui.hostError ? "连接异常" : host && ui.host.fresh ? "已连接" : host ? "数据已过期" : "取样中";
    setPill("monStatus", label === "已连接" ? "good" : host || ui.hostError ? "warn" : "neutral", label);
    text("monNode", host?.node ?? "Proxmox VE");
    text("topologyNode", host?.node ?? "Proxmox VE");
    text("monModel", host?.cpu.model ?? (host ? "Proxmox VE 宿主机" : "正在读取宿主机型号…"));
    text("monAddress", host?.address ?? dash);
    text("monUptime", duration(host?.uptime));
    text("monTemp", temperature(host?.temperature.c));
    const thermal = host?.temperature, hasProbe = valid(thermal?.c);
    text("monThermalValue", temperature(thermal?.c));
    text("monThermalLabel", hasProbe ? thermal.label === "Tctl" ? "CPU 控制温度" : "CPU 封装温度"
      : host ? "宿主机未提供 CPU 温度传感器" : "正在读取温度…");
    text("monTempSource", hasProbe ? "宿主机传感器" : "");
    const readings = (thermal?.sensors ?? []).filter(s => !s.label.startsWith("Package id ") && s.label !== thermal.label);
    byId("monCores").replaceChildren(...readings.map(s => {
      const row = node("li");
      row.append(node("span", s.label.replace(/^Core /, "核心 ")), node("strong", temperature(s.c)));
      return row;
    }));
    const iface = interfaceOptions(host), net = host?.interfaces[iface];
    rate("monRx", net?.rx_bps); rate("monTx", net?.tx_bps);
    text("monNetTotal", net ? `↓ ${amount(net.rx_bytes)}　↑ ${amount(net.tx_bytes)}` : dash);
    const mem = host?.memory, disk = host?.disk;
    byId("monRings").replaceChildren(
      ring("blue", "CPU", host?.cpu.percent, host?.cpu.threads ? `${host.cpu.threads} 逻辑核` : dash),
      ring("amber", "内存", percent(mem), mem ? `${amount(mem.used)} / ${amount(mem.total)}` : dash),
      ring("violet", "系统盘", percent(disk), disk ? `${amount(disk.used)} / ${amount(disk.total)}` : dash));
    text("monMemText", mem ? `${amount(mem.used)} / ${amount(mem.total)}` : dash);
    byId("monMemBar").setAttribute("width", percent(mem) ?? 0);
    text("monLoad", host?.load.map(v => v.toFixed(2)).join(" / ") ?? dash);
    text("monUpdated", host ? `最近采样 ${time.format(host.time)} · ${ui.host.interval} 秒采样一次` : "");
    drawPlots();
  }
  function renderGuests() {
    const inventory = ui.inventory, items = inventory?.guests ?? [];
    const haveSample = inventory?.sampled_at != null;
    const up = items.filter(item => item.status === "running").length;
    text("monGuestSummary", haveSample ? `${items.length} 台客机 · ${up} 台运行中`
      : inventory || ui.guestError ? "客机列表暂不可用" : "正在读取客机…");
    for (const [kind, key] of [["qemu", "VM"], ["lxc", "CT"]]) {
      const group = items.filter(item => item.kind === kind);
      const running = group.filter(item => item.status === "running").length;
      text(`mon${key}Names`, group.length ? group.slice(0, 3).map(item => item.name).join("、") + (group.length > 3 ? " 等" : "") : "");
      text(`mon${key}Count`, haveSample ? `${running} / ${group.length} 运行` : dash);
    }
    document.querySelectorAll("[data-guest-kind]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.guestKind === ui.filter)));
    const subset = items.filter(item => ui.filter === "all" || (ui.filter === "running" ? item.status === "running" : item.kind === ui.filter));
    const rows = subset.map(item => {
      const tr = node("tr"), name = node("td");
      name.append(node("strong", item.name), node("small", item.kind === "qemu" ? "QEMU 虚拟机" : "LXC 容器"));
      const status = node("td"), running = item.status === "running";
      const statusPill = node("span", null, "pill " + (running ? "pill-good" : "pill-neutral"));
      statusPill.append(node("i"), node("span", ({running: "运行中", stopped: "已停止", paused: "已暂停"})[item.status] ?? "未知"));
      status.append(statusPill);
      tr.append(name, node("td", item.id, "guest-numbers"), status,
        node("td", valid(item.cpu) ? `${digits.format(item.cpu)}%` : dash, "guest-numbers"),
        node("td", valid(item.maxmem) ? `${amount(item.mem)} / ${amount(item.maxmem)}` : dash, "guest-numbers"),
        node("td", duration(item.uptime), "guest-numbers"));
      return tr;
    });
    if (!rows.length) {
      const tr = node("tr"), td = node("td", haveSample ? "没有符合筛选条件的客机。" :
        inventory || ui.guestError ? "暂时无法读取客机列表。" : "正在读取客机列表…", "guest-empty");
      td.colSpan = 6; tr.append(td); rows.push(tr);
    }
    byId("monGuestRows").replaceChildren(...rows);
  }
  function renderNotice() {
    const notices = [];
    if (ui.hostError || (ui.host?.host && !ui.host.fresh)) notices.push("宿主机数据未更新，请尝试刷新。");
    if (ui.guestError || (ui.inventory && !ui.inventory.fresh)) notices.push("PVE 客机状态暂不可用。");
    const message = notices.join(" ");
    const notice = byId("monNotice");
    if (notice.textContent !== message) notice.textContent = message;
    notice.hidden = !message;
  }
  async function refresh(force = false) {
    if (!ui.active || (document.hidden && !force)) return;
    const token = ui.session;
    if (!ui.hostBusy) {
      ui.hostBusy = true;
      api("/api/monitor").then(data => {
        if (token !== ui.session) return;
        ui.host = data; ui.hostError = false;
      }).catch(() => { if (token === ui.session) ui.hostError = true; }).finally(() => {
        if (token !== ui.session) return;
        ui.hostBusy = false;
        if (ui.active) { renderHost(); renderNotice(); }
      });
    }
    if (!ui.guestBusy && (force || Date.now() >= ui.guestDue)) {
      ui.guestBusy = true;
      ui.guestDue = Date.now() + 15000;
      api("/api/monitor/guests").then(data => {
        if (token !== ui.session) return;
        ui.inventory = data; ui.guestError = false;
      }).catch(() => { if (token === ui.session) ui.guestError = true; }).finally(() => {
        if (token !== ui.session) return;
        ui.guestBusy = false;
        if (ui.active) { renderGuests(); renderNotice(); }
      });
    }
  }
  function activate(on, reset = false) {
    const wasActive = ui.active;
    ui.active = on;
    if (reset) {
      ui.session++; ui.host = null; ui.inventory = null; ui.guestDue = 0;
      ui.hostBusy = ui.guestBusy = ui.hostError = ui.guestError = false;
    }
    if (on && !wasActive) { renderHost(); renderGuests(); renderNotice(); refresh(true); }
  }
  function setup() {
    byId("monitorRefresh").addEventListener("click", () => refresh(true));
    byId("monitorAuto").addEventListener("click", event => {
      ui.automatic = !ui.automatic;
      event.currentTarget.setAttribute("aria-pressed", String(ui.automatic));
      event.currentTarget.lastElementChild.textContent = ui.automatic ? "自动刷新" : "刷新已暂停";
      if (ui.automatic) refresh(true);
    });
    byId("monInterface").addEventListener("change", event => { ui.nic = event.target.value; renderHost(); });
    byId("monWindow").addEventListener("change", event => { ui.range = Number(event.target.value); drawPlots(); });
    document.querySelectorAll("[data-guest-kind]").forEach(b => b.addEventListener("click", () => {
      ui.filter = b.dataset.guestKind; renderGuests();
    }));
    document.querySelectorAll("[data-jump-kind]").forEach(b => b.addEventListener("click", () => {
      ui.filter = b.dataset.jumpKind; renderGuests();
      const section = byId("monGuestSection");
      section.focus({preventScroll: true}); section.scrollIntoView({block: "start"});
    }));
    const observer = new ResizeObserver(() => { if (ui.active && !document.hidden) drawPlots(); });
    observer.observe(byId("monNetPlot")); observer.observe(byId("monTempPlot"));
    setInterval(() => { if (ui.automatic) refresh(); }, 5000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden && ui.automatic) refresh(); });
  }
  return {setup, activate};
})();
