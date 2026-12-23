const http = require("node:http");

const page = (title, body) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

const rows = Array.from({ length: 40 }, (_, index) => `<div class="row" id="row${index}">Linha ${index} fim</div>`).join("");

const lines = Array.from({ length: 20 }, (_, index) => `<div style="height:30px">Produto ${index} <button onclick="hits.push(${index})">Excluir</button></div>`).join("");

const sheetFields = ["Rua", "Bairro", "Cidade", "Telefone", ...Array.from({ length: 16 }, (_, index) => "Extra " + index)]
  .map((name) => `<input placeholder="${name}" value="velho-${name}" style="display:block;height:16px;font-size:9px;box-sizing:border-box">`).join("");

// Guarda em window.hits o nome de cada coisa que recebeu um clique.
const hitLog = "<script>window.hits = []; const hit = (name) => window.hits.push(name);</script>";

const orders = Array.from({ length: 80 }, (_, index) => `<div class="order" onclick="hit(${index + 1})">Pedido ${index + 1} - cliente</div>`).join("");

const digits = Array.from({ length: 6 }, () => '<input class="digit" maxlength="1" oninput="this.nextElementSibling.focus()">').join("");

const cardFields = Array.from({ length: 4 }, () => '<input class="card" maxlength="4" oninput="if (this.value.length === 4) this.nextElementSibling.focus()">').join("");

const slowDigits = Array.from({ length: 6 }, () => '<input class="slow" maxlength="1" oninput="setTimeout(() => this.nextElementSibling.focus(), 60)">').join("");

const items = Array.from({ length: 30 }, (_, index) => `<button class="item" style="display:block;height:30px">Item ${index} fim</button>`).join("");

const pages = {
  "/side-by-side": page("lado a lado", hitLog + `<div id="pager"><button onclick="hit('1')">1</button><button onclick="hit('2')">2</button><button onclick="hit('3')">3</button></div>
<p><span style="margin-right:20px" onclick="hit('Pedido 1')">Pedido 1</span><span onclick="hit('itens')">2 itens</span></p>`),

  "/highlight": page("busca com destaque", hitLog + `<ul>
<li onclick="hit('Juliana')">Juli<mark>ana</mark></li>
<li onclick="hit('Ana')"><mark>Ana</mark> Souza</li>
<li onclick="hit('Pedido 10')"><b><mark>Pedido 1</mark></b><span>0</span></li>
<li onclick="hit('Pedido 1')"><mark>Pedido 1</mark></li></ul>`),

  "/limits": page("limites", `<textarea id="summary" placeholder="Resumo" maxlength="500"></textarea>
<div id="cards">${cardFields}<button>Pagar</button></div>
<div id="slow">${slowDigits}<button>Conferir</button></div>`),

  "/unsaved": page("rascunho", `<input placeholder="Texto">
<script>addEventListener("beforeunload", (event) => { event.preventDefault(); event.returnValue = "x"; });</script>`),

  // O cartão fica abaixo da dobra: ir até ele rola a página e tira o iframe do lugar.
  "/drag-to-frame": page("arrastar", `<div style="height:180px">topo</div>
<iframe id="zone" style="width:300px;height:120px;border:0"></iframe>
<div style="height:110px"></div>
<div id="card" style="width:120px;height:40px;background:#c63">cartao</div>
<div style="height:3000px"></div>
<script>document.getElementById("zone").src = "http://127.0.0.1:" + location.port + "/drop-zone";</script>`),
  "/drop-zone": page("soltar", "<p>zona</p><script>addEventListener('mouseup', () => fetch('/hit'));</script>"),

  "/": page("e2e", `
<h1>Bancada</h1>
<input id="hidden-name" placeholder="Nome" style="display:none">
<input id="name" placeholder="Nome" value="valor antigo bem comprido">
<textarea id="notes" placeholder="Notas"></textarea>
<button onclick="window.clicks=(window.clicks||0)+1">Salvar</button>
<button onclick="window.answer=confirm('certeza?')">Perguntar</button>
<div style="position:relative;height:120px">
  <div id="src" style="position:absolute;left:0;top:0;width:60px;height:60px;background:#c63">origem</div>
  <div id="dst" style="position:absolute;left:300px;top:0;width:60px;height:60px;background:#36c">destino</div>
</div>
<script>
document.getElementById("src").onmousedown = () => { window.dragFrom = "src"; };
document.getElementById("dst").onmouseup = () => { window.dragTo = "dst"; };
window.keys = [];
document.addEventListener("keydown", (event) => window.keys.push(event.code));
</script>`),

  "/two": page("dois", "<button>Outro botao</button>"),

  "/feed": page("feed", "<article>primeiro cartao</article><article>segundo cartao</article>"),

  "/login": page("login", `<form onsubmit="fetch('/hit');return false"><input type="password" value="x"><button>Entrar</button></form>`),

  "/ask-on-load": page("pergunta", "<script>setTimeout(() => { window.answer = confirm('ao abrir?'); }, 600);</script>"),

  "/hanging": page("pendurada", "<script>fetch('/never');</script>"),

  "/later": page("depois", "<script>setTimeout(() => { location.href = '/arrived'; }, 700);</script>"),
  "/arrived": page("chegou", "<p>pagina final</p>"),

  "/covered": page("coberto", `
<input id="other" value="manter">
<div style="position:relative;width:300px;height:40px">
  <input id="under" placeholder="Coberto" value="antes" style="width:280px;height:30px">
  <div id="veil" style="position:absolute;inset:0;background:rgba(0,0,0,.4)"></div>
</div>
<input id="off" placeholder="Travado" disabled value="fixo">
<div style="position:relative;width:200px;height:40px">
  <button id="blocked" style="width:180px;height:30px" onclick="window.blockedClicks=1">Tampado</button>
  <div style="position:absolute;inset:0;background:rgba(0,0,0,.4)">veu</div>
</div>`),

  "/shadow": page("sombra", `
<x-inline></x-inline>
<x-button>Texto no slot</x-button>
<x-button><span>Elemento no slot</span></x-button>
<x-card><h2>Titulo no cartao</h2></x-card>
<x-veiled></x-veiled>
<div style="position:relative;width:220px;height:40px">
  <button style="width:200px;height:30px" onclick="hit('tapado')">Tapado por componente</button>
  <x-cover style="position:absolute;inset:0;background:rgba(0,0,0,.4)"></x-cover>
</div>
<script>
window.hits = [];
const hit = (name) => window.hits.push(name);
const define = (name, html, setup) => customElements.define(name, class extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).innerHTML = html;
    if (setup) setup(this);
  }
});
const reportClicks = (host) => host.shadowRoot.querySelectorAll("button").forEach((button) => {
  button.onclick = () => hit(button.textContent.trim() || host.textContent.trim());
});
define("x-inline", "<button>Dentro da sombra</button>", reportClicks);
define("x-button", "<button style='padding:8px'><slot></slot></button>", reportClicks);
define("x-card", "<div style='position:relative;width:260px;height:60px'><slot></slot><a id='link' style='position:absolute;inset:0'></a></div>",
  (host) => { host.shadowRoot.getElementById("link").onclick = () => hit("cartao"); });
define("x-veiled", "<div style='position:relative;width:220px;height:40px'><button>Coberto na sombra</button><div style='position:absolute;inset:0;background:rgba(0,0,0,.4)'></div></div>", reportClicks);
define("x-cover", "");
</script>`),

  "/rows": page("linhas", `
<style>body{margin:0}.row{height:60px;box-sizing:border-box;border-bottom:1px solid #999}</style>${rows}
<script>
window.drags = [];
document.addEventListener("mousedown", (event) => window.drags.push("de " + event.target.id));
document.addEventListener("mouseup", (event) => window.drags.push("para " + event.target.id));
</script>`),

  "/panel": page("painel", `
<style>body{margin:0} header{position:fixed;top:0;left:0;right:0;height:80px;background:#ddd}</style>
<header>Cabecalho fixo</header>
<div id="layout" style="padding-top:90px;height:1600px">
  <div style="height:150px;overflow:auto">${items}</div>
  <button id="icon-button"><span style="pointer-events:none">Icone solto</span></button>
  <div id="editor" style="width:200px;height:40px;border:1px solid">Editor</div>
  <textarea id="capture" style="position:absolute;left:-9999px"></textarea>
  <input id="day" type="date">
  <select id="city"><option value="">Escolha</option><option value="rec">Recife</option></select>
  <button id="middle" style="display:block;margin-top:700px">No meio</button>
</div>
<script>
window.hits = [];
document.addEventListener("click", (event) => window.hits.push(event.target.id || event.target.textContent));
document.getElementById("editor").addEventListener("mousedown", (event) => {
  event.preventDefault();
  document.getElementById("capture").focus();
});
</script>`),

  "/forms": page("formularios", `
<style>#sheet{position:fixed;inset:0;background:#fff;visibility:hidden;transform:translateY(300px)}#sheet.open{visibility:visible;transform:none;transition:transform 225ms cubic-bezier(0,0,.2,1)}</style>
<button onclick="document.getElementById('sheet').classList.add('open')">Abrir folha</button>
<input id="keep" value="manter">
<input id="cancels" placeholder="Cancela o clique" onmousedown="event.preventDefault()">
<div id="inert" onmousedown="event.preventDefault()">Nao e campo</div>
<input id="fixed" placeholder="Somente leitura" value="fixo" readonly>
<input id="guarded" placeholder="Sem autofill" readonly onfocus="this.removeAttribute('readonly')">
<select id="locked" disabled><option value="a">A</option><option value="b">B</option></select>
<span id="chips"><b>um</b><b>dois</b></span><input id="tags" placeholder="Etiquetas">
<input id="digit" placeholder="Digito" oninput="this.nextElementSibling.focus()"><input id="next-digit">
<input id="opener" placeholder="Abre busca" onfocus="document.getElementById('searcher').focus()"><input id="searcher">
<div id="rich" contenteditable="true"><p>primeira linha</p><p>segunda linha</p></div>
<div id="sheet">${sheetFields}</div>
<script>
document.getElementById("tags").addEventListener("keydown", (event) => {
  if (event.key === "Backspace" && !event.target.value) document.querySelector("#chips b:last-child").remove();
});
// Como ProseMirror e CodeMirror: no macOS só cmd+a seleciona tudo; ctrl+a vai para o começo da linha.
const rich = document.getElementById("rich");
rich.addEventListener("keydown", (event) => {
  if (event.key !== "a" || !(event.ctrlKey || event.metaKey)) return;
  event.preventDefault();
  if (/mac/i.test(navigator.platform) ? event.metaKey : event.ctrlKey) getSelection().selectAllChildren(rich);
  else getSelection().collapse(rich.firstChild, 0);
});
</script>`),

  "/repeated": page("repetidos", `
<style>body{margin:0}#list{margin-top:200px;height:90px;overflow:auto}#veil{display:none;position:fixed;inset:0;background:rgba(0,0,0,.4)}#modal{margin:260px;background:#fff}</style>
<button onclick="hits.push('fundo')">Confirmar</button>
<div id="list">${lines}</div>
<div id="veil"><div id="modal"><button onclick="hits.push('modal')">Confirmar</button></div></div>
<script>window.hits = [];</script>`),

  "/buttons": page("botoes", `
<style>
.only-reader{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}
#glow,#entry{position:relative;padding:12px}
#glow::before,#entry::after{content:"";position:absolute;inset:0;z-index:1}
#paragraph{width:20ch;font:16px/24px monospace}
</style>
<button id="search"><i>o</i><span class="only-reader">Pesquisar</span></button>
<button id="glow"><span>Brilhante</span></button>
<div id="entry"><div>Item da lista</div></div>
<p id="paragraph">aaaa aaaa aaaa aa <a id="wrapped">ab cd</a> bbbb bbbb bbb</p>
<div id="container" style="padding:20px"><button disabled style="pointer-events:none">Desligado</button></div>
<button id="late" disabled>Libera depois</button>
<script>
window.hits = [];
window.menus = 0;
document.addEventListener("click", (event) => window.hits.push(event.target.closest("[id]").id));
document.addEventListener("contextmenu", (event) => { event.preventDefault(); window.menus += 1; });
</script>`),

  "/secret": page("senha", `
<x-login></x-login>
<script>
window.labels = [];
document.addEventListener("ghostab-cursor-label", (event) => window.labels.push(event.detail.label));
customElements.define("x-login", class extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).innerHTML = '<input type="password">';
  }
});
</script>`),

  // Sai para /pay assim que o ponteiro se move, antes de o clique ser dado.
  "/leaving": page("saindo", `
<button style="width:200px;height:40px">Continuar</button>
<script>document.addEventListener("ghostab-mouse", () => setTimeout(() => { location.href = "/pay"; }, 20));</script>`),

  // Avisa o servidor de qualquer ação recebida.
  "/pay": page("pagamento", `
<button style="width:200px;height:40px">Pagar agora</button>
<input type="file">
<input autofocus>
<script>
for (const kind of ["click", "keydown", "input", "change"]) document.addEventListener(kind, () => fetch("/hit"));
</script>`),

  "/exit": page("saida", `
<input id="field">
<a href="/to-pay">Ir para o pagamento</a>
<script>
// Sai para o outro host no quinto evento de teclado: o resto do que está sendo digitado chega depois da troca.
let received = 0;
const countEvent = () => {
  received += 1;
  if (received === 5) location.href = "http://127.0.0.1:" + location.port + "/pay";
};
document.addEventListener("keydown", countEvent);
document.addEventListener("input", countEvent);
</script>`),

  "/frame": page("moldura", `
<style>body{margin:0}</style>
<iframe src="/to-pay" style="width:400px;height:200px;border:0"></iframe>`),

  "/files": page("arquivos", '<input type="file" multiple onchange="window.names = Array.from(this.files, (file) => file.name)">'),

  "/order": page("pedido", '<p>Pedido 42</p><a href="/order-done">Confirmar pedido</a>'),
  "/order-done": page("confirmado", '<p>Pedido 42</p><button onclick="window.receipt = true">Ver recibo</button>'),

  "/redrawn": page("campos redesenhados", `
<style>
.native{position:absolute;clip:rect(0 0 0 0);margin:0}
.switch{position:relative;display:inline-block;width:60px;height:34px}
.switch input{opacity:0;width:0;height:0}
.switch span{position:absolute;inset:0;background:#ccc}
</style>
<span style="position:relative;display:inline-block;width:20px;height:20px;background:#36c" onmousedown="window.grabbed = true"><input class="native" type="range" aria-label="Volume" style="width:100%;height:100%"></span>
<div style="margin:40px 0"><input class="native" type="checkbox" id="news" style="width:1px;height:1px"><label for="news" style="margin-left:120px">Novidades</label></div>
<label class="switch"><input type="checkbox" id="wifi" aria-label="Wi-Fi"><span></span></label>
<div role="alert">Erro no formulario</div>
<div style="position:fixed;width:1px;height:1px;overflow:hidden" role="status">Item movido</div>
<div style="position:fixed;bottom:10px;left:10px">
<div role="alert" style="display:none">Aviso guardado</div>
<div role="alert" class="toast-success"><div role="status">Nenhum error encontrado</div></div>
</div>`),

  "/late": page("aparece depois", `
<button onclick="setTimeout(() => { document.getElementById('dialog').style.display = 'block'; }, 150)">Novo contato</button>
<button onclick="setTimeout(() => { document.getElementById('question').innerHTML = '<button onclick=confirmed=true>Sim</button>'; }, 150)">Excluir conta</button>
<div id="question"></div>
<div id="dialog" style="display:none"><input placeholder="Apelido"><button onclick="saved = document.querySelector('input').value">Salvar contato</button></div>`),

  "/stuck": page("nunca termina", '<p>ja apareceu</p><img src="/never">'),

  // Demora a começar o arraste, como um quadro cheio de cartões que se redesenha nessa hora.
  "/slow-drag": page("arraste lento", `
<div id="card" draggable="true" style="width:80px;height:40px;background:#c63">Cartao</div>
<div id="column" style="margin-top:60px;width:200px;height:80px;background:#ddd">Coluna</div>
<script>
const freeze = (ms) => { const began = performance.now(); while (performance.now() - began < ms); };
document.addEventListener("dragstart", (event) => { event.dataTransfer.setData("text/plain", "carga"); freeze(900); });
document.addEventListener("dragover", (event) => event.preventDefault());
document.getElementById("column").addEventListener("drop", (event) => { event.preventDefault(); window.dropped = event.dataTransfer.getData("text/plain"); });
document.addEventListener("dragend", () => { window.dragEnded = true; });
</script>`),

  "/native-drag": page("arraste nativo", `
<div id="card" draggable="true" style="width:80px;height:40px;background:#c63">Cartao</div>
<div id="column" style="margin-top:60px;width:200px;height:80px;background:#ddd">Coluna</div>
<script>
const card = document.getElementById("card");
const column = document.getElementById("column");
card.addEventListener("dragstart", (event) => event.dataTransfer.setData("text/plain", "carga"));
column.addEventListener("dragover", (event) => event.preventDefault());
column.addEventListener("drop", (event) => { event.preventDefault(); window.dropped = event.dataTransfer.getData("text/plain"); });
card.addEventListener("dragend", () => { window.dragEnded = true; });
</script>`),

  "/select": page("select", `
<style>.ant-select{width:200px;height:30px;border:1px solid}.ant-select input{width:190px}</style>
<div class="ant-form-item"><label>Cidade de nascimento</label><div class="ant-select"><input id="birth" readonly></div></div>
<div class="ant-form-item"><label>Cidade</label><div class="ant-select"><input id="city"></div></div>
<script>
window.keys = [];
document.addEventListener("keydown", (event) => window.keys.push(event.key));
for (const field of document.querySelectorAll(".ant-select")) field.addEventListener("mousedown", () => {
  if (field.classList.contains("ant-select-open")) return;
  field.classList.add("ant-select-open");
  const option = document.createElement("div");
  option.setAttribute("role", "option");
  option.textContent = "Recife";
  option.onclick = () => { window.picked = field.firstChild.id; option.remove(); field.classList.remove("ant-select-open"); };
  document.body.append(option);
});
</script>`),

  "/long-select": page("select longo", `
<style>
.ant-select{width:200px;height:30px;border:1px solid}
.ant-select-dropdown{position:absolute;width:200px;background:#eee}
.rc-virtual-list-holder{height:100px;overflow-y:auto;position:relative}
.ant-select-item-option{position:absolute;left:0;right:0;height:25px}
</style>
<div class="rc-virtual-list-holder" id="tree"><div style="height:1000px">Pastas</div></div>
<div class="ant-form-item"><label>Cidade</label><div class="ant-select"><input readonly></div></div>
<button onclick="window.saved = true">Salvar</button>
<div class="ant-form-item"><label>Produto</label><div class="ant-select"><input readonly></div></div>
<script>
// Como no Ant Design: só as opções à vista ficam no documento, e as outras entram um instante depois de a lista rolar.
const cities = Array.from({ length: 40 }, (_, index) => ({ 2: "Porto Velho", 30: "Vila Nova", 35: "Porto" })[index] || "Cidade " + index);
const products = Array.from({ length: 5000 }, (_, index) => "Produto " + index);
const connect = (field, { names, drawMs }) => {
  const dropdown = document.createElement("div");
  dropdown.className = "ant-select-dropdown";
  dropdown.innerHTML = '<div class="rc-virtual-list-holder"><div></div></div>';
  const list = dropdown.firstChild;
  list.firstChild.style.height = names.length * 25 + "px";
  const close = () => { dropdown.remove(); field.classList.remove("ant-select-open"); };
  const render = () => {
    const first = Math.floor(list.scrollTop / 25);
    list.firstChild.replaceChildren(...names.slice(first, first + 5).map((name, offset) => {
      const option = document.createElement("div");
      option.className = "ant-select-item-option";
      option.textContent = name;
      option.style.top = (first + offset) * 25 + "px";
      option.onclick = () => { window.picked = name; close(); };
      return option;
    }));
  };
  list.addEventListener("scroll", () => setTimeout(render, drawMs));
  field.addEventListener("mousedown", () => {
    if (field.classList.contains("ant-select-open")) return;
    field.classList.add("ant-select-open");
    field.after(dropdown);
    list.scrollTop = 0;
    render();
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });
};
document.querySelectorAll(".ant-select").forEach((field, index) => connect(field, [{ names: cities, drawMs: 90 }, { names: products, drawMs: 0 }][index]));
</script>`),

  "/orders": page("pedidos", `${hitLog}
<style>body{margin:0;padding-top:80px}header{position:fixed;top:0;left:0;right:0;height:80px;background:#345;z-index:9}.order{height:50px;cursor:pointer}</style>
<header>Loja</header>${orders}`),

  // Alvos com outro controle dentro deles.
  "/inner-controls": page("aceite", `${hitLog}
<style>body{font:16px/24px sans-serif}td{padding:8px}#album{position:relative;width:260px;height:160px}#album button{position:absolute;left:80px;top:50px;width:100px;height:60px}</style>
<label><input type="checkbox" id="accept"> Li e aceito os <a href="/two">Termos de Uso</a> e a Politica</label>
<table><tr onclick="hit('linha')"><td>Ana <button onclick="event.stopPropagation();hit('remover')">Remover</button></td></tr></table>
<div id="album" role="button" tabindex="0" aria-label="Abrir album" onclick="hit('album')">Ferias<button onclick="event.stopPropagation();hit('excluir')">Excluir</button></div>`),

  "/loading": page("carregando", `${hitLog}
<style>#panel{position:relative;padding:20px}#panel.loading::after{content:"";position:absolute;inset:0;background:rgba(255,255,255,.6)}.plan{padding:12px;cursor:pointer}</style>
<div id="panel" class="loading"><div class="plan" onclick="hit('plano')">Plano anual</div><button onclick="hit('assinar')">Assinar</button></div>`),

  // Como nas planilhas: um campo escondido só recebe as teclas de todas as células.
  "/sheet": page("planilha", `
<style>td{width:120px;height:30px;border:1px solid}#holder{position:absolute;opacity:0;z-index:-1}</style>
<table><tr><td id="a1"></td><td id="b1"></td></tr></table>
<div id="holder"><textarea></textarea></div>
<script>
const editor = document.querySelector("textarea");
let cell = null;
document.querySelector("table").addEventListener("mousedown", (event) => { event.preventDefault(); cell = event.target; editor.value = ""; editor.focus(); });
editor.addEventListener("input", () => { cell.textContent = editor.value; });
</script>`),

  // Um componente fechado dentro de um aberto.
  "/closed-root": page("componente fechado", `${hitLog}<x-checkout></x-checkout>
<script>
const define = (name, mode, html) => customElements.define(name, class extends HTMLElement {
  constructor() {
    super();
    window[name] = this.attachShadow({ mode });
    window[name].innerHTML = html;
  }
});
define("x-card", "closed", '<button onclick="hit(\\'pagar\\')">Pagar fechado</button><input aria-label="Cartao fechado" value="velho">');
define("x-checkout", "open", "<x-card></x-card>");
</script>`),

  // O que está sob o ponteiro muda quando ele chega: ações por cima da foto, lista em outra ordem.
  "/hover": page("muda no hover", `${hitLog}
<style>
body{margin:0}button{display:block;width:220px;height:44px}
.photo{position:relative;width:240px;height:160px}.photo a,.photo div{position:absolute;inset:0}.photo div{display:none}.photo:hover div{display:block}.photo div button{width:100%;height:100%}
</style>
<div class="photo"><a href="#foto" onclick="hit('abrir')">Foto da praia</a><div><button onclick="hit('excluir')">X</button></div></div>
<div id="menu"><button onclick="hit('arquivar')">Arquivar</button></div>
<script>
document.getElementById("menu").addEventListener("mouseenter", (event) => {
  event.target.innerHTML = '<button onclick="hit(\\'apagar\\')">Apagar tudo</button><button onclick="hit(\\'arquivar\\')">Arquivar</button>';
});
</script>`),

  // Aplicação de uma página só: a tela muda enquanto o ponteiro está a caminho.
  "/spa": page("spa", `${hitLog}
<div id="app"><button style="width:200px;height:40px" onclick="hit('continuar')">Continuar</button></div>
<script>
document.addEventListener("ghostab-mouse", () => setTimeout(() => {
  history.pushState({}, "", "/spa-pay");
  document.getElementById("app").innerHTML = '<button style="width:200px;height:40px" onclick="hit(\\'pagar\\')">Pagar agora</button>';
}, 20));
</script>`),

  // A dica de um botão cobre o de baixo até o ponteiro sair.
  "/tooltip": page("dica", `${hitLog}
<style>.row{position:relative;height:40px}.row button{width:200px;height:36px}.row p{display:none;position:absolute;top:36px;width:260px;height:60px;margin:0;background:#222;z-index:9}.row:hover p{display:block}</style>
<div class="row"><button onclick="hit('duplicar')">Duplicar</button><p>Cria uma copia</p></div>
<div class="row"><button onclick="hit('mover')">Mover</button><p>Muda de pasta</p></div>`),

  // Alvos que não podem receber um clique agora, por motivos diferentes.
  "/unavailable": page("indisponiveis", `${hitLog}
<style>
.off{pointer-events:none}#menu{opacity:0;pointer-events:none}
#row{display:block;position:relative;overflow:hidden;width:320px;height:60px}#row span{position:absolute;left:320px;width:90px;height:60px}
</style>
<div class="off"><a href="#proxima" onclick="hit('proxima')">Proxima</a></div>
<nav onclick="hit('fundo')"><ul id="menu"><li><a href="#sair" onclick="hit('sair')">Encerrar sessao</a></li></ul></nav>
<a id="row" href="#abrir" onclick="hit('abrir')">Pedido 1<span onclick="event.stopPropagation();hit('excluir')">Excluir</span></a>
<button disabled>Salvar dados</button><button onclick="hit('segundo')">Salvar dados</button>
<p>${Array.from({ length: 12 }, (_, index) => "<button>" + (index + 1) + "</button>").join("")}</p>`),

  "/words": page("textos", `${hitLog}
<style>h2,button{text-transform:uppercase}</style>
<main><h2>Pedido enviado</h2><p>Total: R$\u00a01.234,50</p><button onclick="hit('salvar')">Salvar dados</button><x-notice></x-notice></main>
<div role="dialog">Erro: cartao recusado</div>
<script>
customElements.define("x-notice", class extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).innerHTML = "<p>Cupom aplicado</p>";
  }
});
</script>`),

  "/native-fields": page("campos nativos", `
<label>Entrega <input id="day" type="date"></label>
<label>Hora <input id="hour" type="time"></label>
<label>Cor <input id="tint" type="color"></label>
<label>Quantidade <input id="amount" type="number"></label>
<label>Frete <select id="shipping"><option value="">Escolha</option><option value="pickup">Retirada</option><option value="fast">Expresso</option></select></label>
<label>Frete de volta <select id="back" name="back"><option value="">Escolha</option><option value="fast">Expresso</option></select></label>
<label>Seguro <select id="insurance" disabled><option>Sem</option><option>Com</option></select></label>
<script>
window.changes = [];
document.addEventListener("change", (event) => window.changes.push(event.target.id));
</script>`),

  // Já nasce com uma lista aberta e guarda as teclas que recebe.
  "/open-list": page("lista aberta", `
<div class="ant-select ant-select-open"><input id="city" autofocus></div>
<script>
window.keys = [];
document.addEventListener("keydown", (event) => window.keys.push(event.key));
</script>`),

  "/special-fields": page("campos especiais", `
<div id="state" role="combobox" tabindex="0" aria-label="Estado" style="width:200px;height:40px">Escolha</div>
<div id="code">${digits}<input id="after"></div>
<input placeholder="Filtrar" onkeyup="window.filtered = this.value">
<input id="birth" placeholder="Nascimento" onfocus="this.type = 'date'">
<input id="day" type="date" value="2026-01-05">
<label><input id="news" type="checkbox" checked> Novidades</label>`),

  "/body-scroll": page("rola o body", '<style>html,body{height:100%;margin:0;overflow-x:hidden}</style><div style="height:4000px">topo</div>'),

  "/panel-end": page("painel no fim", `
<style>body{margin:0}</style>
<div id="terms" style="height:300px;margin-top:200px;overflow:auto"><div style="height:900px">termos</div></div>
<div style="height:4000px">depois</div>
<script>document.getElementById("terms").scrollTop = 9999;</script>`),

  "/shadow-scroll": page("rola dentro do componente", `
<style>html,body{height:100%;margin:0;overflow:hidden}x-content{display:block;height:100%}</style>
<x-content><div style="height:4000px">lista</div></x-content>
<script>
customElements.define("x-content", class extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).innerHTML = '<main style="height:100%;overflow-y:auto"><slot></slot></main>';
  }
});
</script>`),

  // O script de terceiro nunca responde: a página aparece, mas não termina de ser montada.
  "/blocked-script": page("script travado", `${hitLog}<button onclick="hit('salvar')">Salvar</button><script src="/never"></script>`)
};

function startPages() {
  const state = { hits: 0 };
  const server = http.createServer((request, response) => {
    const route = request.url.split("?")[0];
    if (route === "/hit") {
      state.hits += 1;
      response.end("ok");
      return;
    }
    if (route === "/never") return;
    const otherHost = "http://127.0.0.1:" + server.address().port;
    if (route === "/sso") {
      response.writeHead(302, { location: otherHost + "/login" });
      response.end();
      return;
    }
    if (route === "/to-pay") {
      setTimeout(() => {
        response.writeHead(302, { location: otherHost + "/pay" });
        response.end();
      }, 150);
      return;
    }
    if (route === "/order-done") {
      setTimeout(() => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(pages[route]);
      }, 500);
      return;
    }
    if (route === "/chapter") {
      const chapter = Number(request.url.split("=")[1]) || 1;
      setTimeout(() => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(page("capitulo", '<p>Capitulo ' + chapter + '</p><a href="/chapter?n=' + (chapter + 1) + '">Seguinte</a>'));
      }, chapter > 1 ? 1200 : 0);
      return;
    }
    if (route === "/token") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ access_token: 'abc"resto-secreto', ok: true }));
      return;
    }
    if (!pages[route]) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(pages[route]);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({
      state,
      base: "http://localhost:" + server.address().port,
      stop() {
        server.close();
        server.closeAllConnections();
      }
    }));
  });
}

module.exports = { startPages };
