const axInteractiveRoles = new Set([
  "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "slider", "spinbutton",
  "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option", "treeitem", "listbox", "PopUpButton", "ToggleButton",
  "Date", "InputTime", "DateTime", "ColorWell"
]);
// Campos que o navegador monta com partes dele, como o dia, o mês e o botão do calendário. Quem se preenche é o campo inteiro.
const composedInputTypes = new Set(["date", "time", "datetime-local", "month", "week", "number"]);
const axFlattenedRoles = new Set([
  "generic", "none", "presentation", "RootWebArea", "strong", "emphasis", "time", "code", "mark",
  "subscript", "superscript", "Abbr", "Ruby", "Pre", "Section", "LayoutTable", "LayoutTableRow", "LayoutTableCell"
]);
const axSkippedRoles = new Set(["InlineTextBox", "LineBreak", "ListMarker"]);
const axRoleSynonyms = {
  button: ["botao", "button", "btn"],
  link: ["link"],
  textbox: ["campo", "input", "caixa", "texto", "text", "field"],
  searchbox: ["busca", "pesquisa", "search"],
  combobox: ["select", "seletor", "combo", "dropdown", "lista"],
  checkbox: ["checkbox", "marcar", "selecao"],
  radio: ["radio", "opcao"],
  tab: ["aba", "tab"],
  menuitem: ["menu", "item"],
  Date: ["data", "date"],
  InputTime: ["hora", "horario", "time"],
  DateTime: ["data", "hora", "mes", "semana", "date", "time"],
  ColorWell: ["cor", "color"],
  image: ["imagem", "icone", "image", "icon"],
  heading: ["titulo", "cabecalho", "heading"]
};
const axDefaultDepth = 30;
const axDefaultMaxChars = 50000;
const axDefaultFindLimit = 20;
const axReadAttempts = 3;

function foldText(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

function axValue(field) {
  return field && field.value !== undefined ? field.value : undefined;
}

function axProperties(node) {
  const properties = {};
  for (const property of node.properties || []) {
    properties[property.name] = property.value ? property.value.value : undefined;
  }
  return properties;
}

// Os refs vivem fora da sessão CDP para continuar valendo depois que a depuração ociosa é solta.
const axRefsByTab = new Map();
// A numeração nunca recomeça na mesma aba, nem quando o Chrome reinicia a extensão:
// um ref antigo falha em vez de apontar para outro elemento.
const nextRefByTab = new Map();
const refCountersKey = "refCounters";
const refCountersReady = loadRefCounters().catch(() => {});

async function loadRefCounters() {
  const stored = await chrome.storage.local.get({ [refCountersKey]: {} });
  const openTabIds = new Set((await chrome.tabs.query({})).map((tab) => tab.id));
  for (const [key, next] of Object.entries(stored[refCountersKey])) {
    if (openTabIds.has(Number(key))) nextRefByTab.set(Number(key), next);
  }
}

async function saveRefCounters(model) {
  if (nextRefByTab.get(model.refs.tabId) === model.firstNewRef) return;
  await chrome.storage.local.set({ [refCountersKey]: Object.fromEntries(nextRefByTab) }).catch(() => {});
}

function resetAxRefs(tabId, loaderId) {
  const refs = { tabId, loaderId, byRef: new Map(), byNode: new Map() };
  axRefsByTab.set(tabId, refs);
  return refs;
}

async function currentAxRefs(tabId, session) {
  const known = axRefsByTab.get(tabId);
  if (known && session.axRefsChecked) return known;
  const frames = await sendCdp(tabId, "Page.getFrameTree");
  const loaderId = frames.frameTree.frame.loaderId;
  session.axRefsChecked = true;
  const latest = axRefsByTab.get(tabId);
  return latest && latest.loaderId === loaderId ? latest : resetAxRefs(tabId, loaderId);
}

function refForNode(refs, backendNodeId) {
  const known = refs.byNode.get(backendNodeId);
  if (known) return known;
  const number = nextRefByTab.get(refs.tabId) || 1;
  nextRefByTab.set(refs.tabId, number + 1);
  const ref = "ref_" + number;
  refs.byNode.set(backendNodeId, ref);
  refs.byRef.set(ref, backendNodeId);
  return ref;
}

function snapshotAttribute(strings, attributes, wantedName) {
  for (let i = 0; i < (attributes || []).length; i += 2) {
    if (strings[attributes[i]] === wantedName) return strings[attributes[i + 1]];
  }
  return "";
}

const snapshotStyles = ["cursor", "position", "overflow-x", "overflow-y"];

async function captureLayout(tabId) {
  const [snapshot, metrics] = await Promise.all([
    sendCdp(tabId, "DOMSnapshot.captureSnapshot", { computedStyles: snapshotStyles }),
    sendCdp(tabId, "Page.getLayoutMetrics")
  ]);
  const strings = snapshot.strings;
  const documentSnapshot = snapshot.documents[0];
  const nodes = documentSnapshot.nodes;
  const layout = documentSnapshot.layout;
  const layoutIndexByNode = new Map();
  layout.nodeIndex.forEach((nodeIndex, layoutIndex) => layoutIndexByNode.set(nodeIndex, layoutIndex));
  const styleOf = (nodeIndex, name) => {
    const layoutIndex = layoutIndexByNode.get(nodeIndex);
    if (layoutIndex === undefined) return "";
    const styleIndex = layout.styles[layoutIndex][snapshotStyles.indexOf(name)];
    return styleIndex >= 0 ? strings[styleIndex] : "";
  };
  const boundsOf = (nodeIndex) => layout.bounds[layoutIndexByNode.get(nodeIndex)] || null;
  // Um painel com rolagem esconde o que está fora dele. Não corta quem é fixed, nem quem é absolute em relação a uma caixa
  // de fora do painel.
  const isCutOff = (nodeIndex, x, y) => {
    let position = styleOf(nodeIndex, "position");
    for (let index = nodes.parentIndex[nodeIndex]; index >= 0 && position !== "fixed"; index = nodes.parentIndex[index]) {
      const bounds = boundsOf(index);
      const isPage = ["HTML", "BODY"].includes(strings[nodes.nodeName[index]]);
      const isSkipped = position === "absolute" && styleOf(index, "position") === "static";
      if (!bounds || isPage || isSkipped) continue;
      const [left, top, width, height] = bounds;
      const cutsX = styleOf(index, "overflow-x") !== "visible" && (x < left || x > left + width);
      const cutsY = styleOf(index, "overflow-y") !== "visible" && (y < top || y > top + height);
      if (cutsX || cutsY) return true;
      position = styleOf(index, "position");
    }
    return false;
  };
  const byBackendNode = new Map();
  for (let index = 0; index < nodes.backendNodeId.length; index += 1) {
    if (nodes.nodeType[index] !== 1) continue;
    const nodeName = strings[nodes.nodeName[index]];
    byBackendNode.set(nodes.backendNodeId[index], {
      nodeIndex: index,
      bounds: boundsOf(index),
      pointer: styleOf(index, "cursor") === "pointer" && styleOf(nodes.parentIndex[index], "cursor") !== "pointer",
      inputType: nodeName === "INPUT" ? snapshotAttribute(strings, nodes.attributes[index], "type").toLowerCase() : ""
    });
  }
  const viewport = metrics.cssLayoutViewport || metrics.layoutViewport;
  const deviceViewport = metrics.layoutViewport || viewport;
  return {
    byBackendNode,
    isCutOff,
    scale: viewport.clientWidth ? deviceViewport.clientWidth / viewport.clientWidth : 1,
    scrollX: viewport.pageX,
    scrollY: viewport.pageY,
    width: viewport.clientWidth,
    height: viewport.clientHeight
  };
}

// Se a página navega durante a leitura, árvore e refs seriam de documentos diferentes; lê de novo.
async function buildAxModel(tabId) {
  await refCountersReady;
  for (let attempt = 0; attempt < axReadAttempts; attempt += 1) {
    const model = await readAxModel(tabId);
    if (axRefsByTab.get(tabId) === model.refs) return model;
  }
  throw new Error("page-navigating");
}

async function readAxModel(tabId) {
  const session = await ensureCdp(tabId);
  if (!session.axEnabled) {
    await sendCdp(tabId, "Accessibility.enable").catch(() => {});
    session.axEnabled = true;
  }
  const refs = await currentAxRefs(tabId, session);
  const [axTree, layout] = await Promise.all([
    sendCdp(tabId, "Accessibility.getFullAXTree", {}),
    captureLayout(tabId)
  ]);
  const byId = new Map((axTree.nodes || []).map((node) => [node.nodeId, node]));
  const dropInside = (node) => {
    for (const child of (node.childIds || []).map((id) => byId.get(id)).filter(Boolean)) {
      byId.delete(child.nodeId);
      dropInside(child);
    }
  };
  for (const node of byId.values()) {
    const box = layout.byBackendNode.get(node.backendDOMNodeId);
    if (box && composedInputTypes.has(box.inputType)) dropInside(node);
  }
  const nodes = Array.from(byId.values());
  const byBackendNode = new Map();
  for (const node of nodes) {
    if (node.backendDOMNodeId && !byBackendNode.has(node.backendDOMNodeId)) byBackendNode.set(node.backendDOMNodeId, node);
  }
  const root = nodes.find((node) => !node.parentId) || nodes[0];
  return { refs, byId, byBackendNode, root, layout, firstNewRef: nextRefByTab.get(tabId) };
}

function descendantText(node, model, limit) {
  const parts = [];
  let size = 0;
  const visit = (current) => {
    if (!current || size > limit) return;
    if (axValue(current.role) === "StaticText") {
      const text = String(axValue(current.name) || "").trim();
      if (text) {
        parts.push(text);
        size += text.length + 1;
      }
      return;
    }
    for (const childId of current.childIds || []) visit(model.byId.get(childId));
  };
  visit(node);
  return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, limit);
}

function describeAxNode(node, model) {
  const role = String(axValue(node.role) || "");
  const properties = axProperties(node);
  const box = node.backendDOMNodeId ? model.layout.byBackendNode.get(node.backendDOMNodeId) : null;
  const parent = node.parentId ? model.byId.get(node.parentId) : null;
  const parentEditable = Boolean(parent && axProperties(parent).editable);
  const editableRoot = Boolean(properties.editable) && !parentEditable;
  const interactiveRole = axInteractiveRoles.has(role) || editableRoot;
  const clickable = !interactiveRole && Boolean(box && box.pointer);
  const interactive = interactiveRole || clickable;
  const ownName = String(axValue(node.name) || "").replace(/\s+/g, " ").trim().slice(0, 160);
  const name = ownName || (interactive ? descendantText(node, model, 160) : "");
  return { role, name, properties, box, interactive, clickable };
}

const redundantInputTypes = new Set(["", "text", "checkbox", "radio", "submit", "button", "reset", "image", "hidden"]);

function describeAxState(node, info) {
  const parts = [];
  const properties = info.properties;
  const value = axValue(node.value);
  if (info.box && !redundantInputTypes.has(info.box.inputType)) parts.push('type="' + info.box.inputType + '"');
  if (value !== undefined && value !== "" && String(value) !== info.name && info.box && info.box.inputType !== "password") {
    parts.push('value="' + String(value).slice(0, 80) + '"');
  }
  if (properties.url) parts.push('href="' + String(properties.url).slice(0, 120) + '"');
  if (properties.level) parts.push("level=" + properties.level);
  if (properties.checked === "true" || properties.checked === true) parts.push("checked");
  if (properties.checked === "false" || properties.checked === false) parts.push("unchecked");
  if (properties.checked === "mixed") parts.push('checked="mixed"');
  if (properties.expanded !== undefined) parts.push('expanded="' + properties.expanded + '"');
  if (properties.selected === true) parts.push("selected");
  if (properties.disabled === true) parts.push("disabled");
  if (properties.required === true) parts.push("required");
  if (properties.focused === true) parts.push("focused");
  if (properties.hasPopup && properties.hasPopup !== "false") parts.push('haspopup="' + properties.hasPopup + '"');
  if (info.clickable) parts.push("clickable");
  return parts.join(" ");
}

function shouldPrintAxNode(info, interactiveOnly, parentName) {
  if (info.interactive) return true;
  if (interactiveOnly) return false;
  if (info.role === "StaticText") return Boolean(info.name) && !(parentName && parentName.includes(info.name));
  if (axFlattenedRoles.has(info.role)) return Boolean(info.name);
  return true;
}

function centerInViewport(box, layout) {
  if (!box || !box.bounds) return {};
  const [left, top, width, height] = box.bounds;
  const [pageX, pageY] = [left + width / 2, top + height / 2];
  const x = Math.round(pageX / layout.scale - layout.scrollX);
  const y = Math.round(pageY / layout.scale - layout.scrollY);
  const isInWindow = x >= 0 && y >= 0 && x <= layout.width && y <= layout.height;
  return { x, y, inViewport: isInWindow && !layout.isCutOff(box.nodeIndex, pageX, pageY) };
}

async function cdpAccessibilityTree(tabId, options) {
  const config = options || {};
  const model = await buildAxModel(tabId);
  const interactiveOnly = config.filter === "interactive";
  const maxDepth = Number(config.depth) || axDefaultDepth;
  const limit = Number(config.maxChars) || axDefaultMaxChars;
  let start = model.root;
  if (config.ref) {
    const backendNodeId = model.refs.byRef.get(String(config.ref));
    start = backendNodeId ? model.byBackendNode.get(backendNodeId) : null;
    if (!start) return { error: "ref-not-found" };
  }
  const lines = [];
  let total = 0;
  let truncated = false;
  const walk = (node, depth, parentName) => {
    if (truncated || !node) return;
    const info = describeAxNode(node, model);
    if (axSkippedRoles.has(info.role)) return;
    let childDepth = depth;
    let nameForChildren = parentName;
    if (!node.ignored && shouldPrintAxNode(info, interactiveOnly, parentName)) {
      const isText = info.role === "StaticText";
      const ref = !isText && node.backendDOMNodeId ? refForNode(model.refs, node.backendDOMNodeId) : "";
      const state = isText ? "" : describeAxState(node, info);
      const line = " ".repeat(depth) + (isText ? "text" : info.role)
        + (info.name ? ' "' + info.name.replace(/"/g, '\\"') + '"' : "")
        + (ref ? " [" + ref + "]" : "")
        + (state ? " " + state : "");
      if (total + line.length + 1 > limit) {
        truncated = true;
        return;
      }
      lines.push(line);
      total += line.length + 1;
      childDepth = depth + 1;
      nameForChildren = info.name || parentName;
    }
    if (childDepth > maxDepth) return;
    for (const childId of node.childIds || []) walk(model.byId.get(childId), childDepth, nameForChildren);
  };
  walk(start, 0, "");
  await saveRefCounters(model);
  return {
    viewport: { innerWidth: model.layout.width, innerHeight: model.layout.height },
    lines: lines.length,
    truncated,
    tree: lines.join("\n")
  };
}

function findTargetNode(node, model) {
  let current = node;
  let fallback = null;
  for (let hops = 0; current && hops < 7; hops += 1) {
    const info = describeAxNode(current, model);
    const usable = Boolean(current.backendDOMNodeId && info.box && info.role !== "StaticText");
    if (usable && info.interactive) return { node: current, info };
    if (usable && !fallback) fallback = { node: current, info };
    current = current.parentId ? model.byId.get(current.parentId) : null;
  }
  return fallback;
}

async function cdpFindElements(tabId, query, limit) {
  const normalizedQuery = foldText(query);
  const words = normalizedQuery.split(" ").filter(Boolean);
  if (!words.length) return { error: "query-required" };
  // Um caractere sozinho está em quase tudo; ao lado de outras palavras não conta, e sem elas só vale inteiro, como o "x" de fechar.
  const longer = words.filter((word) => word.length > 1);
  const terms = longer.length ? longer : words;
  const model = await buildAxModel(tabId);
  const bestByNode = new Map();
  for (const node of model.byId.values()) {
    if (node.ignored) continue;
    const info = describeAxNode(node, model);
    if (axSkippedRoles.has(info.role) || (!info.name && !info.interactive)) continue;
    const roleWords = [info.role.toLowerCase(), ...(axRoleSynonyms[info.role] || [])];
    const searchText = foldText(info.name + " " + (axValue(node.description) || ""));
    const searchable = longer.length ? searchText : searchText.split(" ");
    let score = 0;
    for (const term of terms) {
      if (searchable.includes(term)) score += 2;
      else if (roleWords.includes(term)) score += 1;
    }
    if (!score) continue;
    if (foldText(info.name) === normalizedQuery) score += 3;
    const target = findTargetNode(node, model);
    if (!target) continue;
    if (target.info.interactive) score += 1;
    const center = centerInViewport(target.info.box, model.layout);
    if (center.inViewport) score += 1;
    const backendNodeId = target.node.backendDOMNodeId;
    const previous = bestByNode.get(backendNodeId);
    if (previous && previous.score >= score) continue;
    bestByNode.set(backendNodeId, {
      backendNodeId,
      role: target.info.role,
      name: (target.info.name || info.name).slice(0, 120),
      score,
      ...center
    });
  }
  const ranked = Array.from(bestByNode.values()).sort((a, b) => b.score - a.score);
  const maxItems = Number(limit) || axDefaultFindLimit;
  const items = ranked.slice(0, maxItems).map((item) => {
    const { backendNodeId, ...rest } = item;
    return { ref: refForNode(model.refs, backendNodeId), ...rest };
  });
  await saveRefCounters(model);
  return { total: ranked.length, items };
}

async function cdpBindRef(tabId, ref) {
  const session = await ensureCdp(tabId);
  const refs = await currentAxRefs(tabId, session);
  const backendNodeId = refs.byRef.get(String(ref || ""));
  if (!backendNodeId) return false;
  const resolved = await sendCdp(tabId, "DOM.resolveNode", { backendNodeId }).catch(() => null);
  const objectId = resolved && resolved.object ? resolved.object.objectId : "";
  if (!objectId) return false;
  await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", injectImmediately: true, files: ["page.js"] });
  const bound = await sendCdp(tabId, "Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: "function (ref) { return window.__ghostabPage ? window.__ghostabPage.register(this, ref) : ''; }",
    arguments: [{ value: String(ref) }],
    returnByValue: true
  }).catch(() => null);
  return axRefsByTab.get(tabId) === refs && Boolean(bound && bound.result && bound.result.value);
}

if (typeof chrome !== "undefined" && chrome.debugger) {
  chrome.debugger.onEvent.addListener((source, method, params) => {
    if (method !== "Page.frameNavigated" || (params && params.frame && params.frame.parentId)) return;
    resetAxRefs(source.tabId, params.frame.loaderId);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    axRefsByTab.delete(tabId);
    nextRefByTab.delete(tabId);
  });
}
