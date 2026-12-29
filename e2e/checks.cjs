// Cada checagem começa numa página recém-carregada e devolve "" quando passa ou o texto do problema.
const fs = require("node:fs");
const path = require("node:path");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const show = (value) => JSON.stringify(value);
const groupName = "Ghostab · e2e";

const checks = [];
const check = (name, page, run) => checks.push({ name, page, run });

check("fill substitui o valor existente e ignora campo escondido", "/", async ({ cli, js, tab }) => {
  const filled = await cli("fill", "Nome", "Maria", tab);
  const values = await js("[document.getElementById('name').value, document.getElementById('hidden-name').value]");
  return show(values) === '["Maria",""]' && filled.value === "Maria" ? "" : show([values, filled]);
});

check("fill sem CDP também ignora campo escondido", "/", async ({ json, js, tab }) => {
  await json({ action: "fill", placeholder: "Nome", value: "Ana", tabId: tab, cdp: false });
  const values = await js("[document.getElementById('name').value, document.getElementById('hidden-name').value]");
  return show(values) === '["Ana",""]' ? "" : show(values);
});

check("fill em campo coberto não apaga o campo que estava em foco", "/covered", async ({ cli, js, tab }) => {
  await js("document.getElementById('other').focus(), 1");
  const filled = await cli("fill", "Coberto", "novo", tab);
  const values = await js("[document.getElementById('other').value, document.getElementById('under').value]");
  return show(values) === '["manter","novo"]' && /veil/.test(filled.obscuredBy) ? "" : show([values, filled]);
});

check("fill em campo desabilitado falha sem tocar em outro campo", "/covered", async ({ cli, js, tab }) => {
  await js("document.getElementById('other').focus(), 1");
  const filled = await cli("fill", "Travado", "novo", tab);
  const values = await js("[document.getElementById('other').value, document.getElementById('off').value]");
  return show(values) === '["manter","fixo"]' && filled.error === "field-not-editable" ? "" : show([values, filled]);
});

check("fill acerta o campo certo enquanto o formulário desliza", "/forms", async ({ json, js, tab }) => {
  const steps = [{ action: "click", text: "Abrir folha" }, { action: "wait", ms: 30 }, { action: "fill", placeholder: "Telefone", value: "NOVO" }];
  const batch = await json({ action: "batch", tabId: tab, steps });
  const changed = await js("Array.from(document.querySelectorAll('#sheet input')).filter((el) => el.value !== 'velho-' + el.placeholder).map((el) => el.placeholder + '=' + el.value)");
  return show(changed) === '["Telefone=NOVO"]' && batch.ok ? "" : show([changed, batch]);
});

check("texto não vai para o campo em foco quando o alvo cancela o clique", "/forms", async ({ cli, json, js, tab }) => {
  await js("document.getElementById('keep').focus(), 1");
  const filled = await cli("fill", "Cancela o clique", "novo", tab);
  await js("document.getElementById('keep').focus(), 1");
  const typed = await json({ action: "type", selector: "#inert", text: "perdido", tabId: tab });
  const values = await js("['keep', 'cancels'].map((id) => document.getElementById(id).value)");
  return show(values) === '["manter","novo"]' && filled.ok && typed.error === "field-not-editable" ? "" : show([values, filled, typed]);
});

check("fill recusa campo travado e aceita o que destrava ao receber foco", "/forms", async ({ cli, json, js, tab }) => {
  const locked = await json({ action: "fill", selector: "#locked", value: "b", tabId: tab });
  const fixed = await cli("fill", "Somente leitura", "novo", tab);
  const guarded = await cli("fill", "Sem autofill", "novo", tab);
  const values = await js("['locked', 'fixed', 'guarded'].map((id) => document.getElementById(id).value)");
  const passed = show(values) === '["a","fixo","novo"]' && locked.reason === "disabled" && fixed.reason === "readonly" && guarded.ok;
  return passed ? "" : show([values, locked, fixed, guarded]);
});

check("fill troca todo o conteúdo de um editor rico", "/forms", async ({ json, js, tab }) => {
  const filled = await json({ action: "fill", selector: "#rich", value: "novo", tabId: tab });
  const text = await js("document.getElementById('rich').innerText.trim()");
  return text === "novo" && filled.ok ? "" : show([text, filled]);
});

check("fill em campo de etiquetas não apaga a etiqueta anterior", "/forms", async ({ cli, js, tab }) => {
  const read = "[document.querySelectorAll('#chips b').length, document.getElementById('tags').value]";
  await cli("fill", "Etiquetas", "", tab);
  const untouched = await js(read);
  await cli("fill", "Etiquetas", "tres", tab);
  const typed = await js(read);
  await cli("fill", "Etiquetas", "", tab);
  const seen = [untouched, typed, await js(read)];
  return show(seen) === '[[2,""],[2,"tres"],[2,""]]' ? "" : show(seen);
});

check("fill devolve o valor do campo mesmo quando a página avança o foco", "/forms", async ({ cli, js, tab }) => {
  const digit = await cli("fill", "Digito", "7", tab);
  const search = await cli("fill", "Abre busca", "termo", tab);
  const values = await js("['digit', 'next-digit', 'opener', 'searcher'].map((id) => document.getElementById(id).value)");
  return show(values) === '["7","","","termo"]' && digit.value === "7" && search.value === "termo" ? "" : show([values, digit, search]);
});

check("type sem campo em foco avisa em vez de digitar no vazio", "/", async ({ cli, tab }) => {
  const typed = await cli("type", "perdido", tab);
  return typed.error === "field-not-editable" ? "" : show(typed);
});

check("rótulo não mostra senha digitada em web component", "/secret", async ({ cli, js, tab }) => {
  const field = "document.querySelector('x-login').shadowRoot.querySelector('input')";
  await js(field + ".focus(), 1");
  await cli("type", "S3nha-Secreta", tab);
  const seen = await js("[" + field + ".value, window.labels.join()]");
  return seen[0] === "S3nha-Secreta" && seen[1] && !/S3nha/.test(seen[1]) ? "" : show(seen);
});

check("fill em data e select grava o valor direto", "/panel", async ({ json, js, tab }) => {
  const day = await json({ action: "fill", selector: "#day", value: "2026-12-21", tabId: tab });
  const city = await json({ action: "fill", selector: "#city", value: "Recife", tabId: tab });
  const missing = await json({ action: "fill", selector: "#city", value: "Natal", tabId: tab });
  const values = await js("[document.getElementById('day').value, document.getElementById('city').value]");
  const passed = show(values) === '["2026-12-21","rec"]' && day.ok && city.ok && !missing.ok && missing.error === "option-not-found";
  return passed ? "" : show([values, day, city, missing]);
});

check("type repetido em editor que digita num campo escondido", "/panel", async ({ json, js, tab }) => {
  await json({ action: "type", selector: "#editor", text: "um ", tabId: tab });
  const second = await json({ action: "type", selector: "#editor", text: "dois", tabId: tab });
  const value = await js("document.getElementById('capture').value");
  return value === "um dois" ? "" : show([value, second]);
});

check("type escreve em cada célula de uma planilha de campo único", "/sheet", async ({ json, js, tab }) => {
  const typed = [];
  for (const [selector, text] of [["#a1", "um"], ["#b1", "dois"]]) typed.push(await json({ action: "type", selector, text, tabId: tab }));
  const cells = await js("['a1','b1'].map((id) => document.getElementById(id).textContent)");
  return show(cells) === '["um","dois"]' ? "" : show([cells, typed]);
});

check("código dividido em caixas recebe um dígito em cada uma", "/special-fields", async ({ json, js, tab }) => {
  const typed = await json({ action: "type", selector: ".digit", text: "123456", tabId: tab });
  const digits = await js("Array.from(document.querySelectorAll('#code input'), (field) => field.value).join()");
  return digits === "1,2,3,4,5,6," ? "" : show([digits, typed]);
});

check("código em caixas de vários dígitos, com foco que demora ou começado pela metade", "/limits", async ({ json, js, tab }) => {
  const read = (id) => js("Array.from(document.querySelectorAll('#" + id + " input'), (field) => field.value).join()");
  const filled = [
    await json({ action: "fill", selector: ".card", value: "11112222333344445", tabId: tab }),
    await json({ action: "fill", selector: ".slow", value: "123456", tabId: tab })
  ];
  const whole = [await read("cards"), await read("slow"), ...filled.map((answer) => answer.value)];
  await js("document.querySelectorAll('.card').forEach((field, index) => { field.value = index ? '' : '12'; }), document.querySelector('.card').focus(), 1");
  await json({ action: "type", text: "3456", tabId: tab });
  const passed = show(whole) === '["1111,2222,3333,4444","1,2,3,4,5,6","1111222233334444","123456"]' && (await read("cards")) === "1234,56,,";
  return passed ? "" : show([whole, await read("cards"), filled]);
});

check("texto maior que o campo entra cortado e sem demora", "/limits", async ({ cli, js, tab }) => {
  const startedAt = Date.now();
  const filled = await cli("fill", "Resumo", "a" + "😀".repeat(300), tab);
  const tookMs = Date.now() - startedAt;
  const value = await js("document.getElementById('summary').value");
  return filled.ok && value.length >= 499 && !value.includes("\uFFFD") && tookMs < 5000 ? "" : show([value.length, value.slice(-3), tookMs, filled.error]);
});

check("fill e type recusam componente que não recebe texto", "/special-fields", async ({ cli, tab }) => {
  const field = await cli("find", "Estado", tab);
  const errors = [await cli("fill", field.items[0].ref, "Bahia", tab), await cli("type", "Bahia", tab)].map((answer) => answer.error);
  return errors.every((error) => error === "field-not-editable") ? "" : show(errors);
});

check("fill avisa quem só ouve o teclado e acerta o campo que vira data", "/special-fields", async ({ cli, js, tab }) => {
  const filled = [await cli("fill", "Filtrar", "ana", tab), await cli("fill", "Nascimento", "2026-12-31", tab)];
  const seen = await js("[window.filtered, document.getElementById('birth').value]");
  return show(seen) === '["ana","2026-12-31"]' ? "" : show([seen, filled]);
});

check("valor que o campo não aceita dá erro e sim mantém a caixa marcada", "/special-fields", async ({ cli, json, js, tab }) => {
  const refused = await json({ action: "fill", selector: "#day", value: "31/12/2026", tabId: tab });
  const news = await cli("find", "Novidades", tab);
  const kept = await cli("form-input", news.items.find((item) => item.role === "checkbox").ref, "sim", tab);
  const seen = await js("[document.getElementById('day').value, document.getElementById('news').checked]");
  return refused.error && show(seen) === '["2026-01-05",true]' ? "" : show([seen, refused, kept]);
});

check("type segue o foco para dentro de um componente fechado", "/closed-root", async ({ cli, js, tab }) => {
  const [button, field] = await js(`["button", "input"].map((name) => {
    const { left, top, width, height } = window["x-card"].querySelector(name).getBoundingClientRect();
    return Math.round(left + width / 2) + "," + Math.round(top + height / 2);
  })`);
  await cli("click", button, tab);
  const refused = await cli("type", "abc", tab);
  await cli("click", field, tab);
  const typed = await cli("type", " 2", tab);
  const value = await js("window['x-card'].querySelector('input').value");
  return refused.error === "field-not-editable" && value === "velho 2" ? "" : show([value, refused, typed]);
});

check("key com shift escreve o símbolo da tecla", "/", async ({ cli, js, tab }) => {
  await js("document.getElementById('notes').focus(), 1");
  const pressed = await cli("key", "shift+1 shift+a shift+; ? b", tab);
  const value = await js("document.getElementById('notes').value");
  return value === "!A:?b" ? "" : show([value, pressed]);
});

check("close aceita a pergunta de saída de um formulário preenchido", "/two", async ({ cli, base }) => {
  const { tabId } = await cli("open", base + "/unsaved", "--group", "e2e");
  await cli("fill", "Texto", "abc", tabId);
  const closed = await cli("close", tabId);
  const left = (await cli("tabs")).tabs.some((item) => item.id === tabId || item.tabId === tabId);
  return closed.closed && !left ? "" : show([closed, left]);
});

check("key cmd+a / ctrl+a seleciona tudo", "/", async ({ cli, js, tab }) => {
  await js("document.getElementById('name').focus(), document.getElementById('name').value='abc def', document.getElementById('name').setSelectionRange(1,1), 1");
  await cli("key", process.platform === "darwin" ? "cmd+a" : "ctrl+a", tab);
  const size = await js("document.getElementById('name').selectionEnd - document.getElementById('name').selectionStart");
  return size === 7 ? "" : "selecionou " + size + " de 7";
});

check("shift+Enter quebra linha e shift+a digita A", "/", async ({ cli, js, tab }) => {
  await js("document.getElementById('notes').focus(), 1");
  await cli("key", "shift+a shift+Enter 5", tab);
  const value = await js("document.getElementById('notes').value");
  const code = await js("window.keys.slice(-1)[0]");
  return value === "A\n5" && code === "Digit5" ? "" : show({ value, code });
});

check("key com repetição e --tab repete a tecla", "/", async ({ cli, js, tab }) => {
  await cli("key", "ArrowDown", "5", "--tab", tab);
  const count = await js("window.keys.filter((code) => code === 'ArrowDown').length");
  return count === 5 ? "" : count + " de 5";
});

for (const [name, expected] of [
  ["Dentro da sombra", "Dentro da sombra"],
  ["Texto no slot", "Texto no slot"],
  ["Elemento no slot", "Elemento no slot"],
  ["Titulo no cartao", "cartao"]
]) {
  check("clica por ref em web component: " + name, "/shadow", async ({ cli, js, tab }) => {
    const found = await cli("find", name, tab);
    const clicked = await cli("click", found.items[0].ref, tab);
    const hits = await js("window.hits");
    return show(hits) === show([expected]) ? "" : show([hits, clicked, found.items]);
  });
}

check("clica em item escondido pela rolagem de um painel", "/panel", async ({ cli, js, tab }) => {
  const clicked = await cli("click", "Item 8 fim", tab);
  const hits = await js("window.hits");
  return show(hits) === '["Item 8 fim"]' ? "" : show([hits, clicked]);
});

check("clica em alvo que estava embaixo de um cabeçalho fixo", "/panel", async ({ cli, js, tab }) => {
  await js("window.scrollTo(0, document.getElementById('middle').getBoundingClientRect().top - 40), 1");
  const clicked = await cli("click", "No meio", tab);
  const hits = await js("window.hits");
  return show(hits) === '["middle"]' ? "" : show([hits, clicked]);
});

check("clica em texto que ignora o ponteiro dentro de um botão", "/panel", async ({ json, js, tab }) => {
  const clicked = await json({ action: "click", selector: "#icon-button span", tabId: tab });
  const hits = await js("window.hits");
  return show(hits) === '["icon-button"]' ? "" : show([hits, clicked]);
});

check("clica no item repetido que está à vista, não no que a rolagem esconde", "/repeated", async ({ cli, js, tab }) => {
  await js("document.getElementById('list').scrollTop = 300, 1");
  const clicked = await cli("click", "Excluir", tab);
  const hits = await js("window.hits");
  return show(hits) === "[10]" ? "" : show([hits, clicked]);
});

check("clica no botão do modal, não no de mesmo nome atrás dele", "/repeated", async ({ cli, js, tab }) => {
  await js("document.getElementById('veil').style.display = 'block', 1");
  const clicked = await cli("click", "Confirmar", tab);
  const hits = await js("window.hits");
  return show(hits) === '["modal"]' ? "" : show([hits, clicked]);
});

for (const [text, id] of [["Pesquisar", "search"], ["Brilhante", "glow"], ["Item da lista", "entry"], ["ab cd", "wrapped"]]) {
  check("clica em texto escondido, sob ::before ou quebrado em linhas: " + text, "/buttons", async ({ cli, js, tab }) => {
    const clicked = await cli("click", text, tab);
    const hits = await js("window.hits");
    return show(hits) === show([id]) && clicked.ok ? "" : show([hits, clicked]);
  });
}

check("clique recusa botão desabilitado e espera o que vai ser liberado", "/buttons", async ({ cli, js, tab }) => {
  const refused = await cli("click", "Desligado", tab);
  await js("setTimeout(() => { document.getElementById('late').disabled = false; }, 200), 1");
  const waited = await cli("click", "Libera depois", tab);
  const hits = await js("window.hits");
  return refused.error === "element-disabled" && show(hits) === '["late"]' ? "" : show([hits, refused, waited]);
});

check("clique direito sem CDP abre o menu em vez de clicar", "/buttons", async ({ json, js, tab }) => {
  const clicked = await json({ action: "click", text: "Brilhante", button: "right", cdp: false, tabId: tab });
  const seen = await js("[window.menus, window.hits]");
  return show(seen) === "[1,[]]" && clicked.ok ? "" : show([seen, clicked]);
});

// Às vezes a troca de página demora e o clique ainda pega a antiga, o que é certo e não prova nada: tenta de novo.
check("clique sem CDP não acerta a página nova se a aba navegou", "/leaving", async ({ cli, json, tab, base, server }) => {
  server.hits = 0;
  let clicked = {};
  for (let attempt = 0; attempt < 3 && !clicked.error && !server.hits; attempt += 1) {
    if (attempt) await cli("navigate", base + "/leaving", tab);
    clicked = await json({ action: "click", text: "Continuar", cdp: false, waitForCursor: true, tabId: tab });
    await sleep(300);
  }
  return server.hits === 0 && clicked.error === "page-navigated" ? "" : server.hits + " clique(s) " + show(clicked);
});

check("clica no pedido certo, não num parecido que está mais à vista", "/orders", async ({ cli, js, tab }) => {
  // Os pedidos de 70 em diante ficam à vista, e o 7, lá em cima.
  await js("window.scrollTo(0, 3400), 1");
  const clicked = [await cli("click", "Pedido 7", tab), await cli("click", "Pedido 45", tab)];
  const hits = await js("window.hits");
  return show(hits) === "[7,45]" ? "" : show([hits, clicked]);
});

check("clica no alvo, não no controle que está no meio dele", "/inner-controls", async ({ cli, js, tab }) => {
  const album = await cli("find", "Abrir album", tab);
  const clicked = [];
  for (const target of ["Ana", album.items[0].ref, "Li e aceito os Termos de Uso e a Politica"]) clicked.push(await cli("click", target, tab));
  await sleep(300);
  const seen = await js("[location.pathname, window.hits, document.getElementById('accept')?.checked]");
  return show(seen) === '["/inner-controls",["linha","album"],true]' ? "" : show([seen, clicked]);
});

check("clique recusa o que está atrás do véu de carregamento e funciona quando ele sai", "/loading", async ({ cli, js, tab }) => {
  const refused = [await cli("click", "Plano anual", tab), await cli("click", "Assinar", tab)].map((answer) => answer.error);
  await js("document.getElementById('panel').className = '', 1");
  await cli("click", "Plano anual", tab);
  await cli("click", "Assinar", tab);
  const hits = await js("window.hits");
  const passed = refused.every((error) => error === "element-obscured") && show(hits) === '["plano","assinar"]';
  return passed ? "" : show([refused, hits]);
});

check("clica e preenche por ref dentro de um componente fechado", "/closed-root", async ({ cli, js, tab }) => {
  const [button, field] = [await cli("find", "Pagar fechado", tab), await cli("find", "Cartao fechado", tab)];
  const clicked = await cli("click", button.items[0].ref, tab);
  const filled = await cli("fill", field.items[0].ref, "4111", tab);
  const seen = await js("[window.hits, window['x-card'].querySelector('input').value]");
  return show(seen) === '[["pagar"],"4111"]' ? "" : show([seen, clicked, filled]);
});

// As ações tapam a foto inteira; na lista, o item só muda de lugar.
for (const [target, wanted] of [["Foto da praia", ["element-obscured"]], ["Arquivar", [null, "arquivar"]]]) {
  check("clique não aciona o que só aparece quando o ponteiro chega: " + target, "/hover", async ({ cli, js, tab }) => {
    const clicked = await cli("click", target, tab);
    const hits = await js("window.hits");
    return show([clicked.error || null, ...hits]) === show(wanted) ? "" : show([hits, clicked]);
  });
}

check("clique não acerta a tela nova que tomou o lugar da antiga sem navegar", "/spa", async ({ json, js, tab }) => {
  const clicked = await json({ action: "click", text: "Continuar", waitForCursor: true, tabId: tab });
  const hits = await js("window.hits");
  return show(hits) === "[]" && clicked.error ? "" : show([hits, clicked]);
});

check("a dica aberta pelo clique anterior não impede o seguinte", "/tooltip", async ({ cli, js, tab }) => {
  const clicked = [await cli("click", "Duplicar", tab), await cli("click", "Mover", tab)];
  const hits = await js("window.hits");
  return show(hits) === '["duplicar","mover"]' ? "" : show([hits, clicked]);
});

for (const target of ["Proxima", "Encerrar sessao"]) {
  check("clique não responde ok quando o alvo não pode recebê-lo: " + target, "/unavailable", async ({ cli, js, tab }) => {
    const clicked = await cli("click", target, tab);
    const hits = await js("window.hits");
    return clicked.error && show(hits) === "[]" ? "" : show([hits, clicked]);
  });
}

check("ação escondida na borda da linha não clica na linha", "/unavailable", async ({ cli, js, tab }) => {
  const clicked = await cli("click", "Excluir", tab);
  const hits = await js("window.hits");
  return show(hits) === (clicked.ok ? '["excluir"]' : "[]") ? "" : show([hits, clicked]);
});

check("entre dois botões iguais clica no que está habilitado", "/unavailable", async ({ cli, js, tab }) => {
  const clicked = await cli("click", "Salvar dados", tab);
  const hits = await js("window.hits");
  return show(hits) === '["segundo"]' ? "" : show([hits, clicked]);
});

check("clique por coordenada fora da tela dá erro", "/orders", async ({ cli, js, tab }) => {
  const clicked = await cli("click", "50,99999", tab);
  const hits = await js("window.hits");
  return clicked.error === "point-outside-viewport" && show(hits) === "[]" ? "" : show([hits, clicked]);
});

check("clique funciona numa página presa num script de terceiro", "/two", async ({ json, js, tab, base }) => {
  await json({ action: "navigate", url: base + "/blocked-script", waitForLoad: false, tabId: tab });
  await sleep(300);
  const startedAt = Date.now();
  const clicked = await json({ action: "click", text: "Salvar", tabId: tab });
  const elapsed = Date.now() - startedAt;
  const hits = await js("window.hits");
  return clicked.stillLoading && elapsed < 4000 && show(hits) === '["salvar"]' ? "" : elapsed + " ms " + show([hits, clicked]);
});

for (const [name, page] of [["Tampado", "/covered"], ["Coberto na sombra", "/shadow"], ["Tapado por componente", "/shadow"]]) {
  check("recusa clicar em alvo coberto: " + name, page, async ({ cli, js, tab }) => {
    const found = await cli("find", name, tab);
    const clicked = await cli("click", found.items[0].ref, tab);
    const hits = await js("[window.blockedClicks || 0, window.hits || []]");
    return clicked.error === "element-obscured" && show(hits) === "[0,[]]" ? "" : show([clicked, hits]);
  });
}

check("drag aceita ref_N e coordenadas", "/", async ({ cli, js, tab }) => {
  const point = await js("(() => { const r = document.getElementById('dst').getBoundingClientRect(); return Math.round(r.left + 30) + ',' + Math.round(r.top + 30); })()");
  const found = await cli("find", "origem", tab);
  const dragged = await cli("drag", found.items[0].ref, point, tab);
  const seen = await js("[window.dragFrom, window.dragTo].join('>')");
  return seen === "src>dst" ? "" : seen + " " + show(dragged);
});

check("drag rola até as duas pontas caberem na tela", "/rows", async ({ cli, js, tab }) => {
  const dragged = await cli("drag", "Linha 4 fim", "Linha 9 fim", tab);
  const drags = await js("window.drags");
  return show(drags) === '["de row4","para row9"]' ? "" : show([drags, dragged]);
});

check("drag de coordenada para elemento fora da tela", "/rows", async ({ cli, js, tab }) => {
  const found = await cli("find", "Linha 8 fim", tab);
  const dragged = await cli("drag", "40,270", found.items[0].ref, tab);
  const drags = await js("window.drags");
  return show(drags) === '["de row4","para row8"]' ? "" : show([drags, dragged]);
});

check("drag recusa pontas que não cabem juntas", "/rows", async ({ cli, js, tab }) => {
  const dragged = await cli("drag", "Linha 1 fim", "Linha 35 fim", tab);
  const drags = await js("window.drags");
  return dragged.error === "drag-targets-not-visible-together" && drags.length === 0 ? "" : show([drags, dragged]);
});

check("clica no número ao lado de outro, que não forma um número só com ele", "/side-by-side", async ({ cli, js, tab }) => {
  const clicked = [await cli("click", "2", tab), await cli("click", "Pedido 1", tab)];
  const seen = await js("[document.getElementById('pager').innerText, ...window.hits]");
  return show(seen) === '["123","2","Pedido 1"]' ? "" : show([seen, clicked]);
});

check("letras em destaque na busca não passam por um nome inteiro", "/highlight", async ({ cli, js, tab }) => {
  const clicked = [await cli("click", "Ana", tab), await cli("click", "Pedido 1", tab)];
  const hits = await js("window.hits");
  return show(hits) === '["Ana","Pedido 1"]' ? "" : show([hits, clicked]);
});

for (const [name, page] of [["", "/native-drag"], [" numa página que demora a começar o arraste", "/slow-drag"]]) {
  check("drag funciona com arraste nativo do HTML5" + name, page, async ({ cli, js, tab }) => {
    const dragged = await cli("drag", "Cartao", "Coluna", tab);
    const seen = await js("[window.dropped || '', window.dragEnded || false]");
    return show(seen) === '["carga",true]' ? "" : show([seen, dragged]);
  });
}

check("onDialog accept vale depois de soltar a depuração", "/", async ({ cli, json, js, tab }) => {
  await cli("detach", tab);
  const clicked = await json({ action: "click", text: "Perguntar", tabId: tab, onDialog: "accept" });
  const answer = await js("window.answer");
  return answer === true ? "" : "confirm devolveu " + answer + " " + show(clicked.dialogs);
});

check("onDialog do lote vale para os passos", "/", async ({ json, js, tab }) => {
  await json({ action: "batch", tabId: tab, onDialog: "accept", steps: [{ action: "click", text: "Perguntar" }] });
  const answer = await js("window.answer");
  return answer === true ? "" : "confirm devolveu " + answer;
});

check("onDialog de um comando não vale para os seguintes", "/", async ({ cli, json, js, tab }) => {
  await js("setTimeout(() => { window.late = confirm('tarde?'); }, 2000), 1");
  await json({ action: "click", text: "Salvar", tabId: tab, onDialog: "accept" });
  // Só leitura até o diálogo abrir: tree já precisa ter desligado o accept do clique.
  await cli("tree", tab, "interactive");
  await sleep(2300);
  const late = await js("window.late");
  return late === false ? "" : "confirm tardio devolveu " + late;
});

check("onDialog accept não sobrevive a um comando seguinte que falha", "/", async ({ cli, json, js, tab }) => {
  await js("setTimeout(() => { window.late = confirm('tarde?'); }, 1500), 1");
  await json({ action: "click", text: "Salvar", tabId: tab, onDialog: "accept" });
  const failed = await cli("click", "ref_99999", tab);
  await sleep(1700);
  const late = await js("window.late");
  return late === false && failed.error === "ref-not-found" ? "" : "confirm tardio devolveu " + late + " " + show(failed);
});

check("onDialog no open vale só para a aba nova", "/", async ({ cli, json, js, tab, base }) => {
  await js("setTimeout(() => { window.late = confirm('na aba antiga?'); }, 1500), 1");
  const opened = await json({ action: "open", url: base + "/ask-on-load", groupName, onDialog: "accept", waitForLoad: true });
  await sleep(1800);
  const seen = [await js("window.late"), await js("window.answer", opened.tabId)];
  await cli("close", opened.tabId);
  return show(seen) === "[false,true]" ? "" : show(seen);
});

check("ref_N sobrevive a detach", "/", async ({ cli, js, tab }) => {
  const found = await cli("find", "Salvar", tab);
  await cli("detach", tab);
  const clicked = await cli("click", found.items[0].ref, tab);
  const clicks = await js("window.clicks || 0");
  return clicks === 1 ? "" : show(clicked);
});

check("ref_N antigo não aponta para elemento novo após navegar", "/", async ({ cli, json, tab, base }) => {
  const found = await cli("find", "Salvar", tab);
  await cli("detach", tab);
  await json({ action: "navigate", url: base + "/two", tabId: tab, cdp: false });
  const tree = await cli("tree", tab, "interactive");
  const clicked = await cli("click", found.items[0].ref, tab);
  return clicked.error === "ref-not-found" && !tree.tree.includes("[" + found.items[0].ref + "]") ? "" : show([clicked, tree.tree]);
});

for (const [name, page, position] of [
  ["quem rola é o body", "/body-scroll", "document.body.scrollTop"],
  ["o painel do meio já está no fim", "/panel-end", "window.scrollY"],
  ["a rolagem é de dentro de um componente", "/shadow-scroll", "document.querySelector('x-content').shadowRoot.querySelector('main').scrollTop"]
]) {
  check("scroll rola quando " + name, page, async ({ cli, js, tab }) => {
    const scrolled = await cli("scroll", "down", "5", tab);
    const top = await js(position);
    return top === 500 ? "" : top + " px " + show(scrolled);
  });
}

check("wait e clique acham maiúsculas de CSS, espaço que não quebra e texto de componente", "/words", async ({ cli, json, js, tab }) => {
  const missing = [];
  for (const text of ["Pedido enviado", "R$ 1.234,50", "Cupom aplicado"]) {
    const waited = await json({ action: "wait", text, timeoutMs: 2000, tabId: tab });
    if (!waited.ok) missing.push(text);
  }
  await cli("click", "Salvar dados", tab);
  const hits = await js("window.hits");
  return !missing.length && show(hits) === '["salvar"]' ? "" : show([missing, hits]);
});

check("text mostra o que está num componente e no modal fora do main", "/words", async ({ cli, tab }) => {
  const read = await cli("text", tab);
  return /Cupom aplicado/.test(read.text) && /cartao recusado/.test(read.text) ? "" : show(read);
});

check("find com um caractere só traz a palavra inteira", "/unavailable", async ({ cli, tab }) => {
  const found = await cli("find", "2", tab);
  return show(found.items.map((item) => item.name)) === '["2"]' ? "" : show(found);
});

check("find avisa que a rolagem do painel esconde o item", "/panel", async ({ cli, tab }) => {
  const [seen, hidden] = [await cli("find", "Item 0 fim", tab), await cli("find", "Item 8 fim", tab)];
  return seen.items[0].inViewport !== false && hidden.items[0].inViewport === false ? "" : show([seen.items, hidden.items]);
});

check("text lê todos os cartões", "/feed", async ({ cli, tab }) => {
  const read = await cli("text", tab);
  return /segundo cartao/.test(read.text) ? "" : show(read.text);
});

check("segredo com aspas é mascarado por inteiro", "/", async ({ cli, tab }) => {
  const shown = show(await cli("js", "fetch('/token').then((r) => r.text())", tab));
  return !/resto-secreto/.test(shown) && /\(hidden\)/.test(shown) ? "" : shown;
});

check("console não mostra token na URL do erro", "/", async ({ cli, js, tab }) => {
  await js("fetch('/nao-existe?access_token=segredo123').then(() => 1)");
  await sleep(300);
  const shown = show([await cli("console", tab, "nao-existe|404"), await cli("network", "nao-existe", tab)]);
  return !/segredo123/.test(shown) && /access_token=\(hidden\)/.test(shown) ? "" : shown;
});

check("js aguarda Promise e thenable e devolve objetos, textos e erros", "/", async ({ cli, tab }) => {
  const values = [];
  for (const code of ["Promise.resolve({ a: [1, 2] })", "({ b: 'x' })", "await Promise.resolve(7)", "({ then: (done) => done(5) })", "Promise.reject(new Error('quebrou'))"]) {
    const answer = await cli("js", code, tab);
    values.push(answer.error || answer.value);
  }
  return show(values) === '[{"a":[1,2]},{"b":"x"},7,5,"js-exception"]' ? "" : show(values);
});

check("select abre o campo de nome exato e não manda Escape com a lista já fechada", "/select", async ({ cli, js, tab }) => {
  const chosen = await cli("select", "Cidade", "Recife", tab);
  const seen = await js("[window.picked, window.keys]");
  return show(seen) === '["city",[]]' ? "" : show([seen, chosen]);
});

check("select waits for the exact option and lets the menu finish closing", "/select", async ({ cli, js, tab }) => {
  await js(`document.getElementById("city").parentElement.addEventListener("mousedown", (event) => {
    const field = event.currentTarget;
    const option = document.querySelector('[role="option"]');
    option.textContent = "Recife Norte";
    setTimeout(() => { option.textContent = "Recife"; }, 120);
    option.onclick = () => {
      window.picked = option.textContent;
      option.remove();
      setTimeout(() => field.classList.remove("ant-select-open"), 60);
    };
  }), 1`);
  const chosen = await cli("select", "Cidade", "Recife", tab);
  const seen = await js("[window.picked, window.keys, document.querySelectorAll('.ant-select-open').length]");
  return show(seen) === '["Recife",[],0]' && chosen.option === "Recife" ? "" : show([seen, chosen]);
});

check("select acha a opção que só aparece rolando e prefere o nome exato", "/long-select", async ({ cli, js, tab }) => {
  const picked = [];
  for (const option of ["Porto", "Vila", "Cidade 39"]) {
    const chosen = await cli("select", "Cidade", option, tab);
    picked.push([await js("window.picked"), chosen.option || chosen.error]);
  }
  return show(picked) === show([["Porto", "Porto"], ["Vila Nova", "Vila Nova"], ["Cidade 39", "Cidade 39"]]) ? "" : show(picked);
});

check("select sem a opção pedida lista todas e não deixa a lista aberta por cima da página", "/long-select", async ({ cli, js, tab }) => {
  const missing = await cli("select", "Cidade", "Atlântida", tab);
  const clicked = await cli("click", "Salvar", tab);
  const names = missing.availableOptions || [];
  const isRight = missing.error === "option-not-found" && names.length === 40 && names.includes("Porto") && clicked.ok;
  return isRight && (await js("window.saved")) ? "" : show([missing, clicked]);
});

check("clique e fill esperam o que ainda vai aparecer", "/late", async ({ json, js, tab }) => {
  const click = (text) => ({ action: "click", text });
  const steps = [click("Novo contato"), { action: "fill", placeholder: "Apelido", value: "Bia" }, click("Salvar contato"), click("Excluir conta"), click("Sim")];
  const batch = await json({ action: "batch", tabId: tab, steps });
  const seen = await js("[window.saved, window.confirmed]");
  return show(seen) === '["Bia",true]' ? "" : show([seen, batch]);
});

check("select desiste de uma lista enorme antes do prazo do comando e sugere a busca", "/long-select", async ({ cli, tab }) => {
  const missing = await cli("select", "Produto", "Atlântida", tab);
  return missing.error === "option-not-found" && /search/.test(missing.hint) ? "" : show(missing);
});

check("clique por ref em campo nativo escondido acerta a caixa ou o rótulo que o desenha", "/redrawn", async ({ cli, js, tab }) => {
  const clicked = [];
  for (const name of ["Volume", "Novidades", "Wi-Fi"]) {
    const { items } = await cli("find", name, tab);
    clicked.push(await cli("click", items.find(({ role }) => /slider|checkbox/.test(role)).ref, tab));
  }
  const seen = await js("[window.grabbed, document.getElementById('news').checked, document.getElementById('wifi').checked]");
  return show(seen) === "[true,true,true]" ? "" : show([seen, clicked]);
});

check("toasts lê só o aviso flutuante e visível de qualquer biblioteca", "/redrawn", async ({ cli, tab }) => {
  const { items } = await cli("toasts", tab);
  return show(items.map(({ type, title }) => [type, title])) === '[["success","Nenhum error encontrado"]]' ? "" : show(items);
});

check("clique espera a página seguinte quando o alvo é dela", "/order", async ({ json, js, tab }) => {
  const steps = [{ action: "click", text: "Confirmar pedido" }, { action: "click", text: "Ver recibo" }];
  const batch = await json({ action: "batch", tabId: tab, steps });
  return (await js("window.receipt")) === true ? "" : show(batch);
});

check("comando logo depois do clique espera a página que está a caminho", "/chapter", async ({ json, tab }) => {
  const next = { action: "click", text: "Seguinte" };
  const batch = await json({ action: "batch", tabId: tab, steps: [next, next, { action: "text" }] });
  const { text = "" } = (batch.results || [])[2] || {};
  return text.includes("Capitulo 3") ? "" : show(batch);
});

check("select com busca escreve no campo e aceita lista que não tem busca", "/select", async ({ cli, js, tab }) => {
  const withSearch = await cli("select", "Cidade", "Recife", tab, "search");
  const typed = await js("[window.picked, document.getElementById('city').value]");
  const withoutSearch = await cli("select", "Cidade de nascimento", "Recife", tab, "search");
  const seen = [...typed, await js("window.picked")];
  return show(seen) === '["city","Recife","birth"]' ? "" : show([seen, withSearch, withoutSearch]);
});

check("upload entrega os arquivos ao campo", "/files", async ({ cli, js, tab, writeJson }) => {
  const sent = await cli("upload", writeJson("enviado.json", {}), 'input[type="file"]', tab);
  const names = await js("window.names");
  return sent.ok && show(names) === '["enviado.json"]' ? "" : show([names, sent]);
});

check("comando em outra aba não espera a aba ocupada", "/", async ({ cli, tab, base }) => {
  const other = await cli("open", base + "/two", "--group", "e2e");
  const slow = cli("wait", "3000", tab);
  await sleep(400);
  const startedAt = Date.now();
  const quick = await cli("text", other.tabId);
  const elapsed = Date.now() - startedAt;
  await slow;
  await cli("close", other.tabId);
  return !quick.error && elapsed < 1500 ? "" : elapsed + " ms";
});

check("detach-all não corta o comando em andamento de outro agente", "/", async ({ cli, json, js, tab }) => {
  const typing = json({ action: "type", selector: "#notes", text: "y".repeat(40), humanLike: true, tabId: tab });
  await sleep(500);
  const released = await cli("detach-all");
  const typed = await typing;
  const size = await js("document.getElementById('notes').value.length");
  const idle = await cli("detach-all");
  const passed = size === 40 && typed.ok && show(released.busyTabs) === show([tab]) && !idle.busyTabs;
  return passed ? "" : show([size, typed, released, idle]);
});

check("reload espera o comando em andamento e não perde o que chega enquanto isso", "/", async ({ cli, json, js, tab }) => {
  const typing = json({ action: "type", selector: "#notes", text: "y".repeat(40), humanLike: true, tabId: tab });
  await sleep(500);
  const reloading = cli("reload");
  await sleep(300);
  const queued = await cli("text", tab);
  const [typed, reloaded] = [await typing, await reloading];
  const size = await js("document.getElementById('notes').value.length");
  return size === 40 && typed.ok && reloaded.reloading && /Bancada/.test(queued.text) ? "" : show([size, typed, reloaded, queued]);
});

check("reload à espera não segura as outras abas", "/", async ({ cli, json, tab, base }) => {
  const other = await cli("open", base + "/two", "--group", "e2e");
  const slow = cli("wait", "3000", tab);
  await sleep(300);
  const reloading = cli("reload");
  await sleep(300);
  const startedAt = Date.now();
  const quick = await cli("text", other.tabId);
  const elapsed = Date.now() - startedAt;
  const [waited, reloaded] = [await slow, await reloading];
  await cli("close", other.tabId);
  return !quick.error && elapsed < 1500 && !waited.error && reloaded.reloading ? "" : elapsed + " ms " + show([quick, waited, reloaded]);
});

check("lote que continua depois de um erro diz quantos passos falharam", "/", async ({ json, js, tab }) => {
  const steps = [{ action: "click", ref: "ref_999999" }, { action: "click", text: "Salvar" }];
  const batch = await json({ action: "batch", tabId: tab, continueOnError: true, steps });
  const clicks = await js("window.clicks");
  return batch.failed === 1 && batch.executed === 2 && clicks === 1 ? "" : show([clicks, batch]);
});

check("print de página inteira sai completo com zoom no navegador", "/two", async ({ cli, js, setZoom, tab, workDir }) => {
  await js("document.body.style.cssText = 'margin:0;width:1900px;height:3000px'");
  await setZoom(1.25);
  const [zoomed, { width, height }] = [await js("devicePixelRatio"), await cli("screenshot-full", path.join(workDir, "inteira.png"), tab)];
  await setZoom(1);
  return zoomed === 1.25 && width === 1900 && height === 3000 ? "" : show([zoomed, width, height]);
});

check("lote que começa com open não segura o open de outro agente", "/", async ({ cli, json, base }) => {
  const batch = json({ action: "batch", groupName, steps: [{ action: "open", url: base + "/two" }, { action: "wait", ms: 4000 }] });
  await sleep(700);
  const startedAt = Date.now();
  const opened = await cli("open", base + "/feed", "--group", "e2e");
  const elapsed = Date.now() - startedAt;
  const finished = await batch;
  await cli("close", opened.tabId);
  await cli("close", finished.tabId);
  return opened.tabId && finished.ok && elapsed < 2500 ? "" : elapsed + " ms " + show([opened, finished]);
});

check("aberturas simultâneas criam um grupo só", "/", async ({ cli, base }) => {
  const opened = await Promise.all([1, 2, 3].map(() => cli("open", base + "/two", "--group", "simultaneo")));
  const { groups } = await cli("groups");
  for (const item of opened) await cli("close", item.tabId);
  const count = groups.filter((group) => group.title === "Ghostab · simultaneo").length;
  return count === 1 ? "" : count + " grupos";
});

check("lote vencido para de executar e diz o que já fez", "/", async ({ json, js, tab }) => {
  const steps = [{ action: "js", code: "1" }, { action: "wait", ms: 2500 }, { action: "click", text: "Salvar" }];
  const timed = await json({ action: "batch", tabId: tab, timeoutMs: 2000, steps });
  await sleep(1800);
  const clicks = await js("window.clicks || 0");
  return timed.error && timed.executed === 1 && timed.results.length === 1 && clicks === 0 ? "" : show({ timed, clicks });
});

check("comando na fila some quando o cliente desiste", "/", async ({ cli, start, js, tab }) => {
  const busy = cli("wait", "2500", tab);
  await sleep(300);
  const abandoned = start("click", "Salvar", tab);
  await sleep(700);
  abandoned.kill();
  await busy;
  await sleep(500);
  const clicks = await js("window.clicks || 0");
  return clicks === 0 ? "" : "clicou mesmo assim";
});

check("lote para quando o cliente desiste", "/", async ({ start, js, tab, writeJson }) => {
  const steps = [{ action: "wait", ms: 1500 }, { action: "click", text: "Salvar" }];
  const abandoned = start("batch", writeJson("abandonado.json", { steps }), tab);
  await sleep(800);
  abandoned.kill();
  await sleep(1800);
  const clicks = await js("window.clicks || 0");
  return clicks === 0 ? "" : "clicou mesmo assim";
});

check("digitação vencida não se mistura com o comando seguinte", "/", async ({ cli, json, js, tab }) => {
  const typed = await json({ action: "type", selector: "#notes", text: "x".repeat(200), humanLike: true, tabId: tab, timeoutMs: 2000 });
  await cli("key", "Enter", tab);
  await sleep(1500);
  const value = await js("document.getElementById('notes').value");
  return typed.error && /^x+\n$/.test(value) ? "" : show([typed, value]);
});

check("zoom avisa região inválida e aceita região ausente", "/", async ({ cli, json, tab, workDir }) => {
  const invalid = await cli("zoom", path.join(workDir, "zoom.png"), "10,10,x", tab);
  const absent = await json({ action: "screenshot", file: path.join(workDir, "sem-regiao.png"), region: null, tabId: tab });
  const empty = await json({ action: "screenshot", file: path.join(workDir, "regiao-vazia.png"), region: [], tabId: tab });
  return invalid.error === "invalid-region" && absent.ok && empty.ok ? "" : show([invalid, absent, empty]);
});

check("screenshot-full captures changes below the viewport without scrolling", "/two", async ({ cli, js, tab, workDir, writeJson }) => {
  const file = path.join(workDir, "full.png");
  await js("document.body.style.margin = '0'; document.body.innerHTML = '<div style=\"height:2900px\"></div><footer style=\"height:100px\"></footer>'");
  const capture = async (color) => {
    await js("document.querySelector('footer').style.background = '" + color + "'");
    const shot = await cli("screenshot-full", file, tab);
    if (!shot.ok) throw new Error(show(shot));
    const png = fs.readFileSync(file).toString("base64");
    const code = `(async () => {
      const image = new Image();
      image.src = "data:image/png;base64,${png}";
      await image.decode();
      const ctx = new OffscreenCanvas(1, 1).getContext("2d");
      ctx.drawImage(image, -100, -2950);
      return [image.naturalHeight, window.scrollY, ...ctx.getImageData(0, 0, 1, 1).data];
    })()`;
    const command = writeJson("read-footer.json", { action: "js", tabId: tab, code });
    return (await cli("json", "@" + command)).value;
  };
  const red = [3000, 0, 255, 0, 0, 255];
  const blue = [3000, 0, 0, 0, 255, 255];
  const pixels = [await capture("red"), await capture("blue"), await capture("red")];
  return show(pixels) === show([red, blue, red]) ? "" : show(pixels);
});

check("screenshot reflects consecutive changes without altering a stable PNG", "/two", async ({ cli, js, tab, workDir }) => {
  const file = path.join(workDir, "frame.png");
  const capture = async (color) => {
    await js("document.body.style.background = '" + color + "'");
    const shot = await cli("screenshot", file, tab);
    if (!shot.ok) throw new Error(show(shot));
    return fs.readFileSync(file);
  };
  const first = await capture("red");
  const second = await capture("blue");
  const third = await capture("red");
  return !first.equals(second) && first.equals(third) ? "" : "unexpected screenshot contents";
});

check("screenshot e zoom gravam arquivo", "/", async ({ cli, tab, workDir }) => {
  const file = path.join(workDir, "tela.png");
  const zoomFile = path.join(workDir, "zoom-ok.png");
  const shot = await cli("screenshot", file, tab);
  const zoom = await cli("zoom", zoomFile, "0,0,200,100", tab);
  return shot.ok && zoom.ok && fs.statSync(file).size > 1000 && fs.statSync(zoomFile).size > 100 ? "" : show([shot, zoom]);
});

check("GIF gravado", "/", async ({ cli, tab, workDir }) => {
  const file = path.join(workDir, "tela.gif");
  await cli("record-start", tab);
  await cli("click", "Salvar", tab);
  const stopped = await cli("record-stop", file, tab);
  return stopped.ok && fs.readFileSync(file).subarray(0, 6).toString() === "GIF89a" ? "" : show(stopped);
});

check("GIF playback preserves the background, local changes and the last pause", "/two", async ({ cli, js, tab, workDir, writeJson }) => {
  const file = path.join(workDir, "changes.gif");
  await js("document.body.style.cssText = 'margin:0;background:#00ff00'; document.body.innerHTML = '<div id=\"patch\" style=\"position:fixed;left:10%;top:30%;width:20%;height:40%;background:red\"></div>'");
  await cli("record-start", tab);
  for (const color of ["blue", "red"]) {
    await js("document.getElementById('patch').style.background = '" + color + "'");
    await cli("wait", "10", tab);
  }
  const stopped = await cli("record-stop", file, tab);
  if (!stopped.ok || stopped.frames !== 4) return show(stopped);
  const data = fs.readFileSync(file).toString("base64");
  const code = `(async () => {
    const raw = Uint8Array.from(atob("${data}"), (c) => c.charCodeAt(0));
    const decoder = new ImageDecoder({ type: "image/gif", data: raw });
    await decoder.tracks.ready;
    const frames = [];
    for (let i = 0; i < decoder.tracks.selectedTrack.frameCount; i++) {
      const { image } = await decoder.decode({ frameIndex: i });
      const w = image.displayWidth, h = image.displayHeight;
      const ctx = new OffscreenCanvas(w, h).getContext("2d");
      ctx.drawImage(image, 0, 0);
      const pixel = (x) => ctx.getImageData(x * w, h / 2, 1, 1).data;
      frames.push([pixel(0.2)[0] > 200, pixel(0.2)[2] > 200, pixel(0.8)[1] > 200, image.duration]);
      image.close();
    }
    decoder.close();
    return frames;
  })()`;
  const command = writeJson("decode-gif.json", { action: "js", tabId: tab, code });
  const { value } = await cli("json", "@" + command);
  return value?.length === 4 && value.every(([red, blue, green, duration], i) =>
    red === (i !== 1) && blue === (i === 1) && green && (i === 3 ? duration === 2500000 : duration >= 500000)
  ) ? "" : show(value || "could not decode GIF");
});

check("site protegido aceita URL na lista e bloqueia clique", "/", async ({ cli, js, tab, base, unprotect }) => {
  await cli("settings", "protected-hosts", base + "/qualquer");
  const clicked = await cli("click", "Salvar", tab);
  await unprotect();
  const clicks = await js("window.clicks || 0");
  return clicked.error === "host-protected" && clicks === 0 ? "" : show([clicked, clicks]);
});

// O Chrome guarda o que chega enquanto a aba navega e entrega à página nova, a protegida.
for (const [name, step] of [
  ["js", { action: "js", code: "document.querySelector('button')?.click(), 1" }],
  ["upload", { action: "upload" }],
  ["clique", { action: "click", text: "Pagar agora" }],
  ["texto", { action: "type", text: "123" }]
]) {
  check("site protegido não recebe " + name + " pedido logo depois do clique que leva a ele", "/exit", async ({ cli, json, tab, server, writeJson, unprotect }) => {
    if (name === "upload") step.file = writeJson("enviado.json", {});
    await cli("settings", "protected-hosts", "127.0.0.1");
    server.hits = 0;
    const batch = await json({ action: "batch", tabId: tab, steps: [{ action: "click", text: "Ir para o pagamento" }, step] });
    await sleep(500);
    await unprotect();
    return server.hits === 0 && batch.results[1].error === "host-protected" ? "" : server.hits + " ação(ões) " + show(batch.results);
  });
}

for (const [name, command] of [
  ["o resto das teclas", { action: "key", key: "ArrowDown ArrowUp ArrowLeft ArrowRight Home End PageUp PageDown", repeat: 100 }],
  ["o resto da digitação humana", { action: "type", selector: "#field", text: "z".repeat(40), humanLike: true }]
]) {
  check("site protegido não recebe " + name + " quando a aba navega no meio", "/exit", async ({ cli, json, tab, server, unprotect }) => {
    await cli("settings", "protected-hosts", "127.0.0.1");
    server.hits = 0;
    const stopped = await json({ ...command, tabId: tab });
    await sleep(300);
    await unprotect();
    return server.hits === 0 && stopped.error === "page-navigated" ? "" : server.hits + " tecla(s) " + show(stopped);
  });
}

check("site protegido não recebe clique nem tecla dentro de iframe", "/frame", async ({ cli, js, tab, server, unprotect }) => {
  await cli("settings", "protected-hosts", "127.0.0.1");
  server.hits = 0;
  const clicked = await cli("click", "50,20", tab);
  await js("document.querySelector('iframe').focus(), 1");
  const errors = [clicked, await cli("key", "Tab", tab), await cli("type", "abc", tab)].map((answer) => answer.error);
  await sleep(200);
  const refusedHits = server.hits;
  await unprotect();
  await cli("click", "50,20", tab);
  await sleep(200);
  const passed = refusedHits === 0 && server.hits > 0 && errors.every((error) => error === "host-protected");
  return passed ? "" : show([refusedHits, server.hits, errors]);
});

check("site protegido não recebe o arraste quando a rolagem muda o iframe de lugar", "/drag-to-frame", async ({ cli, json, js, tab, server, unprotect }) => {
  const zone = await js("(({ left, top }) => ({ x: Math.round(left + 60), y: Math.round(top + 40) }))(document.getElementById('zone').getBoundingClientRect())");
  const drag = () => json({ action: "drag", origin: { selector: "#card" }, destination: zone, tabId: tab });
  await cli("settings", "protected-hosts", "127.0.0.1");
  const before = server.hits;
  const refused = await drag();
  await sleep(300);
  const leaked = server.hits - before;
  await unprotect();
  await js("window.scrollTo(0, 0), 1");
  const dropped = await drag();
  await sleep(300);
  const received = server.hits - before;
  return leaked === 0 && refused.error === "host-protected" && received === 1 ? "" : show([leaked, received, refused, dropped]);
});

check("site protegido não recebe a tecla que vem depois do Tab que entra no iframe", "/frame", async ({ cli, tab, base, server, unprotect }) => {
  await cli("settings", "protected-hosts", "127.0.0.1");
  server.hits = 0;
  const errors = [];
  for (let round = 0; round < 5; round += 1) {
    await cli("navigate", base + "/frame", tab);
    errors.push((await cli("key", "Tab Enter", tab)).error);
    await sleep(100);
  }
  await unprotect();
  return server.hits === 0 && errors.every((error) => error === "host-protected") ? "" : show([server.hits, errors]);
});

check("tabId inválido no JSON não age na aba do grupo", "/", async ({ json, js }) => {
  const errors = [];
  for (const tabId of ["abc", 0, 1.5]) errors.push((await json({ action: "click", text: "Salvar", tabId })).error);
  const clicks = await js("window.clicks || 0");
  return clicks === 0 && errors.every((error) => error === "invalid-tab-id") ? "" : show([clicks, errors]);
});

check("por comando, a lista de sites protegidos só cresce", "/", async ({ cli, tab, base, unprotect }) => {
  await cli("settings", "protected-hosts", base);
  const added = await cli("settings", "protected-hosts", "pay.dev");
  const cleared = await cli("settings", "protected-hosts", "--clear");
  const clicked = await cli("click", "Salvar", tab);
  await unprotect();
  const passed = added.settings?.protectedHosts === "localhost, pay.dev" && cleared.error === "popup-only" && clicked.error === "host-protected";
  return passed ? "" : show([added, cleared, clicked]);
});

check("aba fora do grupo só recebe comando com --any-tab", "/", async ({ cli, base, openOutside }) => {
  const outside = await openOutside(base + "/?fora");
  const refused = [await cli("click", "Salvar", outside), await cli("open", base + "/two", outside), await cli("navigate", base + "/two", outside)];
  const allowed = await cli("click", "Salvar", outside, "--any-tab");
  const { value: clicks } = await cli("js", "window.clicks || 0", outside, "--any-tab");
  const { tabs } = await cli("tabs");
  const { inTestGroup } = tabs.find(({ tabId }) => tabId === outside);
  const passed = refused.every(({ error }) => error === "tab-outside-group") && allowed.ok && clicks === 1 && !inTestGroup;
  return passed ? "" : show([refused, allowed, clicks, inTestGroup]);
});

check("fill sem o valor não apaga o campo", "/panel", async ({ cli, js, tab }) => {
  await js("document.body.insertAdjacentHTML('afterbegin', '<input id=\"filled\" placeholder=\"Preenchido\" value=\"Marina\">'), 1");
  const refused = await cli("fill", "Preenchido", "--tab", tab);
  const kept = await js("document.getElementById('filled').value");
  const emptied = await cli("fill", "Preenchido", "", tab);
  const passed = refused.error === "value-required" && kept === "Marina" && emptied.value === "";
  return passed ? "" : show([refused, kept, emptied]);
});

check("lista de hosts recusa entrada que nunca casaria", "/", async ({ cli, unprotect }) => {
  const saved = await cli("settings", "protected-hosts", "*empresa.com");
  await unprotect();
  return saved.error === "invalid-host" ? "" : show(saved);
});

check("login automático não clica em host protegido após redirecionar", "/", async ({ cli, tab, base, server, unprotect }) => {
  await cli("settings", "auto-login-hosts", "localhost");
  await cli("settings", "protected-hosts", "127.0.0.1");
  server.hits = 0;
  const landed = await cli("navigate", base + "/sso", tab);
  await cli("settings", "auto-login-hosts", "");
  await unprotect();
  return server.hits === 0 ? "" : server.hits + " envio(s) " + show(landed.autoLoginResult);
});

check("wait atravessa uma navegação", "/later", async ({ cli, tab }) => {
  const waited = await cli("wait", "pagina final", tab);
  return waited.ok ? "" : show(waited);
});

check("wait não se contenta com o texto da página que está saindo", "/order", async ({ cli, tab }) => {
  await cli("click", "Confirmar pedido", tab);
  const waited = await cli("wait", "Pedido 42", tab);
  return waited.ok && waited.url.endsWith("/order-done") ? "" : show(waited);
});

check("wait acha o texto numa página que nunca termina de carregar", "/", async ({ json, tab, base }) => {
  await json({ action: "navigate", url: base + "/stuck", waitForLoad: false, tabId: tab });
  const waited = await json({ action: "wait", text: "ja apareceu", timeoutMs: 4000, tabId: tab });
  return waited.ok ? "" : show(waited);
});

check("wait termina logo quando a aba fecha", "/", async ({ cli, js, base }) => {
  const other = await cli("open", base + "/two", "--group", "e2e");
  await js("setTimeout(() => window.close(), 700), 1", other.tabId);
  const startedAt = Date.now();
  const waited = await cli("wait", "nunca aparece", other.tabId);
  const elapsed = Date.now() - startedAt;
  return waited.error === "no-tab" && elapsed < 4000 ? "" : elapsed + " ms " + show(waited);
});

check("wait-for-network não fica preso a pedido da página anterior", "/hanging", async ({ cli, tab, base }) => {
  await cli("navigate", base + "/two", tab);
  const idle = await cli("wait-for-network", tab);
  return idle.ok ? "" : show(idle);
});

check("front mostra a aba que estava atrás, e um comando comum não", "/", async ({ cli, tab, base }) => {
  const isActive = async (id) => (await cli("tabs")).tabs.find((item) => item.tabId === id).active;
  const other = await cli("open", base + "/two", "--group", "e2e");
  await cli("front", other.tabId);
  await cli("text", tab);
  const before = [await isActive(tab), await isActive(other.tabId)];
  const shown = await cli("front", tab);
  const after = [await isActive(tab), await isActive(other.tabId)];
  await cli("close", other.tabId);
  return shown.ok && show([before, after]) === "[[false,true],[true,false]]" ? "" : show([shown, before, after]);
});

module.exports = { checks };
