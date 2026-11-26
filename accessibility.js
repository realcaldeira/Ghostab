const axInteractiveRoles = new Set([
  "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "slider", "spinbutton",
  "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option", "treeitem", "listbox", "PopUpButton", "ToggleButton"
]);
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
  image: ["imagem", "icone", "image", "icon"],
  heading: ["titulo", "cabecalho", "heading"]
};
const axDefaultDepth = 30;
const axDefaultMaxChars = 50000;
const axDefaultFindLimit = 20;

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

function axRefs(session) {
  if (!session.axRefs) session.axRefs = { byRef: new Map(), byNode: new Map(), next: 1 };
  return session.axRefs;
}

function refForNode(session, backendNodeId) {
  const refs = axRefs(session);
  const known = refs.byNode.get(backendNodeId);
  if (known) return known;
  const ref = "ref_" + refs.next;
  refs.next += 1;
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

async function captureLayout(tabId) {
  const [snapshot, metrics] = await Promise.all([
    sendCdp(tabId, "DOMSnapshot.captureSnapshot", { computedStyles: ["cursor"] }),
    sendCdp(tabId, "Page.getLayoutMetrics")
  ]);
  const strings = snapshot.strings;
  const documentSnapshot = snapshot.documents[0];
  const nodes = documentSnapshot.nodes;
  const layout = documentSnapshot.layout;
  const layoutIndexByNode = new Map();
  layout.nodeIndex.forEach((nodeIndex, layoutIndex) => layoutIndexByNode.set(nodeIndex, layoutIndex));
  const cursorOf = (nodeIndex) => {
    const layoutIndex = layoutIndexByNode.get(nodeIndex);
    if (layoutIndex === undefined) return "";
    const styleIndex = layout.styles[layoutIndex][0];
    return styleIndex >= 0 ? strings[styleIndex] : "";
  };
  const byBackendNode = new Map();
  for (let index = 0; index < nodes.backendNodeId.length; index += 1) {
    if (nodes.nodeType[index] !== 1) continue;
    const layoutIndex = layoutIndexByNode.get(index);
    const nodeName = strings[nodes.nodeName[index]];
    byBackendNode.set(nodes.backendNodeId[index], {
      bounds: layoutIndex === undefined ? null : layout.bounds[layoutIndex],
      pointer: cursorOf(index) === "pointer" && cursorOf(nodes.parentIndex[index]) !== "pointer",
      inputType: nodeName === "INPUT" ? snapshotAttribute(strings, nodes.attributes[index], "type").toLowerCase() : ""
    });
  }
  const viewport = metrics.cssLayoutViewport || metrics.layoutViewport;
  const deviceViewport = metrics.layoutViewport || viewport;
  return {
    byBackendNode,
    scale: viewport.clientWidth ? deviceViewport.clientWidth / viewport.clientWidth : 1,
    scrollX: viewport.pageX,
    scrollY: viewport.pageY,
    width: viewport.clientWidth,
    height: viewport.clientHeight
  };
}

async function buildAxModel(tabId) {
  const session = await ensureCdp(tabId);
  if (!session.axEnabled) {
    await sendCdp(tabId, "Accessibility.enable").catch(() => {});
    session.axEnabled = true;
  }
  const [axTree, layout] = await Promise.all([
    sendCdp(tabId, "Accessibility.getFullAXTree", {}),
    captureLayout(tabId)
  ]);
  const nodes = axTree.nodes || [];
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const byBackendNode = new Map();
  for (const node of nodes) {
    if (node.backendDOMNodeId && !byBackendNode.has(node.backendDOMNodeId)) byBackendNode.set(node.backendDOMNodeId, node);
  }
  const root = nodes.find((node) => !node.parentId) || nodes[0];
  return { session, byId, byBackendNode, root, layout };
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
  const x = Math.round((left + width / 2) / layout.scale - layout.scrollX);
  const y = Math.round((top + height / 2) / layout.scale - layout.scrollY);
  return { x, y, inViewport: x >= 0 && y >= 0 && x <= layout.width && y <= layout.height };
}

async function cdpAccessibilityTree(tabId, options) {
  const config = options || {};
  const model = await buildAxModel(tabId);
  const interactiveOnly = config.filter === "interactive";
  const maxDepth = Number(config.depth) || axDefaultDepth;
  const limit = Number(config.maxChars) || axDefaultMaxChars;
  let start = model.root;
  if (config.ref) {
    const backendNodeId = axRefs(model.session).byRef.get(String(config.ref));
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
      const ref = !isText && node.backendDOMNodeId ? refForNode(model.session, node.backendDOMNodeId) : "";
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
  const terms = normalizedQuery.split(" ").filter((term) => term.length > 1);
  if (!terms.length) return { error: "query-required" };
  const model = await buildAxModel(tabId);
  const bestByNode = new Map();
  for (const node of model.byId.values()) {
    if (node.ignored) continue;
    const info = describeAxNode(node, model);
    if (axSkippedRoles.has(info.role) || (!info.name && !info.interactive)) continue;
    const roleWords = [info.role.toLowerCase(), ...(axRoleSynonyms[info.role] || [])];
    const searchText = foldText(info.name + " " + (axValue(node.description) || ""));
    let score = 0;
    for (const term of terms) {
      if (searchText.includes(term)) score += 2;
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
  return {
    total: ranked.length,
    items: ranked.slice(0, maxItems).map((item) => {
      const { backendNodeId, ...rest } = item;
      return { ref: refForNode(model.session, backendNodeId), ...rest };
    })
  };
}

async function cdpBindRef(tabId, ref) {
  const session = await ensureCdp(tabId);
  const backendNodeId = axRefs(session).byRef.get(String(ref || ""));
  if (!backendNodeId) return false;
  const resolved = await sendCdp(tabId, "DOM.resolveNode", { backendNodeId }).catch(() => null);
  const objectId = resolved && resolved.object ? resolved.object.objectId : "";
  if (!objectId) return false;
  await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", files: ["page.js"] });
  const bound = await sendCdp(tabId, "Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: "function (ref) { return window.__ghostabPage ? window.__ghostabPage.register(this, ref) : ''; }",
    arguments: [{ value: String(ref) }],
    returnByValue: true
  }).catch(() => null);
  return Boolean(bound && bound.result && bound.result.value);
}

if (typeof chrome !== "undefined" && chrome.debugger) {
  chrome.debugger.onEvent.addListener((source, method, params) => {
    if (method !== "Page.frameNavigated" || (params && params.frame && params.frame.parentId)) return;
    const session = cdpSessions.get(source.tabId);
    if (session) session.axRefs = null;
  });
}
