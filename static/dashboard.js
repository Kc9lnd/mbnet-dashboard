"use strict";

const REFRESH_MS = 30000;
const $ = id => document.getElementById(id);

function setText(id, value) {
    const element = $(id);
    if (element) {
        element.textContent = value ?? "--";
    }
}

async function getJSON(url) {
    const response = await fetch(url, {
        cache: "no-store",
        signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
        throw new Error("HTTP " + response.status);
    }

    return response.json();
}

function formatTime(timestamp) {
    if (!timestamp) return "--";
    return new Date(timestamp * 1000).toLocaleString();
}

function setStatus(id, message, good) {
    const element = $(id);
    element.textContent = message;
    element.className = good ? "success" : "warning";
}

function makeRow(name, detail) {
    const row = document.createElement("div");
    row.className = "data-row";

    const info = document.createElement("div");

    const title = document.createElement("div");
    title.className = "data-name";
    title.textContent = name;

    const description = document.createElement("div");
    description.className = "data-detail";
    description.textContent = detail;

    info.append(title, description);
    row.append(info);

    return row;
}

/* Aircraft tracking */

async function refreshAircraft() {
    try {
        const data = await getJSON("/api/aircraft");

        setText("aircraft-count", data.count);
        setText("aircraft-positioned", data.positioned);

        const list = $("aircraft-list");
        list.replaceChildren();

        for (const plane of data.aircraft) {
            const name = plane.flight?.trim() ||
                plane.hex?.toUpperCase() || "Unknown";

            const altitude = plane.altitude ?? "--";
            const speed = plane.speed ?? "--";
            const heading = plane.heading ?? "--";

            list.append(makeRow(
                name,
                `${altitude} ft | ${speed} kt | ${heading}°`
            ));
        }

        if (!data.aircraft.length) {
            list.textContent = "No aircraft currently tracked";
        }

        const age = Date.now() / 1000 - data.timestamp;
        const fresh = data.timestamp && age < 120 && age >= -60;

        setStatus(
            "aircraft-status",
            (fresh ? "Feed updated: " : "Feed timestamp stale: ") +
                formatTime(data.timestamp),
            fresh
        );

    } catch (error) {
        setStatus(
            "aircraft-status",
            "Aircraft feed unavailable — data may be stale",
            false
        );
    }
}

/* Radio scanner */

const player = $("scanner-player");
const autoplay = $("scanner-autoplay");
const radioFeedUrl = document.body.dataset.radioFeedUrl;
const radioOrigin = radioFeedUrl ? new URL(radioFeedUrl).origin : null;

let scannerInitialized = false;
let seenCalls = new Set();
let queue = [];

function playCall(call) {
    let url;

    try {
        url = new URL(call.audio_url);
    } catch {
        return;
    }

    if (url.origin !== radioOrigin ||
        !/^\/calls\/[A-Za-z0-9_.-]+\.wav$/.test(url.pathname)) {
        return;
    }

    player.src = url.href;

    setText(
        "scanner-playing",
        "Selected: " + (call.name || call.talkgroup)
    );

    player.play().catch(() => {
        setText("scanner-playing", "Tap play to start audio");
    });
}

function playNext() {
    if (!autoplay.checked || !queue.length) return;
    playCall(queue.shift());
}

player.addEventListener("ended", playNext);

player.addEventListener("error", () => {
    setText("scanner-playing", "Recording unavailable");
    playNext();
});

autoplay.addEventListener("change", () => {
    if (!autoplay.checked) {
        queue = [];
    }
});

async function refreshScanner() {
    try {
        const data = await getJSON("/api/scanner");
        const calls = data.calls;
        const list = $("scanner-calls");

        list.replaceChildren();

        if (calls.length) {
            setText(
                "scanner-talkgroup",
                calls[0].name || calls[0].talkgroup
            );

            setText(
                "scanner-time",
                formatTime(calls[0].timestamp)
            );
        } else {
            setText("scanner-talkgroup", "--");
            setText("scanner-time", "--");
            list.textContent = "No recent recordings";
        }

        for (const call of calls) {
            const duration = Number.isFinite(call.duration_ms)
                ? (call.duration_ms / 1000).toFixed(1) + " sec"
                : "--";

            const row = makeRow(
                call.name || String(call.talkgroup),
                formatTime(call.timestamp) + " | " + duration
            );

            const button = document.createElement("button");
            button.className = "play-button";
            button.textContent = "Play";

            button.addEventListener("click", () => {
                queue = [];
                playCall(call);
            });

            row.append(button);
            list.append(row);
        }

        if (scannerInitialized && autoplay.checked) {
            const newCalls = calls.filter(
                call => !seenCalls.has(call.audio_url)
            ).reverse();

            queue.push(...newCalls);
            queue = queue.slice(-10);

            if (player.paused || player.ended) {
                playNext();
            }
        }

        seenCalls = new Set(
            calls.map(call => call.audio_url)
        );

        scannerInitialized = true;

        setStatus(
            "scanner-status",
            "Feed retrieved: " + new Date().toLocaleTimeString(),
            true
        );

    } catch (error) {
        setStatus(
            "scanner-status",
            "Scanner feed unavailable — data may be stale",
            false
        );
    }
}


/* Pi4 system monitoring */

function formatUptime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "--";

    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);

    return `${days}d ${hours}h ${minutes}m`;
}


function updateInfrastructureHealth(data = null) {
    const dot = $("infrastructure-dot");
    const label = $("infrastructure-health");

    if (!dot || !label) return;

    const services = ["proxmox", "website", "weather"];
    const checks = services.map(
        name => data?.[name] ?? "Unknown"
    );

    let state = "unknown";
    let message = "Unavailable";

    if (checks.every(value => value === "Reachable")) {
        state = "online";
        message = "Online";
    } else if (checks.some(value =>
        value !== "Reachable" && value !== "Unknown"
    )) {
        state = "offline";
        message = "Issue detected";
    }

    dot.className = "health-dot health-" + state;

    label.className = "health-text health-text-" + state;

    if (label.textContent !== message) {
        label.textContent = message;
    }

    label.title = services.map(
        (name, index) => name + ": " + checks[index]
    ).join(" | ");
}

function clearSystem(message) {
    updateInfrastructureHealth(null);
    renderHotspot(null);
    setStatus("connection-status", message, false);

    for (const id of [
        "cpu-load", "memory", "disk", "uptime",
        "proxmox", "website", "weather"
    ]) {
        setText(id, "--");
        $(id).className = "metric";
    }

    const card = document.createElement("div");
    card.className = "card muted";
    card.textContent = message;
    $("containers").replaceChildren(card);
}

async function refreshSystem() {
    try {
        const data = await getJSON("/api/status");

        const timestamp = Date.parse(data.timestamp);
        const age = (Date.now() - timestamp) / 1000;

        if (!Number.isFinite(age) || age > 180 || age < -60) {
            clearSystem("Monitoring data is stale or invalid");
            return;
        }

        renderHotspot(data.hotspots, data.power);
        setText("cpu-load", data.load_1m ?? "--");

        setText("memory",
            Number.isFinite(data.memory_available_mib)
                ? (data.memory_available_mib / 1024).toFixed(2) + " GiB"
                : "--");

        setText("disk",
            Number.isFinite(data.disk_used_percent)
                ? data.disk_used_percent.toFixed(1) + "%"
                : "--");

        setText("uptime", formatUptime(data.uptime_seconds));

        for (const id of ["proxmox", "website", "weather"]) {
            const status = data.infrastructure?.[id] ?? "Unknown";
            setText(id, status);
            $(id).className = "metric " +
                (status === "Reachable" ? "success" : "warning");
        }

        const cards = document.createDocumentFragment();

        for (const app of data.remote_applications ?? []) {
            const card = document.createElement("div");
            card.className = "card";

            const title = document.createElement("h2");
            title.textContent = app.name;

            const status = document.createElement("div");
            status.className = "metric " +
                (app.status === "Reachable" ? "success" : "warning");
            status.textContent = app.status ?? "Unknown";

            const detail = document.createElement("div");
            detail.className = "muted";
            detail.textContent = "HTTPS port " + app.port;

            card.append(title, status, detail);
            cards.append(card);
        }

        $("containers").replaceChildren(cards);
        updateInfrastructureHealth(data.infrastructure);

        setStatus(
            "connection-status",
            "Pi4 monitoring updated: " +
                new Date(timestamp).toLocaleString(),
            true
        );

    } catch (error) {
        clearSystem("System monitoring unavailable");
    }
}


/* Current weather conditions */
const weatherFields = {
    "wx-temperature": "temperature",
    "wx-humidity": "humidity",
    "wx-wind": "wind",
    "wx-wind-chill": "wind_chill",
    "wx-heat-index": "heat_index",
    "wx-dew-point": "dew_point",
    "wx-rain-today": "rain_today",
    "wx-rain-rate": "rain_rate",
    "wx-fence-temp": "fence_temperature",
    "wx-fence-humidity": "fence_humidity"
};

async function refreshWeather() {
    try {
        const data = await getJSON("/api/weather");

        for (const [id, field] of Object.entries(weatherFields)) {
            setText(id, data[field] ?? "N/A");
        }

        const timestamp = Date.parse(data.timestamp);
        const age = (Date.now() - timestamp) / 1000;

        const fresh = data.fresh === true &&
            Number.isFinite(age) &&
            age >= -60 && age <= 900;

        const observed = Number.isFinite(timestamp)
            ? new Date(timestamp).toLocaleString("en-US", {
                timeZone: document.body.dataset.weatherTimezone,
                hour: "numeric",
                minute: "2-digit",
                timeZoneName: "short"
            })
            : "Unknown";

        $("wx-temperature").className =
            fresh ? "metric" : "metric warning";

        setStatus("wx-status",
            (fresh ? "Weather observation: " :
                "Stale weather observation: ") + observed,
            fresh
        );

    } catch (error) {
        for (const id of Object.keys(weatherFields)) {
            setText(id, "--");
        }
        setStatus("wx-status",
            "Weather data unavailable", false);
    }
}


/* Wi-Fi hotspot monitoring */
function formatTraffic(bytes) {
    return Number.isFinite(bytes)
        ? (bytes / 1048576).toFixed(2) + " MiB"
        : "--";
}

function renderHotspot(data, power = null) {
    const bands = data?.bands ?? [];
    const total = data?.connected_count;

    setStatus(
        "hotspot-status",
        Number.isFinite(total)
            ? `${data.status} | ${total} connected devices`
            : data?.status ?? "Hotspot data unavailable",
        data?.status === "Active"
    );

    function element(tag, text, className = "") {
        const node = document.createElement(tag);
        node.textContent = text;
        node.className = className;
        return node;
    }

    function card() {
        const node = document.createElement("div");
        node.className = "card";
        return node;
    }

    const bandCards = document.createDocumentFragment();
    const deviceCards = document.createDocumentFragment();

    for (const band of bands) {
        const summary = card();

        summary.append(
            element("h2", band.band ?? "--"),
            element("div", band.ssid ?? "--", "metric"),
            element(
                "div",
                band.status ?? "Unknown",
                band.status === "Active" ? "success" : "warning"
            ),
            element(
                "p",
                `${band.connected_count ?? "--"} connected devices`
            ),
            element(
                "div",
                `${band.interface ?? "--"} | ${band.gateway ?? "--"}`,
                "muted"
            ),
            element(
                "div",
                `Channel ${band.channel ?? "--"}`,
                "muted"
            )
        );

        bandCards.append(summary);

        for (const device of band.devices ?? []) {
            const item = card();

            item.append(
                element("h2", device.hostname ?? "Unknown device"),
                element("div", device.ip ?? "IP unknown", "metric"),
                element(
                    "div",
                    `${band.band} | ${band.ssid ?? "--"}`,
                    "muted"
                ),
                element("div", device.mac ?? "--", "muted")
            );

            const signal = device.signal_dbm;

            const rows = [
                [
                    "Signal",
                    Number.isFinite(signal)
                        ? `${signal} dBm`
                        : "Unavailable"
                ],
                [
                    "Download",
                    Number.isFinite(device.tx_bytes)
                        ? formatTraffic(device.tx_bytes) : "--"
                ],
                [
                    "Upload",
                    Number.isFinite(device.rx_bytes)
                        ? formatTraffic(device.rx_bytes) : "--"
                ],
                [
                    "Connected",
                    Number.isFinite(device.connected_seconds)
                        ? formatUptime(device.connected_seconds)
                        : "--"
                ]
            ];

            for (const [label, value] of rows) {
                item.append(element("p", `${label}: ${value}`));
            }

            item.append(element("div", "Connected", "success"));
            deviceCards.append(item);
        }
    }

    if (!bandCards.childNodes.length) {
        bandCards.append(element(
            "div", "Hotspot data unavailable", "card muted"
        ));
    }

    if (!deviceCards.childNodes.length) {
        deviceCards.append(element(
            "div",
            total === 0
                ? "No connected devices"
                : "No client information available",
            "card muted"
        ));
    }

    $("hotspot-bands").replaceChildren(bandCards);
    $("hotspot-devices").replaceChildren(deviceCards);

    setText(
        "power-temperature",
        Number.isFinite(power?.temperature_f)
            ? power.temperature_f.toFixed(1) + "°F"
            : "--"
    );

    setText("power-status", power?.status ?? "Unavailable");

    const severity = ["success", "warning", "danger", "muted"]
        .includes(power?.severity) ? power.severity : "muted";

    $("power-status").className = "metric " + severity;

    setText(
        "power-flags",
        power?.flags ? "Flags: " + power.flags : "--"
    );
}

/* Automatic refresh */

async function refreshDashboard() {
    await Promise.allSettled([
        refreshSystem(),
        refreshWeather(),
        refreshAircraft(),
        refreshScanner()
    ]);

    setText(
        "last-updated",
        "Last refresh attempt: " + new Date().toLocaleString()
    );

    updateTopbarReadings();
    setTimeout(refreshDashboard, REFRESH_MS);
}


/* Live title bar information */

function updateTopbarClock() {
    const time = new Date().toLocaleTimeString(
        "en-US",
        {
            hour: "numeric",
            minute: "2-digit",
            hour12: true
        }
    );

    setText("topbar-time", time);
}

function mirrorTopbarReading(target, source, statusId) {
    const reading = $(source);
    const status = $(statusId);
    const display = $(target);

    if (!reading || !display) return;

    const value = reading.textContent.trim() || "--";

    const warning = status?.classList.contains("warning") ||
                    status?.classList.contains("danger");

    display.textContent =
        warning && value !== "--"
            ? value + " (last)"
            : value;

    display.classList.toggle("live-warning", !!warning);

    display.title = status?.textContent.trim() || "";
}

function updateTopbarReadings() {
    mirrorTopbarReading(
        "topbar-temp", "wx-temperature", "wx-status"
    );

    mirrorTopbarReading(
        "topbar-aircraft", "aircraft-count", "aircraft-status"
    );

    mirrorTopbarReading(
        "topbar-scanner", "scanner-talkgroup", "scanner-status"
    );
}


updateTopbarClock();
updateTopbarReadings();

setInterval(updateTopbarClock, 10000);

refreshDashboard();


/* MBNet collapsible sidebar */

function initializeSidebar() {
    const header = document.querySelector(".dashboard-topbar");
    const nav = document.querySelector(".quick-nav");
    const title = header?.querySelector("h1");

    if (!header || !nav || !title) return;

    const mobile = window.matchMedia("(max-width: 720px)");

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "sidebar-toggle";
    toggle.textContent = "☰";
    toggle.setAttribute("aria-label", "Toggle quick access sidebar");
    toggle.setAttribute("aria-controls", "mbnet-sidebar");

    const titleRow = document.createElement("div");
    titleRow.className = "sidebar-title-row";

    title.before(titleRow);
    titleRow.append(toggle, title);

    const heading = document.createElement("div");
    heading.className = "sidebar-heading";
    heading.textContent = "QUICK ACCESS";

    nav.prepend(heading);
    nav.id = "mbnet-sidebar";
    nav.classList.add("mbnet-sidebar");

    const shortcuts = {
        "proxmox": "PX",
        "pulse": "PU",
        "portainer": "PT",
        "ntopng": "NT",
        "memos": "ME",
        "jupyterlab": "JL",
        "it-tools": "IT",
        "mbnet website": "MB",
        "weather station": "WX",
        "aircraft radar": "AD",
        "radio scanner": "RS"
    };

    for (const link of nav.querySelectorAll("a")) {
        const name = link.textContent.trim();

        link.title = name;
        link.setAttribute("aria-label", name);

        link.dataset.shortcut =
            shortcuts[name.toLowerCase()] ||
            name.split(/\s+/)
                .map(word => word[0])
                .join("")
                .slice(0, 3)
                .toUpperCase();
    }

    header.after(nav);
    document.body.classList.add("mbnet-sidebar-layout");

    function updateLayout() {
        document.body.style.setProperty(
            "--header-height",
            Math.ceil(header.getBoundingClientRect().height) + "px"
        );

        if (mobile.matches) {
            document.body.classList.remove("sidebar-collapsed");
        } else {
            document.body.classList.remove("sidebar-mobile-open");
        }

        const expanded = mobile.matches
            ? document.body.classList.contains("sidebar-mobile-open")
            : !document.body.classList.contains("sidebar-collapsed");

        toggle.setAttribute("aria-expanded", String(expanded));
    }

    toggle.addEventListener("click", () => {
        document.body.classList.toggle(
            mobile.matches
                ? "sidebar-mobile-open"
                : "sidebar-collapsed"
        );

        updateLayout();
    });

    if (window.ResizeObserver) {
        new ResizeObserver(updateLayout).observe(header);
    }

    window.addEventListener("resize", updateLayout);

    document.addEventListener("keydown", event => {
        if (event.key === "Escape") {
            document.body.classList.remove("sidebar-mobile-open");
            updateLayout();
        }
    });

    updateLayout();
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializeSidebar);
} else {
    initializeSidebar();
}


/* MBNet sidebar refinements */

function refineSidebar() {
    const nav = document.querySelector(".mbnet-sidebar");
    const toggle = document.querySelector(".sidebar-toggle");

    if (!nav || !toggle) return;

    const groups = {
        "Infrastructure": [],
        "Applications": [],
        "Weather & Radio": [],
        "Other Links": []
    };

    for (const link of nav.querySelectorAll("a")) {
        const name = link.textContent.trim().toLowerCase();

        let group = "Other Links";
        let icon = "↗";

        if (/proxmox|pulse|portainer|ntopng/.test(name)) {
            group = "Infrastructure";
            icon = "▣";
        } else if (/memos|jupyter|it-tools|pico/.test(name)) {
            group = "Applications";
            icon = "◆";
        } else if (/weather|radar|scanner|trunk|radio|website/.test(name)) {
            group = "Weather & Radio";
            icon = "◉";
        }

        if (name.includes("proxmox")) icon = "▦";
        if (name.includes("pulse")) icon = "♥";
        if (name.includes("portainer")) icon = "▣";
        if (name.includes("ntopng")) icon = "⇄";
        if (name.includes("memos")) icon = "✎";
        if (name.includes("jupyter")) icon = "⌘";
        if (name.includes("it-tools")) icon = "⚙";
        if (name.includes("pico")) icon = "▧";
        if (name.includes("weather")) icon = "☀";
        if (name.includes("radar")) icon = "✈";
        if (/scanner|radio|trunk/.test(name)) icon = "◉";
        if (name.includes("website")) icon = "⌂";

        link.dataset.icon = icon;
        groups[group].push(link);
    }

    nav.replaceChildren();

    for (const [name, links] of Object.entries(groups)) {
        if (!links.length) continue;

        const heading = document.createElement("div");
        heading.className = "sidebar-heading";
        heading.textContent = name.toUpperCase();

        nav.appendChild(heading);

        for (const link of links) {
            nav.appendChild(link);
        }
    }

    const mobile = window.matchMedia("(max-width: 720px)");
    const pref = "mbnet-sidebar-collapsed";

    function restorePreference() {
        if (mobile.matches) return;

        try {
            const collapsed = localStorage.getItem(pref) === "true";
            document.body.classList.toggle(
                "sidebar-collapsed", collapsed
            );
            toggle.setAttribute(
                "aria-expanded", String(!collapsed)
            );
        } catch (_) {}
    }

    restorePreference();

    toggle.addEventListener("click", () => {
        if (mobile.matches) return;

        try {
            localStorage.setItem(
                pref,
                String(document.body.classList.contains(
                    "sidebar-collapsed"
                ))
            );
        } catch (_) {}
    });

    mobile.addEventListener("change", restorePreference);
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", refineSidebar);
} else {
    refineSidebar();
}



/* MBNet compact sidebar */

function installSidebarIcons() {
    const paths = {
        proxmox: "M3 3h18v7H3z M3 14h18v7H3z M7 6h1 M7 17h1",
        pulse: "M2 12h5l3-8 4 16 3-8h5",
        portainer: "M3 6l9-4 9 4v12l-9 4-9-4z M3 6l9 4 9-4 M12 10v12",
        ntopng: "M3 20V10 M9 20V4 M15 20v-7 M21 20V7",
        memos: "M5 3h14v18H5z M8 8h8 M8 12h8 M8 16h5",
        jupyter: "M8 5l-5 7 5 7 M16 5l5 7-5 7 M14 3l-4 18",
        tools: "M4 4l16 16 M16 4l4 4-4 4 M4 16l4 4 4-4",
        pico: "M6 6h12v12H6z M9 2v4 M15 2v4 M9 18v4 M15 18v4 M2 9h4 M18 9h4",
        website: "M3 10l9-7 9 7v11h-7v-7h-4v7H3z",
        weather: "M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M19 5l-2 2 M7 17l-2 2 M12 7a5 5 0 1 0 0 10 5 5 0 1 0 0-10",
        aircraft: "M12 2v20 M3 14l9-5 9 5 M8 20l4-3 4 3",
        radio: "M12 11v10 M8 21h8 M8 8a6 6 0 0 0 0 8 M16 8a6 6 0 0 1 0 8 M5 5a10 10 0 0 0 0 14 M19 5a10 10 0 0 1 0 14",
        link: "M7 17L17 7 M7 7h10v10"
    };

    document.querySelectorAll(".mbnet-sidebar a")
        .forEach(link => {
            const name = link.textContent.trim().toLowerCase();

            let key = "link";

            if (name.includes("proxmox")) key = "proxmox";
            else if (name.includes("pulse")) key = "pulse";
            else if (name.includes("portainer")) key = "portainer";
            else if (name.includes("ntopng")) key = "ntopng";
            else if (name.includes("memos")) key = "memos";
            else if (name.includes("jupyter")) key = "jupyter";
            else if (name.includes("tools")) key = "tools";
            else if (name.includes("pico")) key = "pico";
            else if (name.includes("website")) key = "website";
            else if (name.includes("weather")) key = "weather";
            else if (name.includes("radar")) key = "aircraft";
            else if (/radio|scanner|trunk/.test(name)) key = "radio";

            const ns = "http://www.w3.org/2000/svg";

            const svg = document.createElementNS(ns, "svg");
            svg.setAttribute("viewBox", "0 0 24 24");
            svg.setAttribute("class", "nav-icon");
            svg.setAttribute("fill", "none");
            svg.setAttribute("stroke", "currentColor");
            svg.setAttribute("stroke-width", "1.7");
            svg.setAttribute("stroke-linecap", "round");
            svg.setAttribute("stroke-linejoin", "round");
            svg.setAttribute("aria-hidden", "true");

            const path = document.createElementNS(ns, "path");
            path.setAttribute("d", paths[key]);

            svg.appendChild(path);
            link.prepend(svg);
        });
}

if (document.readyState === "loading") {
    document.addEventListener(
        "DOMContentLoaded", installSidebarIcons
    );
} else {
    installSidebarIcons();
}
