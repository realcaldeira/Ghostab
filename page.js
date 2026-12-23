if (!window.__ghostabPage || window.__ghostabPage.version !== 5) {
  const elementByRef = new Map();
  const closedRoots = new WeakMap();
  const dragOffsets = new Map();
  let press = null;
  let targetIdentity = "";
  // Os campos em que o texto foi digitado: mais de um quando ele é um código dividido em caixas.
  let typedFields = [];

  const interactiveSelector = 'a, button, input, select, textarea, summary, [role="button"], [role="link"], [role="option"], [role="menuitem"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="combobox"], [tabindex]:not([tabindex="-1"])';
  const captionedSelector = "[aria-label], [title], [alt], input:is([type=submit], [type=button], [type=reset])";
  const clickableSelector = 'a, button, [role="button"], [role="option"], [role="menuitem"], [role="tab"], input[type="submit"], label';
  const optionSelector = '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option, [role="option"]';
  const dialogSelector = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
  const frameSelector = "iframe, frame, object";
  const textBoxSelector = "textarea, input:not([type]), input:is([type=text], [type=search], [type=email], [type=tel], [type=url], [type=number], [type=password])";
  const virtualListSelector = ".rc-virtual-list-holder";
  const pickedNotTyped = "select, input:is([type=checkbox], [type=radio], [type=date], [type=time], [type=month], [type=week], [type=datetime-local], [type=color], [type=range], [type=file])";
  const ignoresReadonly = "input:is([type=checkbox], [type=radio], [type=color], [type=range], [type=file])";
  const geometryProperties = ["transform", "translate", "scale", "rotate", "left", "top", "right", "bottom", "width", "height", "margin", "inset"];
  const probes = [[0.5, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.3], [0.5, 0.7], [0.2, 0.2], [0.8, 0.8], [0.2, 0.8], [0.8, 0.2]];
  const valueFormats = {
    date: "2026-12-31",
    time: "08:30",
    month: "2026-12",
    week: "2026-W53",
    "datetime-local": "2026-12-31T08:30",
    color: "#0077cc",
    number: "1234.50"
  };
  const checkedWords = ["true", "1", "on", "sim", "yes"];
  const uncheckedWords = ["false", "0", "off", "nao", "no", ""];
  const maxOptionNames = 50;
  const maxScanPasses = 100;

  const clean = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const fold = (value) => clean(value).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

  const isDigit = (character) => /\p{N}/u.test(character || "");
  const isLetter = (character) => /\p{L}/u.test(character || "");

  // O que se parte quando o trecho pedido acaba em last e o texto segue com next e after: um número, como o 1 de "10";
  // uma palavra, como "cas" de "casa" ou o 1 de "1.045"; ou nada.
  const partedAt = (last, next, after) => {
    if (isDigit(last) && isDigit(next)) return "number";
    const isInsideNumber = isDigit(last) && isDigit(after) && /[.,:/-]/.test(next);
    return isInsideNumber || (isLetter(last) && isLetter(next)) ? "word" : "";
  };

  // 3 quando o texto é igual ao pedido, 2 quando o contém com as palavras inteiras, 1 com só parte de uma, 0 sem ele.
  // Número partido não conta: quem pede "Pedido 1" não quer o "Pedido 10".
  const matchLevel = (text, wanted) => {
    if (!wanted) return 0;
    if (text === wanted) return 3;
    let best = 0;
    for (let start = text.indexOf(wanted); start >= 0 && best < 2; start = text.indexOf(wanted, start + 1)) {
      const end = start + wanted.length;
      const parted = [partedAt(text[start], text[start - 1], text[start - 2]), partedAt(text[end - 1], text[end], text[end + 1])];
      if (!parted.includes("number")) best = Math.max(best, parted.includes("word") ? 1 : 2);
    }
    return best;
  };

  const register = (el, ref) => {
    // A página não alcança o que está num componente fechado; um elemento de dentro dele mostra o caminho.
    for (let root = el.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) closedRoots.set(root.host, root);
    elementByRef.set(String(ref), new WeakRef(el));
    return String(ref);
  };

  const rootOf = (host) => host.shadowRoot || closedRoots.get(host) || null;

  const isClosedComponent = (el) => el.localName.includes("-") && !rootOf(el);

  const byRef = (ref) => {
    const weakRef = elementByRef.get(String(ref || ""));
    const el = weakRef ? weakRef.deref() : null;
    return el && el.isConnected ? el : null;
  };

  const hasBox = (el) => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && window.getComputedStyle(el).visibility !== "hidden";
  };

  const isVisible = (el) => hasBox(el) && window.getComputedStyle(el).opacity !== "0";

  // Dá para ver, contando com o que há em volta: um menu transparente esconde os itens dele.
  const isSeen = (el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });

  // Sobe pela árvore como ela aparece na tela: do conteúdo de um slot para o slot, e da shadow root para o host.
  const flatParent = (node) => node.assignedSlot || node.parentNode || node.host || null;

  const appearsInside = (container, node) => {
    for (let current = node; current; current = flatParent(current)) {
      if (current === container) return true;
    }
    return false;
  };

  const closestAround = (node, selector) => {
    for (let current = node; current; current = flatParent(current)) {
      if (current.nodeType === Node.ELEMENT_NODE && current.matches(selector)) return current;
    }
    return null;
  };

  // Um elemento de display contents não tem caixa própria, mas o que há dentro dele aparece.
  const isRendered = (el) => {
    if (el.checkVisibility()) return true;
    const parent = window.getComputedStyle(el).display === "contents" ? closestAround(flatParent(el), "*") : null;
    return Boolean(parent) && isRendered(parent);
  };

  // Os elementos de SVG não têm innerText.
  const textOf = (el) => el.innerText ?? el.textContent;

  const shownText = (el) => fold(textOf(el));

  // Um pedaço do documento e os componentes abertos dentro dele, na ordem em que aparecem.
  const searchRoots = (root = document) => {
    const hosts = [root, ...root.querySelectorAll("*")].filter((el) => el.shadowRoot);
    return [root, ...hosts.flatMap((host) => searchRoots(host.shadowRoot))];
  };

  const textInRoot = (root) => Array.from(root.children).filter(isRendered).map(textOf).join("\n");

  const nameOf = (el) => clean(textOf(el) || (el.type === "password" ? "" : el.value) || el.getAttribute("aria-label")).slice(0, 200);

  // O que serve para reconhecer um alvo que a página trocou por outro igual.
  const identityOf = (el) => nameOf(el) || el.placeholder || el.name || "";

  // O botão, link, campo ou rótulo de que o nó faz parte.
  const controlAround = (node) => closestAround(node, interactiveSelector + ", label");

  // Um rótulo age pelo campo dele.
  const fieldOf = (el) => (el instanceof HTMLLabelElement && el.control) || el;

  // O elemento no topo do ponto, primeiro no documento e depois dentro de cada web component.
  const hitChain = (x, y) => {
    const chain = [];
    let hit = document.elementFromPoint(x, y);
    while (hit) {
      chain.push(hit);
      const root = rootOf(hit);
      hit = root ? root.elementsFromPoint(x, y).find((item) => item.getRootNode() === root) : null;
    }
    return chain;
  };

  const looksClickable = (el) => window.getComputedStyle(el).cursor === "pointer";

  const ignoresPointer = (el) => window.getComputedStyle(el).pointerEvents === "none";

  const isDisabled = (el) => {
    const control = controlAround(el);
    if (!control) return false;
    return fieldOf(control).matches(":disabled") || (control.getAttribute("aria-disabled") === "true" && ignoresPointer(control));
  };

  // Uma caixa em volta de um botão ou link que ignora o ponteiro não faz o que ele faria, a não ser que também seja clicável.
  const answersFor = (box, el) => {
    const control = controlAround(el);
    return !control || control.matches("label") || fieldOf(controlAround(box)) === control || looksClickable(box);
  };

  // Quem recebe um clique dado sobre el: ele mesmo ou, se ele ignora o ponteiro, o ancestral mais próximo que não ignora.
  // null quando esse ancestral não responde por ele, como no item de um menu fechado que só ficou transparente.
  const clickReceiver = (el) => {
    for (let node = el; node && node !== document.body; node = flatParent(node)) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const isCrossed = ignoresPointer(node) || window.getComputedStyle(node).display === "contents";
      if (!isCrossed) return node === el || answersFor(node, el) ? node : null;
    }
    return el;
  };

  const receivesClickOn = (el, hit) => {
    const label = closestAround(el, "label");
    return hit === clickReceiver(el)
      || appearsInside(el, hit)
      || Boolean(label && hit === fieldOf(label))
      || Array.from(el.labels || []).some((own) => own.contains(hit));
  };

  const isAtPoint = (el, x, y) => el.getRootNode().elementsFromPoint(x, y).includes(el);

  const hitsTarget = (el, x, y) => {
    const chain = hitChain(x, y);
    if (chain.some((hit) => receivesClickOn(el, hit))) return true;
    // O ::before ou ::after da caixa em volta fica por cima. O clique dá no mesmo se ela se mostra clicável ou se é só a
    // moldura de um texto; por cima de um item clicável ou de um painel com mais coisas dentro, pode ser o véu de um
    // carregamento, que engole o clique.
    const top = chain.pop();
    if (!top || !appearsInside(top, el) || controlAround(top) !== controlAround(el)) return false;
    const isFrame = shownText(top) === shownText(el) && !looksClickable(el);
    return (isFrame || looksClickable(top)) && isAtPoint(el, x, y);
  };

  // Um componente pode cobrir o próprio conteúdo com o link dele, como um cartão inteiro clicável.
  // Só vale se o link cobre o alvo todo e o alvo está mesmo à vista ali, não cortado por um painel.
  const isUnderOwnLink = (el, x, y) => {
    const chain = hitChain(x, y);
    const top = chain.pop();
    const link = top && top.closest(clickableSelector);
    if (!link || !chain.some((host) => host.contains(el))) return false;
    const outer = link.getBoundingClientRect();
    const inner = el.getBoundingClientRect();
    const coversAll = outer.left <= inner.left && outer.top <= inner.top && outer.right >= inner.right && outer.bottom >= inner.bottom;
    return coversAll && isAtPoint(el, x, y);
  };

  const isInViewport = (x, y) => x >= 0 && y >= 0 && x < window.innerWidth && y < window.innerHeight;

  const ownTextRects = (el) => {
    const texts = Array.from(el.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE && clean(node.data));
    return texts.flatMap((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return Array.from(range.getClientRects());
    });
  };

  // Procura caixa por caixa, porque num link quebrado em duas linhas o meio da área toda cai fora das duas; depois, no
  // próprio texto, que pode dividir a caixa com um botão.
  const pointWithin = (el, isGood) => {
    for (const rect of [...el.getClientRects(), ...ownTextRects(el)]) {
      for (const [fractionX, fractionY] of probes) {
        const x = Math.round(rect.left + rect.width * fractionX);
        const y = Math.round(rect.top + rect.height * fractionY);
        if (isInViewport(x, y) && isGood(x, y)) return { x, y };
      }
    }
    return null;
  };

  const isClippedAway = (el) => {
    const { clip, clipPath } = window.getComputedStyle(el);
    return clip === "rect(0px, 0px, 0px, 0px)" || clipPath === "inset(50%)";
  };

  // Antes do começo de tudo o que rola: não aparece por mais que se role a página ou os painéis em volta.
  const isOutOfReach = (el) => {
    let { right, bottom } = el.getBoundingClientRect();
    for (let box = flatParent(el); box; box = flatParent(box)) {
      right += box.scrollLeft || 0;
      bottom += box.scrollTop || 0;
    }
    return right <= 0 || bottom <= 0;
  };

  const hasSameSize = (a, b) => Math.abs(a.offsetWidth - b.offsetWidth) <= 2 && Math.abs(a.offsetHeight - b.offsetHeight) <= 2;

  const overlaps = (a, b) => {
    const [one, other] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
    return one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom;
  };

  // Onde clicar no lugar de um elemento sem área própria: no botão em volta de um nome que é só para leitor de tela ou que
  // ele mesmo cobre, no rótulo de um campo nativo escondido ou na caixa do tamanho dele que a biblioteca desenha.
  const standInsFor = (el) => {
    const control = controlAround(el);
    if (control && control !== el) {
      const isItsName = overlaps(control, el) || isClippedAway(el) || isOutOfReach(el);
      return isItsName && control.matches(clickableSelector) ? [control] : [];
    }
    if (el.labels && el.labels.length) return Array.from(el.labels);
    const box = el.parentElement;
    return box && isClippedAway(el) && hasSameSize(box, el) ? [box] : [];
  };

  const hitsStandIn = (standIn, x, y) => {
    const top = hitChain(x, y).pop();
    return appearsInside(standIn, top) && controlAround(top) === controlAround(standIn);
  };

  // Um botão, link ou caixa de marcar dentro do alvo faz o que é dele, como o link dos termos no meio do rótulo de aceite.
  // Um campo de texto não: clicar num seletor é clicar no campo de busca dele.
  const isOnInnerControl = (el, x, y) => {
    const inner = controlAround(hitChain(x, y).pop());
    if (!inner || inner === el || inner === fieldOf(el) || inner.matches(textBoxSelector)) return false;
    return appearsInside(el, inner);
  };

  const clickablePoint = (el) => {
    const isFree = (x, y) => hitsTarget(el, x, y);
    const own = pointWithin(el, (x, y) => isFree(x, y) && !isOnInnerControl(el, x, y)) || pointWithin(el, isFree);
    if (own) return own;
    for (const standIn of standInsFor(el)) {
      const point = pointWithin(standIn, (x, y) => hitsStandIn(standIn, x, y));
      if (point) return point;
    }
    return null;
  };

  const isUnderPoint = (el, x, y) => (
    hitsTarget(el, x, y) || isUnderOwnLink(el, x, y) || standInsFor(el).some((standIn) => hitsStandIn(standIn, x, y))
  );

  // O primeiro e os iguais a ele. Um de nome diferente não serve no lugar dele, nem a caixa em que ele está.
  const twinsOfFirst = (elements, labelOf) => {
    const [first] = elements;
    return elements.filter((el) => el === first || (labelOf(el) === labelOf(first) && !el.contains(first) && !first.contains(el)));
  };

  // Se o primeiro não dá para clicar agora, por estar desabilitado, atrás de um modal ou rolado para fora de um painel,
  // vem antes dele outro igual que dê.
  const reachableFirst = (elements, labelOf) => {
    const reachable = twinsOfFirst(elements, labelOf).filter(clickablePoint);
    const best = reachable.find((el) => !isDisabled(el)) || reachable[0];
    return best ? [best, ...elements.filter((el) => el !== best)] : elements;
  };

  const visibleCenter = (el) => {
    const rect = el.getBoundingClientRect();
    return {
      x: Math.round(clamp(rect.left + rect.width / 2, 0, window.innerWidth - 1)),
      y: Math.round(clamp(rect.top + rect.height / 2, 0, window.innerHeight - 1))
    };
  };

  const ownLinkPoint = (el) => {
    const center = visibleCenter(el);
    return isUnderOwnLink(el, center.x, center.y) ? center : null;
  };

  const describeTop = ({ x, y }) => {
    const top = hitChain(x, y).pop();
    if (!top) return { text: "", description: "" };
    const text = clean(top.innerText).slice(0, 40);
    const classes = typeof top.className === "string" ? clean(top.className).split(" ").filter(Boolean).slice(0, 2).join(".") : "";
    const description = top.tagName.toLowerCase() + (top.id ? "#" + top.id : "") + (classes ? "." + classes : "") + (text ? ' "' + text + '"' : "");
    return { text, description };
  };

  const scrollTo = (el, block) => el.scrollIntoView({ block, inline: block, behavior: "instant" });

  // Não rola por quem já dá para clicar: num cabeçalho que acompanha a rolagem, isso tiraria a página do lugar.
  const bringIntoView = (el) => {
    const rect = el.getBoundingClientRect();
    const isAtEdge = rect.top < 24 || rect.bottom > window.innerHeight - 24 || rect.left < 0 || rect.right > window.innerWidth;
    if (isAtEdge && !clickablePoint(el)) scrollTo(el, "center");
  };

  const changesGeometry = (animation) => {
    if (animation.playState !== "running" || animation.timeline !== document.timeline) return false;
    const firstKeyframe = animation.effect && animation.effect.getKeyframes ? animation.effect.getKeyframes()[0] : null;
    const names = animation.transitionProperty ? [animation.transitionProperty] : Object.keys(firstKeyframe || {});
    return names.some((name) => geometryProperties.some((property) => name.toLowerCase().startsWith(property)));
  };

  // "ending" enquanto uma animação que acaba move o alvo; "endless" se só há animação sem fim, que não adianta esperar.
  const movementOf = (el) => {
    let movement = "";
    for (let node = el; node; node = flatParent(node)) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      for (const animation of node.getAnimations().filter(changesGeometry)) {
        if (Number.isFinite(animation.effect.getComputedTiming().endTime)) return "ending";
        movement = "endless";
      }
    }
    return movement;
  };

  // Uma passada: devolve settling enquanto o alvo se move ou está travado, e quem chama repete com o state devolvido e
  // mayWait dizendo se ainda há tempo; depois, o ponto livre nele. Em hasAdvanced, que a contagem do tempo recomeça.
  const aim = (el, { mayWait, previousRect, hasScrolled }, isBlocked) => {
    const movement = movementOf(el);
    // No meio de uma animação a posição ainda não vale: rolar até ela deixaria a página fora do lugar.
    if (movement !== "ending" || !mayWait) bringIntoView(el);
    const { left, top, width, height } = el.getBoundingClientRect();
    const rect = [left, top, width, height];
    const isFirstSight = !previousRect;
    const isStill = !isFirstSight && rect.every((value, i) => Math.abs(value - previousRect[i]) < 1);
    const isMoving = movement === "ending" || (!isStill && movement !== "endless");
    if ((isMoving || isBlocked) && (mayWait || isFirstSight)) {
      return { settling: true, hasAdvanced: isFirstSight, state: { previousRect: rect } };
    }
    const point = clickablePoint(el);
    if (!point && !hasScrolled) {
      // Pode estar fora da área visível de um painel com rolagem própria ou embaixo de um cabeçalho fixo.
      scrollTo(el, "center");
      return { settling: true, state: { previousRect: rect, hasScrolled: true } };
    }
    return { point };
  };

  // Mira no primeiro dos iguais. Se ele continua coberto depois de rolar até ele, por exemplo por um modal que tem outro
  // igual, passa ao seguinte; com todos cobertos, fica o primeiro.
  const aimAtFirst = (twins, { position = 0, ...spec }, isBlocked) => {
    const el = twins[position] || twins[0];
    const blocked = isBlocked(el);
    const aimed = aim(el, spec, blocked);
    if (aimed.settling || (aimed.point && !blocked)) return { ...aimed, el, blocked };
    if (position + 1 >= twins.length) return { el: twins[0], blocked: isBlocked(twins[0]), point: twins.length > 1 ? null : aimed.point };
    return { settling: true, hasAdvanced: true, state: { position: position + 1, previousRect: null, hasScrolled: false } };
  };

  // Move o ponteiro visual e devolve a duração da animação, para quem quiser esperar por ela.
  const moveCursor = (x, y, detail) => {
    document.dispatchEvent(new CustomEvent("ghostab-mouse", { bubbles: true, detail: { x, y, ...detail } }));
    const host = document.getElementById("ghostab-cursor");
    const { durationMs, originX, originY } = host ? host.dataset : {};
    return { durationMs: durationMs === undefined ? 280 : Number(durationMs), originX: Number(originX), originY: Number(originY) };
  };

  // Onde cai uma ação sobre el: o site da página e, num iframe, o número dele entre os da página.
  // De outra origem a página não lê o endereço atual do iframe; pelo número, a extensão lê. O -1 é o dos iframes dentro de
  // componentes, que a página não numera; um componente fechado pode ter algum.
  const siteOf = (el) => {
    if (!el || !(el.matches(frameSelector) || isClosedComponent(el))) return { site: location.href };
    const frames = Array.from({ length: window.length }, (_, index) => window[index]);
    return { site: location.href, frameIndex: frames.indexOf(el.contentWindow) };
  };

  const siteAt = ({ x, y }) => siteOf(hitChain(x, y).pop());

  // Por coordenada não há elemento a guardar; a página fica no lugar dele, para notar se ela trocou antes do clique.
  const pointAt = (x, y, { mustBeVisible, ...detail }) => {
    if (mustBeVisible && !isInViewport(x, y)) {
      const { innerWidth, innerHeight } = window;
      return { error: "point-outside-viewport", innerWidth, innerHeight, hint: "role até ele ou clique pelo ref_N" };
    }
    register(document.documentElement, "target");
    return { ...moveCursor(x, y, detail), ...siteAt({ x, y }) };
  };

  // As caixas das letras de um nó na tela.
  const letterBoxes = (node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return Array.from(range.getClientRects());
  };

  const areJoined = (left, right) => {
    const end = letterBoxes(left).pop();
    const [start] = letterBoxes(right);
    return Boolean(end && start) && Math.abs(start.left - end.right) < 1 && start.top < end.bottom && end.top < start.bottom;
  };

  // Se a palavra ou o número de el continua num texto colado nele: o "ana" em destaque de "Juliana" é um pedaço dela, e não
  // alguém chamado Ana. Já os botões 1, 2 e 3 lado a lado não formam o número 123.
  const isExcerpt = (el) => {
    if (el.matches(interactiveSelector)) return false;
    const texts = document.createTreeWalker(el.getRootNode(), NodeFilter.SHOW_TEXT, ({ data }) => (data ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP));
    const textBeside = (node, step) => {
      texts.currentNode = node;
      return texts[step]();
    };
    let last = el;
    while (last.lastChild) last = last.lastChild;
    const own = el.textContent;
    const before = textBeside(el, "previousNode");
    const after = textBeside(last, "nextNode");
    const startsBefore = before && partedAt(own[0], before.data.at(-1), before.data.at(-2)) && areJoined(before, el);
    return Boolean(startsBefore || (after && partedAt(own.at(-1), after.data[0], after.data[1]) && areJoined(el, after)));
  };

  // Guarda em found os menores elementos à vista que mostram o texto todo, com o nível de cada um (ver matchLevel): o meio de
  // um maior cairia em outra coisa dentro dele. Diz se o texto está neste ramo. outerLevel é o nível do elemento em volta.
  const collectWithText = (el, wanted, found, outerLevel = 3) => {
    if (!isRendered(el)) return false;
    const content = shownText(el);
    if (!content.includes(wanted)) return false;
    const ownLevel = matchLevel(content, wanted);
    const level = ownLevel > outerLevel && isExcerpt(el) ? outerLevel : ownLevel;
    // As opções de um select fechado não estão na página: um clique não chega a elas.
    if (el instanceof HTMLSelectElement && el.size <= 1 && !el.multiple) return true;
    let isInside = false;
    for (const child of el.children) isInside = collectWithText(child, wanted, found, level) || isInside;
    const isBackground = el === document.body || el === document.documentElement || (el instanceof SVGElement && !el.closest("text"));
    if (isInside || isBackground || !level || !hasBox(el)) return isInside;
    const caption = found.get(el);
    if (!caption || level >= caption.level) found.set(el, { content, level });
    return true;
  };

  // O nome que um leitor de tela diria, para quem não mostra texto, como um botão só com ícone. Num controle com texto vale
  // também o aria-label: "Fechar" num "×".
  const captionMatching = (el, wanted) => {
    const label = fold(el.getAttribute("aria-label"));
    const others = [el.getAttribute("title"), el.getAttribute("alt"), el instanceof HTMLInputElement && /^(submit|button|reset)$/.test(el.type) && el.value];
    const caption = [label, ...others.map(fold)].find((value) => matchLevel(value, wanted));
    if (!caption || el.matches(frameSelector)) return "";
    const isNamedControl = caption === label && el.matches(clickableSelector);
    return isNamedControl || !shownText(el) ? caption : "";
  };

  const elementsWithText = ({ text, index, mayWait }) => {
    const wanted = fold(text);
    if (!wanted) return [];
    const found = new Map();
    for (const root of searchRoots()) {
      for (const el of root.querySelectorAll(captionedSelector)) {
        const caption = captionMatching(el, wanted);
        if (caption && hasBox(el)) found.set(el, { content: caption, level: matchLevel(caption, wanted) });
      }
      for (const el of root.children) collectWithText(el, wanted, found);
    }
    const ranked = Array.from(found, ([el, { content, level }]) => {
      const rect = el.getBoundingClientRect();
      return {
        el,
        level,
        isSeen: isSeen(el) ? 1 : 0,
        interactive: closestAround(el, interactiveSelector) ? 1 : 0,
        inViewport: rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth ? 1 : 0,
        hasOwnText: shownText(el) === content ? 1 : 0,
        area: rect.width * rect.height
      };
    });
    const [first] = ranked.sort((a, b) => (
      (b.level - a.level) || (b.isSeen - a.isSeen) || (b.interactive - a.interactive) || (b.inViewport - a.inViewport)
      || (b.hasOwnText - a.hasOwnText) || (a.area - b.area)
    ));
    // Um pedaço de palavra só serve se nada melhor aparecer: "OK" também está em "cookies".
    if (!first || (first.level === 1 && mayWait)) return [];
    // Quem pede um índice conta com uma ordem que não muda conforme o que está coberto.
    if (Number.isInteger(index)) return ranked.map((item) => item.el);
    const isBest = (item) => ["level", "isSeen", "interactive"].every((key) => item[key] === first[key]);
    return reachableFirst(ranked.filter(isBest).map((item) => item.el), (el) => found.get(el).content);
  };

  // Os elementos de nome mais próximo do pedido, a partir do nível dado (ver matchLevel).
  const named = (elements, wanted, namesOf, minLevel = 1) => {
    const name = fold(wanted);
    const levels = elements.map((el) => Math.max(...namesOf(el).map((value) => matchLevel(fold(value), name))));
    const best = Math.max(0, ...levels);
    return best >= minLevel ? elements.filter((el, position) => levels[position] === best) : [];
  };

  // O rótulo de uma lista, sem as opções quando ela está dentro dele.
  const listLabel = (el) => {
    const item = el.closest(".ant-form-item");
    const [label = item && item.querySelector("label")] = el.labels || [];
    if (!label) return "";
    const copy = label.cloneNode(true);
    for (const list of copy.querySelectorAll("select")) list.remove();
    return copy.textContent;
  };

  // As listas nativas e as do Ant Design.
  const listsNamed = (name) => {
    const lists = searchRoots().flatMap((root) => Array.from(root.querySelectorAll("select, .ant-select"))).filter(isVisible);
    return named(lists, name, (el) => {
      const field = el.matches("select") ? el : el.querySelector("input");
      const placeholder = el.querySelector(".ant-select-selection-placeholder");
      return [...(field ? [field.id, field.name, field.getAttribute("aria-label")] : []), placeholder && placeholder.textContent, listLabel(el)];
    });
  };

  const openOptions = () => Array.from(document.querySelectorAll(optionSelector)).filter(isVisible);

  const optionName = (el) => clean(el.textContent);

  const optionsNamed = (name) => named(openOptions(), name, (el) => [optionName(el)]);

  // Depois de rolar, as opções novas demoram um instante para entrar, e a parte visível da lista fica com um vão.
  const isDrawn = (list, row) => {
    const { top, bottom } = list.getBoundingClientRect();
    const rects = Array.from(row.parentElement.children, (el) => el.getBoundingClientRect());
    return [top + 2, bottom - 2].every((y) => rects.some((rect) => rect.top <= y && rect.bottom >= y));
  };

  // Uma lista virtual só tem no documento as opções à vista. Uma passada da procura pelo nome exato, de cima a baixo;
  // sem ele, ela termina no trecho do nome mais próximo do pedido. Devolve null quando não há mais o que rolar.
  const scanOptions = (matches, { option, mayWait, scan = { passes: 0, names: [], level: 0, top: 0 } }) => {
    const options = openOptions();
    const row = options.find((el) => el.closest(virtualListSelector));
    const list = row && row.closest(virtualListSelector);
    const level = matches.length ? matchLevel(fold(optionName(matches[0])), fold(option)) : 0;
    if (!list || list.scrollHeight <= list.clientHeight + 1 || level === 3) return null;
    if (mayWait && !isDrawn(list, row)) return { settling: true };
    if (scan.isDone) return null;
    const next = (state) => ({ settling: true, hasAdvanced: true, state: { scan: { ...scan, ...state, passes: scan.passes + 1 } } });
    // A lista abre na opção já escolhida; a procura começa do alto.
    if (!scan.passes) {
      list.scrollTop = 0;
      return next();
    }
    const names = Array.from(new Set([...scan.names, ...options.map(optionName)]));
    const best = level > scan.level ? { level, top: list.scrollTop } : { level: scan.level, top: scan.top };
    const isDone = scan.passes >= maxScanPasses || list.scrollTop + list.clientHeight >= list.scrollHeight - 1;
    list.scrollTop = isDone ? best.top : list.scrollTop + list.clientHeight;
    return next({ names, ...best, isDone });
  };

  const optionNotFound = ({ scan }) => {
    const names = scan ? scan.names : openOptions().map(optionName);
    const hint = "a lista tem mais opções; acrescente search para filtrar";
    return { error: "option-not-found", availableOptions: names.slice(0, maxOptionNames), ...(names.length > maxOptionNames ? { hint } : {}) };
  };

  const candidatesFor = (spec) => {
    if (spec.ref) return [byRef(spec.ref)].filter(Boolean);
    const selected = spec.selector ? Array.from(document.querySelectorAll(spec.selector)).filter(isVisible) : [];
    if (selected.length) return selected;
    if (spec.selectField) return twinsOfFirst(listsNamed(spec.selectField), listLabel);
    if (spec.option) return reachableFirst(optionsNamed(spec.option), optionName);
    return spec.text && !spec.selector ? elementsWithText(spec) : [];
  };

  const nativeOptionHint = "é opção de uma lista nativa: use select, com o nome da lista, ou fill, com o ref_N dela";

  const elementNotFound = ({ text }) => {
    const isNativeOption = Boolean(text) && Array.from(document.querySelectorAll("option")).some((el) => matchLevel(fold(el.text), fold(text)) > 1);
    return { error: "element-not-found", ...(isNativeOption ? { hint: nativeOptionHint } : {}) };
  };

  // Uma passada da busca, como em aim.
  const locate = ({ withClick, label, key, ...spec }) => {
    const matches = candidatesFor(spec);
    const scanning = spec.option ? scanOptions(matches, spec) : null;
    if (scanning) return scanning;
    if (!matches.length && spec.ref) return { error: "ref-not-found" };
    if (!matches.length && spec.mayWait) return { settling: true };
    if (!matches.length) return spec.option ? optionNotFound(spec) : elementNotFound(spec);
    const idx = Number.isInteger(spec.index) && spec.index >= 0 && spec.index < matches.length ? spec.index : 0;
    const aimed = aimAtFirst(spec.selectField ? matches : [matches[idx]], spec, (item) => withClick && isDisabled(item));
    if (aimed.settling) return aimed;
    const { el, blocked, point: free } = aimed;
    const { width, height } = el.getBoundingClientRect();
    if (!free && (width <= 0 || height <= 0)) {
      return { error: "element-not-visible", ...(el.matches("option") ? { hint: nativeOptionHint } : {}) };
    }
    const name = nameOf(el);
    if (blocked) return { error: "element-disabled", text: name };
    const point = free || ownLinkPoint(el);
    if (!point) {
      const center = visibleCenter(el);
      const blocker = describeTop(center);
      moveCursor(center.x, center.y, { withClick: false, label: "Bloqueado · " + (blocker.text || name || el.tagName.toLowerCase()), tone: "warn" });
      if (!clickReceiver(el)) return { error: "element-disabled", text: name, ...center };
      return { error: "element-obscured", obscuredBy: blocker.description, text: name, ...center };
    }
    register(el, key);
    targetIdentity = identityOf(controlAround(el) || el);
    const cursor = moveCursor(point.x, point.y, { withClick, label: [label, name].filter(Boolean).join(" · ") });
    return {
      ok: true,
      ...point,
      text: name,
      tag: el.tagName.toLowerCase(),
      idx,
      ...cursor,
      ...siteAt(point),
      ...(free ? {} : { obscuredBy: describeTop(point).description })
    };
  };

  // O ponteiro já está no ponto, e a página pode ter reagido a ele: aberto algo por cima do alvo ou trocado o que havia ali.
  const checkPoint = (x, y) => {
    if (!elementByRef.has("target")) return { error: "page-navigated" };
    const el = byRef("target");
    const top = hitChain(x, y).pop();
    // Um alvo que a página redesenhou é outro elemento, de mesmo nome e no mesmo lugar.
    const isRedrawn = !el && Boolean(top && targetIdentity) && identityOf(controlAround(top) || top) === targetIdentity;
    const isOnTarget = isRedrawn || el === document.documentElement || (Boolean(el) && isUnderPoint(el, x, y));
    return { isOnTarget, obscuredBy: describeTop({ x, y }).description, ...siteOf(top) };
  };

  // Sem CDP, dispara no elemento que está no ponto, como um clique real; se a página mudou, no próprio alvo.
  const syntheticClick = (x, y, { button, clickCount }) => {
    if (!elementByRef.has("target")) return { error: "page-navigated" };
    const target = byRef("target");
    const isWholePage = target === document.documentElement;
    const pageChanged = target && !isWholePage && !isUnderPoint(target, x, y);
    const el = pageChanged ? target : hitChain(x, y).pop();
    if (!el) return { error: "click-failed" };
    const clickable = el.closest(clickableSelector) || el;
    const isRight = button === "right";
    const at = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: isRight ? 2 : 0 };
    const pointer = { ...at, pointerType: "mouse", isPrimary: true };
    if (clickable.focus) clickable.focus();
    clickable.dispatchEvent(new PointerEvent("pointerdown", pointer));
    clickable.dispatchEvent(new MouseEvent("mousedown", at));
    clickable.dispatchEvent(new PointerEvent("pointerup", pointer));
    clickable.dispatchEvent(new MouseEvent("mouseup", at));
    if (isRight) {
      clickable.dispatchEvent(new MouseEvent("contextmenu", at));
      return { ok: true };
    }
    // Um elemento de SVG não tem o método click.
    if (clickable.click) clickable.click();
    else clickable.dispatchEvent(new MouseEvent("click", at));
    if (clickCount === 2) clickable.dispatchEvent(new MouseEvent("dblclick", at));
    return { ok: true };
  };

  const syntheticKey = (selector, key) => {
    if (!elementByRef.has("target")) return { error: "page-navigated" };
    const el = (selector && document.querySelector(selector)) || focusedElement();
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }));
    return { ok: true, cdp: false, key };
  };

  const focusedElement = () => {
    let active = document.activeElement || document.documentElement;
    while (rootOf(active) && rootOf(active).activeElement) active = rootOf(active).activeElement;
    return active;
  };

  const focusedSite = () => siteOf(focusedElement());

  const isEditable = (el) => Boolean(el) && (el.isContentEditable || el.matches("input, textarea"));

  // Aceita o que o teclado escreve. Iframe e componente fechado não mostram o que há dentro; o texto vai para eles como de um teclado.
  const acceptsText = (el) => {
    if (el.matches(":read-write:not(:disabled)")) return !el.matches(pickedNotTyped);
    return Boolean(el.editContext) || el.matches(frameSelector) || isClosedComponent(el);
  };

  // Do campo que vai receber o texto: em que site está, se a extensão precisa conferir o que há dentro dele e quanto cabe.
  const describeField = (field) => ({
    ...siteOf(field),
    ...(isClosedComponent(field) ? { isClosed: true } : {}),
    ...(field.maxLength > 0 ? { maxLength: field.maxLength } : {})
  });

  const lockOf = (el) => {
    if (el.matches(":disabled")) return "disabled";
    return el.readOnly && !el.matches(ignoresReadonly) ? "readonly" : "";
  };

  const notEditable = (el) => ({ error: "field-not-editable", ...(lockOf(el) ? { reason: lockOf(el) } : {}) });

  // O campo pedido e os que têm o mesmo placeholder, na ordem da página.
  const fieldsFor = ({ ref, selector, placeholder, mayWait }, isUsable) => {
    if (ref) return [byRef(ref)].filter(Boolean).map(fieldOf).filter(isUsable);
    const selected = selector ? Array.from(document.querySelectorAll(selector)).map(fieldOf) : [];
    if (selected.length) return selected.filter(isUsable).slice(0, 1);
    const inputs = searchRoots().flatMap((root) => Array.from(root.querySelectorAll("input, textarea"))).filter(isUsable);
    return twinsOfFirst(named(inputs, placeholder, (el) => [el.placeholder], mayWait ? 2 : 1), (el) => fold(el.placeholder));
  };

  // Uma passada da busca, como em aim.
  const locateField = (spec) => {
    const fields = fieldsFor(spec, hasBox);
    if (!fields.length) {
      const isHidden = fieldsFor(spec, () => true).length > 0;
      if (spec.ref && !isHidden) return { error: "ref-not-found" };
      if (spec.mayWait) return { settling: true };
      return { error: isHidden ? "element-not-visible" : "field-not-found" };
    }
    const aimed = aimAtFirst(fields, spec, (field) => lockOf(field) === "disabled");
    if (aimed.settling) return aimed;
    const { el, point: free } = aimed;
    const typable = !el.matches(pickedNotTyped);
    // O de texto só de leitura ainda pode se destravar ao receber o foco; focusTarget confere depois do clique.
    if (aimed.blocked || (lockOf(el) && !typable)) return notEditable(el);
    register(el, "target");
    targetIdentity = identityOf(el);
    press = null;
    const point = free || visibleCenter(el);
    const label = ["Digitando", el.placeholder || el.name || el.id].filter(Boolean).join(" · ");
    const { durationMs } = moveCursor(point.x, point.y, { withClick: Boolean(free), label });
    return {
      ok: true,
      ...point,
      tag: el.tagName.toLowerCase(),
      name: el.name || el.id || "",
      durationMs,
      typable,
      ...siteAt(point),
      ...(free ? {} : { obscuredBy: describeTop(point).description })
    };
  };

  // Editores de código e planilhas recebem as teclas num campo que ninguém vê: transparente, sem tamanho ou fora da página.
  const isKeyCatcher = (field) => {
    const { width, height } = field.getBoundingClientRect();
    return !isSeen(field) || Math.min(width, height) <= 2 || isOutOfReach(field);
  };

  // Só libera a digitação se o texto for cair no campo pedido e se ele aceitar texto; o foco pode levar um instante para chegar.
  // Com mayPick, serve também um campo que se troca por outro que não se digita, como um de texto que vira data com o foco.
  const focusTarget = ({ mayWait, mayPick }) => {
    // Sem o registro, a página já é outra: um campo com autofocus nela não é o pedido.
    if (!elementByRef.has("target")) return { error: "page-navigated" };
    const el = byRef("target");
    const wasClicked = Boolean(press && press.onTarget);
    const isInTarget = (field) => Boolean(el) && (appearsInside(el, field) || (field.isContentEditable && appearsInside(field, el)));
    // Depois de um clique no alvo, foco que mudou para outro campo é escolha da página, como numa busca que abre em cima.
    const wasChosenByPage = (field) => wasClicked && isEditable(field) && field !== press.focused;
    // O campo que capta as teclas de um editor pode já estar em foco desde a vez anterior.
    const isCatcher = (field) => wasClicked && isEditable(field) && isKeyCatcher(field);
    const isExpected = (field) => isInTarget(field) || wasChosenByPage(field) || isCatcher(field);
    if (el && !isExpected(focusedElement())) el.focus();
    const field = focusedElement();
    const isRight = isExpected(field);
    if (isRight && acceptsText(field)) {
      typedFields = [new WeakRef(field)];
      return { ok: true, ...describeField(field) };
    }
    if (mayPick && isRight && field === el && el.matches(pickedNotTyped) && !lockOf(el)) return { ok: true, isPicked: true, ...siteOf(el) };
    if (mayWait) return { settling: true };
    if (isRight) return notEditable(field);
    return { error: el ? "field-not-editable" : "field-not-found" };
  };

  // Quantos caracteres ainda cabem no campo em foco; sem limite, null. Quando a caixa de um código dividido enche, a página
  // passa o foco para a seguinte, o que pode levar um instante.
  const roomToType = ({ mayWait }) => {
    const field = focusedElement();
    const { maxLength, selectionStart, selectionEnd } = field;
    const room = maxLength > 0 ? Math.max(0, maxLength - String(field.value ?? "").length + (selectionEnd - selectionStart)) : null;
    const isSameField = typedFields.length > 0 && typedFields.at(-1).deref() === field;
    if (isSameField && room === 0 && mayWait) return { settling: true };
    if (!isSameField && isEditable(field)) typedFields.push(new WeakRef(field));
    return { ok: true, ...describeField(field), room };
  };

  // null quando não dá para saber: num iframe, num campo que saiu da página ou num que só capta teclas.
  const typedValue = () => {
    const fields = typedFields.map((weakRef) => weakRef.deref());
    const isReadable = (field) => Boolean(field && field.isConnected) && isEditable(field) && (field === byRef("target") || !isKeyCatcher(field));
    if (!fields.length || !fields.every(isReadable)) return null;
    if (fields.some((field) => field.type === "password")) return "(hidden)";
    return fields.map((field) => (field.isContentEditable ? field.innerText : field.value)).join("").slice(0, 200);
  };

  const showLabel = (label) => {
    register(document.documentElement, "target");
    document.dispatchEvent(new CustomEvent("ghostab-cursor-label", { bubbles: true, detail: { label } }));
    return focusedSite();
  };

  // Para digitar onde o foco já está. O rótulo só mostra o texto quando dá para ver que o campo não é de senha.
  const useFocusedField = ({ text, mayWait }) => {
    const field = focusedElement();
    if (!acceptsText(field)) return mayWait ? { settling: true } : notEditable(field);
    const isReadable = isEditable(field) && field.type !== "password";
    showLabel("Digitando · " + (isReadable ? text.slice(0, 24) : "•".repeat(Math.min(8, text.length))));
    register(field, "target");
    typedFields = [new WeakRef(field)];
    return { ok: true, ...describeField(field) };
  };

  // A ponta dada por coordenada vira elemento + posição dentro dele: rolar a página muda a coordenada, não o elemento.
  const anchorDrag = (points) => {
    dragOffsets.clear();
    for (const [key, x, y] of points) {
      const el = hitChain(x, y).pop();
      if (!el) {
        dragOffsets.set(key, { fixed: { x: Math.round(x), y: Math.round(y) } });
        continue;
      }
      const rect = el.getBoundingClientRect();
      register(el, key);
      dragOffsets.set(key, { x: x - rect.left, y: y - rect.top });
    }
    return true;
  };

  const isPlaced = (key) => elementByRef.has(key) || dragOffsets.has(key);

  const dragPoint = (key) => {
    const offset = dragOffsets.get(key);
    if (offset && offset.fixed) return offset.fixed;
    const el = byRef(key);
    if (!el) return null;
    if (!offset) return clickablePoint(el) || ownLinkPoint(el);
    const rect = el.getBoundingClientRect();
    const x = Math.round(rect.left + offset.x);
    const y = Math.round(rect.top + offset.y);
    return isInViewport(x, y) && hitsTarget(el, x, y) ? { x, y } : null;
  };

  // As duas pontas precisam estar livres na tela ao mesmo tempo; tenta algumas rolagens até conseguir.
  const placeDrag = (originKey, destinationKey) => {
    if (![originKey, destinationKey].every(isPlaced)) return { error: "page-navigated" };
    const scroll = (key, block) => {
      const el = byRef(key);
      if (el) scrollTo(el, block);
    };
    const arrangements = [
      () => {},
      () => { scroll(originKey, "nearest"); scroll(destinationKey, "nearest"); },
      () => { scroll(originKey, "center"); scroll(destinationKey, "nearest"); },
      () => { scroll(destinationKey, "center"); scroll(originKey, "nearest"); }
    ];
    for (const arrange of arrangements) {
      arrange();
      const origin = dragPoint(originKey);
      const destination = dragPoint(destinationKey);
      if (origin && destination) return { ok: true, origin: { ...origin, ...siteAt(origin) }, destination: { ...destination, ...siteAt(destination) } };
    }
    return { error: "drag-targets-not-visible-together" };
  };

  const syntheticDrag = (from, to) => {
    if (!isPlaced("drag_origin")) return { error: "page-navigated" };
    const source = hitChain(from.x, from.y).pop();
    const target = hitChain(to.x, to.y).pop() || source;
    if (!source) return { error: "drag-failed" };
    const at = ({ x, y }) => ({ bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y });
    source.dispatchEvent(new MouseEvent("mousedown", at(from)));
    document.dispatchEvent(new MouseEvent("mousemove", at(to)));
    target.dispatchEvent(new MouseEvent("mouseup", at(to)));
    return { ok: true };
  };

  const moveBy = (box, dx, dy) => {
    const { scrollLeft, scrollTop } = box;
    box.scrollBy({ left: dx, top: dy, behavior: "instant" });
    return box.scrollLeft !== scrollLeft || box.scrollTop !== scrollTop;
  };

  // De dentro para fora, como a roda do mouse: rola o primeiro que ainda tem para onde ir; por último, a página.
  const scrollAround = (el, dx, dy) => {
    for (let box = el; box; box = flatParent(box)) {
      if (box.nodeType !== Node.ELEMENT_NODE) continue;
      const { overflowX, overflowY } = window.getComputedStyle(box);
      if (/auto|scroll/.test(dy ? overflowY : overflowX) && moveBy(box, dx, dy)) return true;
    }
    return moveBy(document.scrollingElement || document.documentElement, dx, dy);
  };

  // offset rola a partir do ref, do ponto dado ou do meio da tela; sem ele, vai até o ref ou à posição pedida em selector.
  const scroll = ({ ref, selector, offset, arrow, point, x, y, deltaY }) => {
    const el = ref ? byRef(ref) : null;
    if (ref && !el) return { error: "ref-not-found" };
    const outcome = (scrolled) => ({ ok: true, scrolled, scrollX: window.scrollX, scrollY: window.scrollY });
    if (offset) {
      const [centerX, centerY] = point || [window.innerWidth / 2, window.innerHeight / 2];
      moveCursor(centerX, centerY, { withClick: false, label: "Rolando " + arrow });
      return outcome(scrollAround(el || hitChain(centerX, centerY).pop(), ...offset));
    }
    if (el) {
      const before = el.getBoundingClientRect();
      scrollTo(el, "center");
      const after = el.getBoundingClientRect();
      const name = nameOf(el).slice(0, 30);
      moveCursor(after.left + after.width / 2, after.top + after.height / 2, { withClick: false, label: name ? "Rolando até · " + name : "Rolando até o elemento" });
      return outcome(before.top !== after.top || before.left !== after.left);
    }
    const box = selector ? document.querySelector(selector) : document.scrollingElement || document.documentElement;
    if (!box) return { error: "container-not-found" };
    return outcome(deltaY ? moveBy(box, 0, deltaY) : moveBy(box, (Number(x) || 0) - box.scrollLeft, (Number(y) || 0) - box.scrollTop));
  };

  // O innerText não entra nos componentes; o texto deles vem depois do que está em volta.
  const fullText = (root) => {
    if (!root) return "";
    const [, ...inner] = searchRoots(root);
    return [textOf(root), ...inner.map(textInRoot)].filter((text) => text.trim()).join("\n\n");
  };

  const mainText = (limit) => {
    const maxItems = Number(limit) || 50000;
    const articles = document.querySelectorAll("article");
    const main = document.querySelector("main, [role='main']") || (articles.length === 1 ? articles[0] : null);
    // Um modal costuma ficar no fim da página, fora do conteúdo principal.
    const dialogs = Array.from(document.querySelectorAll(dialogSelector)).filter((el) => (
      main && isVisible(el) && !main.contains(el) && !el.contains(main) && !(el.parentElement && el.parentElement.closest(dialogSelector))
    ));
    const text = [main, ...dialogs].map(fullText).filter(Boolean).join("\n\n") || fullText(document.body);
    return {
      url: location.href,
      title: document.title,
      truncated: text.length > maxItems,
      text: text.slice(0, maxItems)
    };
  };

  // O que o comando wait espera: o seletor ou o texto, igual ao da página ou em palavras inteiras com outras maiúsculas e acentos.
  const isPresent = ({ text, selector }) => {
    if (selector && document.querySelector(selector)) return true;
    const isIn = (shown) => clean(shown).includes(clean(text)) || matchLevel(fold(shown), fold(text)) > 1;
    return Boolean(clean(text)) && searchRoots().some((root) => isIn(textInRoot(root)));
  };

  const writeValue = (el, text) => {
    const prototype = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(el, text);
  };

  // Um campo de data, hora, cor ou número descarta sem avisar o que não está no formato dele.
  const isDiscarded = (el, text) => {
    if (!text || !valueFormats[el.type]) return false;
    const trial = el.cloneNode();
    writeValue(trial, text);
    return el.type === "color" ? trial.value !== text.toLowerCase() : !trial.value;
  };

  const setValue = (ref, value) => {
    const given = byRef(ref);
    if (!given) return { error: "ref-not-found" };
    const el = fieldOf(given);
    // Alguns campos só se destravam ao receber o foco.
    if (lockOf(el) === "readonly") el.focus();
    if (lockOf(el)) return notEditable(el);
    const tag = el.tagName.toLowerCase();
    const notifyChange = () => {
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    };
    if (tag === "input" && (el.type === "checkbox" || el.type === "radio")) {
      const word = fold(value ?? "");
      const isKnown = checkedWords.includes(word) || uncheckedWords.includes(word);
      if (!isKnown) return { error: "invalid-value", type: el.type, hint: "use true ou false" };
      if (el.checked !== checkedWords.includes(word)) el.click();
      return { ok: true, type: el.type, checked: el.checked };
    }
    if (tag === "select") {
      const selectOptions = Array.from(el.options);
      const wanted = String(value ?? "");
      // O nome exato vem primeiro: sem acento nem maiúscula, "Avô" cairia em "Avó".
      const option = selectOptions.find((item) => optionName(item) === clean(wanted))
        || selectOptions.find((item) => fold(item.textContent) === fold(wanted))
        || selectOptions.find((item) => item.value === wanted);
      if (!option) return { error: "option-not-found", availableOptions: selectOptions.slice(0, maxOptionNames).map(optionName) };
      if (option.matches(":disabled")) return { error: "element-disabled", text: optionName(option) };
      el.selectedIndex = option.index;
      notifyChange();
      return { ok: true, type: "select", value: el.value, option: optionName(option) };
    }
    if (tag === "input" && el.type === "file") return { error: "field-not-supported", tag, hint: "use upload" };
    if (tag === "input" || tag === "textarea") {
      const text = String(value ?? "");
      if (isDiscarded(el, text)) return { error: "invalid-value", type: el.type, hint: "use o formato " + valueFormats[el.type] };
      el.focus();
      writeValue(el, text);
      notifyChange();
      return { ok: true, type: el.type || tag, value: el.type === "password" ? "(hidden)" : el.value };
    }
    if (el.isContentEditable) {
      el.focus();
      el.textContent = String(value ?? "");
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return { ok: true, type: "contenteditable" };
    }
    return { error: "field-not-supported", tag };
  };

  const fillTarget = (value) => {
    if (!elementByRef.has("target")) return { error: "page-navigated" };
    return byRef("target") ? setValue("target", value) : { error: "field-not-found" };
  };

  const appendText = (text) => {
    const el = byRef("target");
    if (el && !isEditable(el)) return { error: "field-not-editable" };
    return fillTarget((el ? String(el.isContentEditable ? el.textContent : el.value) : "") + text);
  };

  // No momento do clique: se ele caiu no alvo e quem tinha o foco. Logo depois a página pode ter trocado os dois.
  window.addEventListener("pointerdown", (event) => {
    const target = byRef("target");
    press = { onTarget: Boolean(target) && receivesClickOn(target, event.composedPath()[0]), focused: focusedElement() };
  }, true);

  window.__ghostabPage = {
    version: 5,
    register,
    byRef,
    moveCursor,
    pointAt,
    checkPoint,
    locate,
    syntheticClick,
    syntheticKey,
    locateField,
    focusTarget,
    roomToType,
    typedValue,
    showLabel,
    focusedSite,
    useFocusedField,
    fillTarget,
    appendText,
    anchorDrag,
    placeDrag,
    syntheticDrag,
    scroll,
    mainText,
    isPresent,
    setValue
  };
}
