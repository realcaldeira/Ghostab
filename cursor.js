if (!globalThis.__ghostabCursorListener) {
  globalThis.__ghostabCursorListener = true;
  chrome.runtime.onMessage.addListener((message) => {
    if (!message) return;
    if (message.action === "cursor-capture-start" || message.action === "cursor-capture-end") {
      if (typeof globalThis.__ghostabCaptureMode === "function") {
        globalThis.__ghostabCaptureMode(message.action === "cursor-capture-start");
      }
      return;
    }
    if (message.action === "cursor-style") {
      if (typeof globalThis.__ghostabApplyStyle === "function") {
        globalThis.__ghostabApplyStyle(message.style);
      }
      return;
    }
    if (message.action === "cursor-working" || message.action === "cursor-idle") {
      if (typeof globalThis.__ghostabNotice === "function") {
        globalThis.__ghostabNotice(message.action === "cursor-working");
      }
      return;
    }
    if (message.action !== "cursor-remove") return;
    const host = document.getElementById("ghostab-cursor");
    if (host) host.remove();
    globalThis.__ghostabMouseReady = false;
    globalThis.__ghostabMoveTo = null;
    globalThis.__ghostabShowLabel = null;
    globalThis.__ghostabCaptureMode = null;
    globalThis.__ghostabClearLabel = null;
    globalThis.__ghostabNotice = null;
    globalThis.__ghostabApplyStyle = null;
    globalThis.__ghostabDuration = null;
    globalThis.__ghostabIsRecentClick = null;
    globalThis.__ghostabUserActivity = null;
  });
}

if (!globalThis.__ghostabMouseReady || !document.getElementById("ghostab-cursor")) {
  const oldHost = document.getElementById("ghostab-cursor");
  if (oldHost) oldHost.remove();
  globalThis.__ghostabMouseReady = false;
}

if (!globalThis.__ghostabMouseReady && document.documentElement) {
  globalThis.__ghostabMouseReady = true;
  const defaultBrandColor = "198, 97, 63";
  const defaultTagColor = "185, 88, 55";
  let noticeAllowed = true;
  let labelsAllowed = true;
  let isWorking = false;
  const tuning = {
    baseMs: 80,
    perBitMs: 70,
    targetPx: 24,
    minMs: 140,
    maxMs: 380,
    arc: 0.1,
    arcMaxPx: 30,
    elbow: { x: 0.6, y: 0.8 },
    overshoot: 0.03,
    overshootMaxPx: 4,
    mainEnds: 0.8,
    fixStarts: 0.66,
    steps: 16,
    leanDeg: 9,
    leanAtPxPerMs: 1.8
  };

  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const smoothstep5 = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * t * (10 - 15 * t + 6 * t * t));
  const formatTranslate = (p) => `translate(${p.x.toFixed(2)}px, ${p.y.toFixed(2)}px)`;

  const planTrajectory = (origin, destination) => {
    const dx = destination.x - origin.x;
    const dy = destination.y - origin.y;
    const dist = Math.max(Math.hypot(dx, dy), 1e-6);
    const rawMs = tuning.baseMs + tuning.perBitMs * Math.log2(dist / tuning.targetPx + 1);
    const durationMs = dist < 0.5 ? 0 : Math.round(clamp(rawMs, tuning.minMs, tuning.maxMs));
    const over = Math.min(tuning.overshoot * dist, tuning.overshootMaxPx);
    const arcOffset = (dx * tuning.elbow.y - dy * tuning.elbow.x > 0 ? -1 : 1) * Math.min(tuning.arc * dist, tuning.arcMaxPx);
    const points = Array.from({ length: tuning.steps + 1 }, (_, idx) => {
      const s = idx / tuning.steps;
      const fix = over * smoothstep5((s - tuning.fixStarts) / (1 - tuning.fixStarts));
      const c = ((dist + over) * smoothstep5(s / tuning.mainEnds) - fix) / dist;
      const l = (arcOffset * Math.sin(Math.PI * clamp(c, 0, 1))) / dist;
      return {
        x: origin.x + dx * c - dy * l,
        y: origin.y + dy * c + dx * l
      };
    });
    return {
      durationMs,
      points,
      keyframes: points.map((p) => ({ transform: formatTranslate(p) }))
    };
  };

  const host = document.createElement("div");
  host.id = "ghostab-cursor";
  host.dataset.mouse = "own";
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;";
  host.style.setProperty("--brand", defaultBrandColor);
  host.style.setProperty("--tag", defaultTagColor);
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>
      .layer {
        position: fixed;
        top: 0;
        left: 0;
        direction: ltr;
        user-select: none;
        pointer-events: none;
        opacity: 1;
        transition: opacity 160ms ease-out;
      }
      .layer[data-hidden] {
        opacity: 0;
      }
      .layer div {
        position: absolute;
        top: 0;
        left: 0;
        box-sizing: border-box;
      }
      .cursor {
        will-change: transform;
      }
      .arrow {
        top: -2px;
        left: -3px;
        transform-origin: 3px 2px;
        filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.28));
        transition: transform 200ms ease-out, fill-opacity 200ms ease-out;
      }
      .cursor[data-rest] > .arrow {
        transform: scale(0.8);
        fill-opacity: 0.55;
      }
      .arrow svg {
        display: block;
        transform-origin: 3px 2px;
      }
      .label {
        height: 22px;
        max-width: 240px;
        padding: 3px 8px;
        overflow: hidden;
        color: #fff;
        background: rgb(var(--brand));
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.18);
        font: 500 12px/16px system-ui, sans-serif;
        white-space: nowrap;
        text-overflow: ellipsis;
        transition: opacity 200ms linear;
      }
      .label[data-spent] {
        opacity: 0;
      }
      .label[data-tone="warn"] {
        background: #b42318;
      }
      .label::before {
        content: attr(data-words);
      }
      .label:not([data-words]),
      .label[data-words=""] {
        display: none;
      }
      @keyframes ring-pulse {
        from { opacity: 0.95; transform: scale(0.22); }
        to { opacity: 0; transform: scale(1); }
      }
      @keyframes ring-fade {
        from { opacity: 0.95; }
        to { opacity: 0; }
      }
      .ring > div {
        top: -17px;
        left: -17px;
        width: 34px;
        height: 34px;
        border: 3px solid rgb(var(--brand));
        border-radius: 50%;
        background: rgba(var(--brand), 0.3);
        animation: ring-pulse 650ms ease-out forwards;
      }
      @keyframes notice-enter {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      @keyframes notice-pulse {
        0%, 100% { opacity: 0.6; }
        50% { opacity: 1; }
      }
      .notice {
        position: fixed;
        inset: 0;
        direction: ltr;
        user-select: none;
        pointer-events: none;
        animation: notice-enter 200ms ease-out;
      }
      .notice[hidden] {
        display: none;
      }
      .notice::after {
        content: "";
        position: absolute;
        inset: 0;
        box-shadow: inset 0 0 0 3px rgb(var(--brand));
      }
      .glow {
        position: absolute;
        inset: 0;
        box-shadow:
          inset 0 0 22px rgba(var(--brand), 0.8),
          inset 0 0 44px rgba(var(--brand), 0.5),
          inset 0 0 66px rgba(var(--brand), 0.25);
        animation: notice-pulse 2s ease-in-out infinite;
      }
      .badge {
        position: absolute;
        top: 0;
        left: 0;
        right: 0;
        display: flex;
        align-items: center;
        gap: 8px;
        box-sizing: border-box;
        width: fit-content;
        max-width: calc(100vw - 16px);
        height: 40px;
        margin: 0 auto;
        padding: 3px 18px 0 14px;
        border-radius: 0 0 14px 14px;
        color: #fff;
        background: rgb(var(--tag));
        filter: drop-shadow(0 2px 5px rgba(0, 0, 0, 0.22));
        font: 600 14px/20px system-ui, sans-serif;
        white-space: nowrap;
      }
      .phantom {
        position: fixed;
        top: 0;
        left: 0;
        pointer-events: none;
      }
      .phantom[hidden] {
        display: none;
      }
      :host(.captured) .notice,
      :host(.captured) .layer {
        visibility: hidden;
      }
      .badge::before {
        content: "";
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #fff;
        animation: notice-pulse 1.2s ease-in-out infinite;
      }
      @media (prefers-reduced-motion: reduce) {
        .arrow,
        .label {
          transition: none;
        }
        .ring > div {
          animation-name: ring-fade;
        }
        .notice,
        .glow,
        .badge::before {
          animation: none;
        }
      }
    </style>
    <div class="notice" hidden>
      <div class="glow"></div>
      <div class="badge">GHOSTAB trabalhando aqui</div>
    </div>
    <div class="phantom" hidden>
      <svg width="20" height="26" viewBox="0 0 20 26" aria-hidden="true" style="overflow:visible">
        <path d="M0 0 L0 18 L4.5 14 L7.5 21.5 L11 20 L8 13 L14 13 Z" fill="#ffffff" stroke="#ffffff" stroke-width="3" stroke-linejoin="round"/>
        <path d="M0 0 L0 18 L4.5 14 L7.5 21.5 L11 20 L8 13 L14 13 Z" fill="#111111"/>
      </svg>
    </div>
    <div class="layer" data-hidden>
      <div class="ring"></div>
      <div class="cursor" data-rest>
        <div class="arrow">
          <svg width="22" height="22" viewBox="0 0 18 18" aria-hidden="true">
            <path d="M2.2 1.6 L15.4 7.9 L9.5 9.8 L7.2 15.8 Z" style="fill: rgb(var(--brand))" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round"/>
          </svg>
        </div>
        <div class="label" data-spent></div>
      </div>
    </div>
  `;
  document.documentElement.appendChild(host);

  const layerEl = shadow.querySelector(".layer");
  const cursorEl = shadow.querySelector(".cursor");
  const arrowSvg = shadow.querySelector(".arrow svg");
  const ringEl = shadow.querySelector(".ring");
  const labelEl = shadow.querySelector(".label");

  const positionKey = "__ghostabCursorPos";
  const readInitialPosition = () => {
    try {
      const raw = sessionStorage.getItem(positionKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
          return {
            x: clamp(parsed.x, 8, Math.max(8, window.innerWidth - 8)),
            y: clamp(parsed.y, 8, Math.max(8, window.innerHeight - 8))
          };
        }
      }
    } catch (error) {}
    return { x: 18, y: Math.max(36, window.innerHeight - 35) };
  };
  const savePosition = (px, py) => {
    try {
      sessionStorage.setItem(positionKey, JSON.stringify({ x: Math.round(px), y: Math.round(py) }));
    } catch (error) {}
  };

  let current = readInitialPosition();
  let cursorAnimation = null;
  let tiltAnimation = null;
  let labelTimer = 0;
  let restTimer = 0;
  let automationActiveUntil = 0;
  let userMovedAt = 0;
  const userIdleWindowMs = 1500;
  let lastMove = { x: current.x, y: current.y, withClick: false, at: 0 };

  const readVisualPosition = () => {
    try {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(cursorEl).transform);
      if (Number.isFinite(matrix.m41) && Number.isFinite(matrix.m42)) {
        return { x: matrix.m41, y: matrix.m42 };
      }
    } catch (error) {}
    return { x: current.x, y: current.y };
  };

  const placeLabel = (px, py, text, tone) => {
    const words = labelsAllowed ? String(text || "").slice(0, 48) : "";
    labelEl.dataset.tone = tone || "";
    if (labelEl.dataset.words !== words) {
      labelEl.dataset.words = words;
    }
    if (!words) {
      labelEl.setAttribute("data-spent", "");
      return;
    }
    labelEl.removeAttribute("data-spent");
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const labelWidth = labelEl.offsetWidth || Math.min(240, words.length * 7 + 18);
    const nearBottom = py + 38 > viewportHeight - 8;
    const nearRight = px + (nearBottom ? 24 : 13) + labelWidth > viewportWidth - 8;
    const offsetX = nearBottom ? (nearRight ? -6 - labelWidth : 24) : (nearRight ? 8 - labelWidth : 13);
    const offsetY = nearBottom ? Math.min(2, viewportHeight - 30 - py) : (nearRight ? 18 : 16);
    const finalX = clamp(offsetX, 8 - px, viewportWidth - 8 - labelWidth - px);
    labelEl.style.transform = `translate(${finalX}px, ${offsetY}px)`;
    labelEl.style.borderRadius = nearRight ? "10px 3px 10px 10px" : "3px 10px 10px 10px";
  };

  const clearLabel = () => {
    clearTimeout(labelTimer);
    labelEl.dataset.words = "";
    labelEl.setAttribute("data-spent", "");
  };

  const scheduleLabelFade = () => {
    clearTimeout(labelTimer);
    labelTimer = window.setTimeout(() => {
      labelEl.setAttribute("data-spent", "");
    }, 1000);
  };

  const scheduleRest = () => {
    clearTimeout(restTimer);
    restTimer = window.setTimeout(() => {
      cursorEl.setAttribute("data-rest", "");
    }, 6000);
  };

  const pulseRing = (px, py) => {
    const wave = document.createElement("div");
    ringEl.style.transform = formatTranslate({ x: px, y: py });
    ringEl.replaceChildren(wave);
    window.setTimeout(() => wave.remove(), 650);
  };

  const animateTilt = (points, durationMs) => {
    if (tiltAnimation) tiltAnimation.cancel();
    const lastIndex = points.length - 1;
    const frames = points.map((_, idx) => {
      const ant = points[Math.max(idx - 1, 0)];
      const next = points[Math.min(idx + 1, lastIndex)];
      const velocity = (idx % lastIndex === 0 ? 0 : (next.x - ant.x - (next.y - ant.y)) * Math.SQRT1_2) * lastIndex / (2 * durationMs);
      const deg = tuning.leanDeg * Math.tanh(velocity / tuning.leanAtPxPerMs);
      return { transform: `rotate(${deg.toFixed(2)}deg)` };
    });
    tiltAnimation = arrowSvg.animate(frames, durationMs);
  };

  const recordUserActivity = (event) => {
    if (!event || !event.isTrusted) return;
    if (Date.now() <= automationActiveUntil) return;
    userMovedAt = Date.now();
    layerEl.setAttribute("data-hidden", "");
    clearLabel();
  };

  const showLabel = (labelText, tone) => {
    const position = readVisualPosition();
    automationActiveUntil = Date.now() + 1200;
    clearTimeout(restTimer);
    layerEl.removeAttribute("data-hidden");
    cursorEl.removeAttribute("data-rest");
    placeLabel(position.x, position.y, labelText, tone);
    scheduleLabelFade();
    scheduleRest();
  };

  const moveTo = (targetX, targetY, withClick, labelText, tone) => {
    const destination = {
      x: clamp(targetX, 2, Math.max(2, window.innerWidth - 2)),
      y: clamp(targetY, 2, Math.max(2, window.innerHeight - 2))
    };
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const origin = reducedMotion ? destination : readVisualPosition();
    const trajectory = planTrajectory(origin, destination);
    const now = Date.now();
    automationActiveUntil = now + trajectory.durationMs + 650;
    host.dataset.durationMs = String(trajectory.durationMs);
    host.dataset.originX = String(Math.round(origin.x));
    host.dataset.originY = String(Math.round(origin.y));

    const userActive = userMovedAt > 0 && (now - userMovedAt) < userIdleWindowMs;
    clearTimeout(restTimer);
    clearTimeout(labelTimer);
    if (userActive) {
      layerEl.setAttribute("data-hidden", "");
      clearLabel();
    } else {
      layerEl.removeAttribute("data-hidden");
      cursorEl.removeAttribute("data-rest");
      placeLabel(destination.x, destination.y, labelText || "", tone);
    }

    if (cursorAnimation) cursorAnimation.cancel();
    if (tiltAnimation) tiltAnimation.cancel();
    cursorEl.style.transform = formatTranslate(destination);
    current = destination;
    lastMove = { x: destination.x, y: destination.y, withClick: Boolean(withClick), at: now };
    savePosition(destination.x, destination.y);

    const onArrive = () => {
      if (withClick && !layerEl.hasAttribute("data-hidden")) {
        pulseRing(destination.x, destination.y);
      }
      scheduleLabelFade();
      scheduleRest();
    };

    if (trajectory.durationMs === 0) {
      onArrive();
      return 0;
    }

    cursorAnimation = cursorEl.animate(trajectory.keyframes, trajectory.durationMs);
    cursorAnimation.onfinish = onArrive;
    animateTilt(trajectory.points, trajectory.durationMs);
    return trajectory.durationMs;
  };

  cursorEl.style.transform = formatTranslate(current);
  const phantomEl = shadow.querySelector(".phantom");
  const setCaptureMode = (capturing) => {
    host.classList.toggle("captured", capturing);
    const cursorWasShown = !layerEl.hasAttribute("data-hidden");
    if (capturing && cursorWasShown) {
      phantomEl.style.transform = formatTranslate(current);
      phantomEl.hidden = false;
      return;
    }
    phantomEl.hidden = true;
  };

  globalThis.__ghostabMoveTo = moveTo;
  globalThis.__ghostabCaptureMode = setCaptureMode;
  globalThis.__ghostabShowLabel = showLabel;
  globalThis.__ghostabClearLabel = clearLabel;
  const noticeEl = shadow.querySelector(".notice");
  const refreshNotice = () => {
    noticeEl.hidden = !(isWorking && noticeAllowed);
  };
  globalThis.__ghostabNotice = (working) => {
    isWorking = Boolean(working);
    refreshNotice();
  };
  globalThis.__ghostabApplyStyle = (style) => {
    if (!style) return;
    if (style.color) host.style.setProperty("--brand", style.color);
    if (style.tagColor) host.style.setProperty("--tag", style.tagColor);
    if (style.noticeText) shadow.querySelector(".badge").textContent = style.noticeText;
    noticeAllowed = style.showNotice !== false;
    labelsAllowed = style.showLabels !== false;
    if (!labelsAllowed) clearLabel();
    refreshNotice();
  };
  globalThis.__ghostabUserActivity = recordUserActivity;
  globalThis.__ghostabDuration = (targetX, targetY) => {
    const origin = readVisualPosition();
    return planTrajectory(origin, { x: targetX, y: targetY }).durationMs;
  };
  globalThis.__ghostabIsRecentClick = (cx, cy) => {
    if (!lastMove.withClick) return false;
    if (Date.now() - lastMove.at > 1200) return false;
    return Math.hypot(cx - lastMove.x, cy - lastMove.y) < 26;
  };
}

if (!globalThis.__ghostabMouseEvents) {
  globalThis.__ghostabMouseEvents = true;
  document.addEventListener("ghostab-mouse", (event) => {
    const detail = event.detail || {};
    if (!globalThis.__ghostabMoveTo) return;
    if (typeof detail.x !== "number" || typeof detail.y !== "number") return;
    globalThis.__ghostabMoveTo(detail.x, detail.y, Boolean(detail.withClick), detail.label || "", detail.tone || "");
  });
  document.addEventListener("ghostab-cursor-label", (event) => {
    const detail = event.detail || {};
    if (typeof globalThis.__ghostabShowLabel !== "function") return;
    globalThis.__ghostabShowLabel(String(detail.label || ""), detail.tone || "");
  });
  const onUserPointer = (event) => {
    if (typeof globalThis.__ghostabUserActivity === "function") {
      globalThis.__ghostabUserActivity(event);
    }
  };
  document.addEventListener("pointermove", onUserPointer, { capture: true, passive: true });
  document.addEventListener("mousedown", onUserPointer, { capture: true, passive: true });
}
