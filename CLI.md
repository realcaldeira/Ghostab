# Ghostab — referência da CLI

Guia de comandos, códigos de erro e comportamento da interface de linha de comando do **Ghostab**.

## 1. Iniciar a ponte

**macOS / Linux:**

```sh
node cli.cjs start
```

**Windows (PowerShell):**

```powershell
node cli.cjs start
```

O comando `start` sobe a ponte HTTP local (`127.0.0.1:3939`) se ela ainda não estiver rodando, aguarda a extensão do Chrome responder (até 45 segundos) e retorna `"ready": true`. Caso retorne `"ready": false`, o campo `fix` indica o ajuste necessário.

Para abrir uma aba isolada em um grupo:

```sh
node cli.cjs open "http://localhost:3000" --group "checkout"
```

O comando devolve o `tabId`, que pode ser passado nos comandos seguintes na posição indicada ou com `--tab <tabId>` em qualquer lugar da linha (nesse caso, sem repeti-lo na posição).

Os comandos só agem em abas do Ghostab: as que ele abriu e as que estão num grupo dele. Uma aba sua é recusada com `tab-outside-group`. Para agir nela mesmo assim, acrescente `--any-tab` ou, no JSON, `"anyTab": true`; num `batch`, vale para todos os passos. O `close` nunca fecha uma aba de fora.

Para encerrar a ponte, rode `node cli.cjs stop`. Depois de atualizar o projeto ou mudar `GHOSTAB_DIRS`, rode `node cli.cjs restart` (ponte) e `node cli.cjs reload` (extensão); o `start` avisa no campo `outdated` quando algum dos dois está em versão antiga. O `reload` espera os comandos em andamento terminarem, sem segurar as outras abas enquanto isso; se eles não terminarem a tempo, desiste e lista as abas em `busyTabs`. Ele precisa do **Modo do desenvolvedor** ligado em `chrome://extensions`; sem ele, o Chrome desativa a extensão. O `status` só consulta: com a ponte parada, responde `bridge-not-running` em vez de subi-la.

## 2. Fluxo típico de automação

1. **Inspecionar a página:** `tree <tabId> interactive` lista elementos clicáveis e editáveis com identificadores `ref_N`. `find "<texto>" <tabId>` localiza elementos por texto e retorna `ref_N` e coordenadas.
2. **Interagir:** `click ref_7 <tabId>`, `fill ref_9 "valor" <tabId>` ou `click "Salvar" <tabId>`. Coordenadas diretas (`click 120,340`) também são suportadas.
3. **Aguardar estado:** `wait "<texto>" <tabId>`, `wait 500 <tabId>` ou `wait-for-network <tabId>`.
4. **Capturar evidências e diagnósticos:** `screenshot /tmp/tela.png <tabId>`, `text <tabId>`, `console <tabId>`, `network <tabId>`.
5. **Encerrar:** `detach <tabId>` e `close <tabId>`.

### Sessão persistente

Execute `node cli.cjs session` uma vez. Envie uma lista JSON de argumentos por linha na entrada padrão. Todos os argumentos são strings, inclusive o ID da aba. Por exemplo, se `tabs` devolveu uma aba com ID 123, use as linhas abaixo.

```jsonl
["tree", "123", "interactive"]
["click", "Salvar", "--tab", "123"]
["wait", "Salvo", "123"]
```

Cada linha não vazia produz uma única resposta JSON na saída padrão, em ordem. A sessão continua após um erro e retorna código de saída 1 ao terminar se alguma linha falhou. Para decidir se deve continuar, aguarde a resposta de cada pedido antes de enviar o próximo.

- A sessão aceita `status` e os comandos da ponte, inclusive `json`, `batch` e `reload`. Execute `start`, `stop`, `restart`, `help` e `silent-debugger` fora dela.
- JSON malformado retorna `invalid-json`. Uma lista vazia, um objeto ou argumentos que não sejam strings retornam `invalid-session-command`. Scripts locais retornam `unsupported-session-command`.
- Em Node.js, `require("./cli.cjs").createSession()` devolve um cliente com `run(args)` e `close()`. Ambos retornam promessas. Confira o campo `error` da resposta de `run`. O cliente enfileira chamadas simultâneas e aceita apenas um pedido por vez na ponte. Use sessões distintas para trabalhar em paralelo.
- Feche a entrada padrão ou aguarde `session.close()` para concluir a fila e liberar o cliente. Novos pedidos após o fechamento retornam `session-closed`. Se a conexão cair durante uma ação, confira a página antes de tentar de novo.

## 3. Execução em lote (`batch`)

Para executar múltiplos passos em uma única requisição, salve um JSON e rode `batch`:

```json
{
  "steps": [
    { "action": "navigate", "url": "http://localhost:3000/cadastro" },
    { "action": "wait-for-network" },
    { "action": "fill", "placeholder": "Nome", "value": "Maria Teste" },
    { "action": "click", "text": "Salvar" },
    { "action": "wait", "text": "Salvo com sucesso" },
    { "action": "screenshot", "file": "/tmp/salvo.jpg" }
  ]
}
```

```sh
node cli.cjs batch /tmp/passos.json <tabId>
```

Por padrão, o lote interrompe no primeiro erro informando qual passo falhou (`continueOnError: true` permite prosseguir, e `failed` conta os que falharam). Um passo sem `action` válida ou com arquivo não permitido faz o lote inteiro ser recusado antes de começar, com o número do passo em `step`. Se o tempo do lote vencer, a resposta ainda traz em `executed` e `results` os passos já concluídos; o passo seguinte pode ter ficado pela metade. No PowerShell, prefira sempre passar o JSON por arquivo (`batch arquivo.json` ou `json @arquivo.json`).

## 4. Comandos disponíveis

| Categoria | Comandos |
|---|---|
| Inicialização | `start` · `stop` · `restart` · `status` · `reload` · `session` · `help` |
| Abas e grupos | `tabs` · `groups` · `open <URL> [tabId] --group <nome>` · `front <tabId>` · `close <tabId>` |
| Navegação | `navigate <URL> <tabId>` · `back <tabId>` · `forward <tabId>` |
| Leitura | `tree <tabId> [interactive]` · `find "<texto>" <tabId>` · `text <tabId>` · `read <tabId>` · `toasts <tabId>` |
| Mouse | `click <texto\|ref_N\|x,y> <tabId> [double\|triple\|right]` · `hover <alvo> <tabId>` · `drag <origem> <destino> <tabId>` (texto, `ref_N` ou `x,y`) |
| Teclado e campos | `fill <placeholder\|ref_N> <valor> <tabId> [human]` · `type <texto> <tabId> [human]` · `key <Enter\|Escape\|ctrl+a\|cmd+a> <tabId> [repetir]` |
| Formulários | `form-input <ref_N> <valor> <tabId>` · `select <campo> <opção> <tabId> [search]` · `upload <arquivo> <ref_N> <tabId>` |
| Rolagem | `scroll <down\|up\|left\|right> [quantidade] [tabId]` · `scroll <ref_N> <tabId>` |
| Espera | `wait <texto\|ms> <tabId>` (até 20000 ms) · `wait-for-network <tabId>` |
| Captura | `screenshot <arquivo.png\|.jpg> <tabId>` · `zoom <arquivo.png> <x0,y0,x1,y1> <tabId>` · `screenshot-full <arquivo.png> <tabId>` · `record-start <tabId>` · `record-stop <arquivo.gif> <tabId>` |
| Depuração | `console <tabId> [padrão]` · `network "<filtro>" <tabId>` ou `network --tab <tabId>` · `response-body <requestId> <tabId>` · `js <código\|@arquivo.js> <tabId>` |
| Lote e JSON | `batch <arquivo.json> <tabId>` · `json @arquivo.json` |
| Sessão CDP | `attach <tabId>` · `detach <tabId>` · `detach-all` |
| Preferências | `settings` · `settings cursor on\|off` · `settings labels on\|off` · `settings notice on\|off` · `settings idle-detach on\|off` · `settings color "#0077CC"` · `settings notice-text "<texto>"` · `settings protected-hosts "<sites a acrescentar>"` · `settings auto-login-hosts "<lista>"` · `settings shortcuts "Nome \| URL; Nome \| URL"` · `settings auto-login-hosts --clear` · `settings reset` |
| Faixa do debugger | `silent-debugger status\|on\|all\|off\|launch` |

Aliases em português (`abrir`, `clicar`, `capturar`, `lote`, etc.) também são aceitos. As respostas são JSON, menos as de `help` e `silent-debugger`, que são texto, e a CLI retorna código de saída `1` em caso de erro. Caminhos de arquivo relativos valem a partir da pasta em que a CLI foi chamada.

O `settings reset` restaura a aparência e mantém as listas de sites e os atalhos. Para esvaziar uma lista, use `--clear` ou `""`. A exceção é a `protected-hosts`: o comando só acrescenta sites a ela, e tirar um é só pelo popup da extensão.

## 5. Códigos de erro

| Erro | Causa | Ação recomendada |
|---|---|---|
| `element-not-found`, `field-not-found` | Nenhum elemento ou campo visível correspondeu ao texto, placeholder ou seletor, nem depois de cerca de 1 segundo de espera | Consulte `find` ou `tree interactive` e utilize o `ref_N`, ou aguarde com `wait`. |
| `select-not-found`, `option-not-found` | Nenhum seletor tem esse nome, ou ele não tem a opção pedida (`availableOptions` traz até 50 nomes); a lista é fechada | Use um dos nomes ou, numa lista longa, acrescente `search`. |
| `element-obscured` | Nenhum ponto do alvo está livre, mesmo depois de rolar até ele (`obscuredBy` informa o que está por cima) | Feche o modal, menu ou overlay (`key Escape`) antes de clicar novamente. |
| `page-error` | O seletor é inválido ou a página quebrou a busca (`message` traz o motivo) | Corrija o seletor ou use `find` e o `ref_N`. |
| `element-not-visible` | O campo ou elemento existe, mas está escondido | Abra a seção, aba ou modal que o contém. |
| `element-disabled` | O botão ou controle continuou desabilitado ou ignorando o ponteiro; nada foi clicado | Preencha o que falta na página ou aguarde com `wait`. |
| `field-not-editable` | O campo está desabilitado ou só de leitura (`reason` informa qual), ou não há campo de texto em foco para o `type`; nada foi digitado | Libere o campo, clique nele antes do `type` ou escolha outro alvo. |
| `point-outside-viewport` | A coordenada do clique está fora da área visível | Clique pelo `ref_N` ou pelo texto, que rolam até o alvo, ou role a página antes. |
| `invalid-value` | O campo não aceita esse valor, como uma data fora do formato, e ficou como estava; em `settings`, a preferência só aceita `on` e `off` | Use o formato indicado em `hint`. |
| `js-exception` | O código do `js` lançou um erro (`message` traz qual) | Corrija o código. |
| `drag-targets-not-visible-together` | Origem e destino não cabem juntos na área visível | Role a página ou reduza o zoom antes de arrastar. |
| `invalid-region` | Região do `zoom` incompleta ou invertida | Use `x0,y0,x1,y1` com `x1 > x0` e `y1 > y0`. |
| `invalid-tab-id`, `invalid-number`, `unknown-command` | Argumento inválido, recusado antes de agir em qualquer aba | Corrija o comando; `help` lista a sintaxe. |
| `invalid-step` | Um passo do lote não tem uma `action` válida (`step` diz qual, e nada foi executado), ou é `batch` ou `reload`, que não valem dentro de um lote | Corrija o passo. |
| `value-required` | `settings <preferência>`, `fill` ou `form-input` sem o valor; nada mudou | Passe o valor. Para esvaziar, use `--clear` numa lista e `""` num campo. |
| `popup-only` | Tentativa de esvaziar a lista `protected-hosts` por comando; nada mudou | Peça ao usuário para tirar o site no popup da extensão, em Preferências. |
| `invalid-host`, `host-list-too-long` | Entrada da lista de sites que nunca casaria (`value` informa qual), ou lista com mais de 2000 caracteres; a lista anterior continua valendo | Use `exemplo.com` ou `*.exemplo.com`, que cobre todos os subdomínios. |
| `body-too-large` | Comando com mais de 2 MB | Divida o lote ou o script. |
| `reply-too-large-or-refused` | A resposta passou do limite da ponte (25 MB) | Capture em `.jpg`, com `scale` menor ou sem página inteira. |
| `ref-not-found` | O `ref_N` foi invalidado após navegação ou mudança no DOM | Execute `tree` ou `find` novamente para obter novas referências. |
| `page-navigated`, `page-navigating` | A página mudou durante o comando; o que faltava dele (clique, teclas ou texto) não foi feito na página nova | Confira a página nova com `screenshot` ou `tree` antes de repetir. |
| `host-protected` | O domínio da página, ou do `iframe` em que a ação cairia, está na lista `protectedHosts` (somente leitura) | Cliques e digitação são bloqueados nesse host por configuração. |
| `no-tab` | O `tabId` informado não existe ou foi fechado | Liste com `tabs` ou abra uma nova aba com `open`. |
| `tab-outside-group` | A aba não foi aberta pelo Ghostab nem está num grupo dele; nada foi feito | Abra a página com `open`. Só use `--any-tab` se o usuário pediu para agir naquela aba. |
| `tab-not-created-by-bridge`, `last-tab-in-window` | O `close` só fecha abas abertas pelo Ghostab, e não a última da janela | Deixe a aba aberta ou use `detach`. |
| `tab-not-closed` | A página segurou o fechamento, por exemplo com uma pergunta de saída, num `close` sem o depurador | Repita sem `"cdp": false` ou responda à pergunta no Chrome. |
| `login-not-completed` | O login automático não concluiu a autenticação | Autentique manualmente na aba aberta. |
| `timeout`, `timed-out`, `network-timeout` | Condição de espera não satisfeita dentro do limite | Verifique a tela com `screenshot` ou ajuste `timeoutMs`. |
| `timed-out-in-extension` | O tempo limite venceu na extensão | Com `executed: false`, nada foi feito e dá para repetir. Sem ele, a ação já tinha começado: confira a página com `screenshot` ou `tree`. |
| `upload-file-invalid-or-not-allowed` | Arquivo inexistente, fora das pastas permitidas, em diretório oculto ou com nome bloqueado (`.env`, `.key`, `token`, etc.) | Mova o arquivo para uma pasta liberada ou ajuste `GHOSTAB_DIRS`. |
| `bridge-not-running` | O `status` encontrou a ponte parada | Rode `node cli.cjs start`. |
| `bridge-not-started`, `bridge-not-responding`, `port-in-use` | A ponte não subiu, travou, ou quem responde na porta é outra aplicação | Siga o campo `fix` da resposta. |
| `bridge-unreachable` | O sistema não deixou a CLI falar com a ponte, que pode estar no ar; é o que acontece dentro de um sandbox | Rode fora do sandbox ou, no Claude Code, ligue `sandbox.network.allowLocalBinding`. |
| `bridge-connection-lost` | A ponte caiu depois de receber o comando, que pode ter sido executado | Confira a página antes de repetir. |
| `extension-disconnected` | Extensão não conectada à ponte `127.0.0.1:3939` | Verifique se o Chrome está aberto e a extensão ativa em `chrome://extensions`. |
| `screenshot-no-response` | Captura de página inteira não retornou | Use `scroll` combinado com `screenshot` padrão. |

## 6. Comportamento e limites

- **Coordenadas em pixels de CSS:** `screenshot`, `find`, `tree` e `click x,y` usam o mesmo sistema de coordenadas em pixels de CSS.
- **Troca de página:** se o comando anterior deixou outra página a caminho, os que leem a página ou agem nela esperam por ela, até 10 segundos. Quando a troca só começa depois da resposta de uma API, use `wait "<texto>"`.
- **Alvo por texto:** maiúsculas, acentos e espaços repetidos não contam. Vence o texto igual ao pedido, depois o que o contém em palavras inteiras e, só se não houver outro, o que contém parte de uma palavra; "Pedido 1" nunca acerta o "Pedido 10". Entre iguais, vence o que está à vista e habilitado.
- **Espera pelo alvo:** antes de clicar ou preencher, o Ghostab aguarda até cerca de 1 segundo o elemento aparecer e mais 1 segundo ele parar de se mover e ficar habilitado, e procura nele um ponto que receba o clique. Se não houver, rola o alvo para o centro e tenta mais uma vez, o que resolve painéis com rolagem própria e cabeçalhos fixos. Com o ponteiro já no lugar, confere de novo se o alvo continua ali antes de clicar.
- **Preenchimento:** `fill` troca o conteúdo do primeiro campo visível com aquele placeholder, só digita depois de confirmar o foco e devolve em `value` o que ficou no campo. Se o campo estiver coberto, ele recebe o foco sem clique e a resposta traz `obscuredBy`. Em `select`, data, hora, cor e caixas de seleção o valor é gravado direto (data no formato `2026-12-31`). O `type` sem alvo digita no campo em foco e é recusado quando não há um. Num código dividido em caixas, basta mandar o texto inteiro para a primeira.
- **Select do Ant Design:** o `select` rola a lista até achar a opção e prefere o nome exato ao que só contém o texto pedido. Em listas com centenas de opções, `search` é mais rápido.
- **Avisos na tela:** `toasts` lê as notificações e mensagens do Ant Design e, das outras bibliotecas, o que está visível, flutua sobre a página e se anuncia como `alert` ou `status`.
- **Diálogos nativos (`alert`, `confirm`, `prompt`):** `alert` é aceito automaticamente; `confirm` e `prompt` são recusados por padrão e relatados no campo `dialogs`. Para aceitar explicitamente, passe `"onDialog": "accept"` no payload JSON. O aceite vale só para a aba e até o comando seguinte nela; num `batch`, para todos os passos. A pergunta de saída de um formulário não salvo também é aceita, ao navegar e no `close`: o que não foi salvo se perde.
- **Espera por texto:** `wait "<texto>"` só aceita o que está na página atual, não na que está saindo, inclusive dentro de componentes.
- **Página que não termina de carregar:** as ações não ficam presas a ela; respondem com `stillLoading: true`.
- **Digitação `human`:** escreve letra por letra, com pausas, para páginas que reagem a cada tecla. Depois de 12 segundos, o resto do texto vai de uma vez.
- **Rolagem:** `scroll` age como a roda do mouse no meio da tela: rola o painel que está ali e, se ele já chegou ao fim, a página. `scrolled: false` diz que nada se moveu. A quantidade é de 100 em 100 pixels, e sem ela são 300. Um único número a partir de 1 milhão é lido como `tabId`: `scroll down 653206675` rola essa aba.
- **Diretórios permitidos:** capturas e GIFs podem ser salvos na pasta temporária do sistema (`$TMPDIR` e `/tmp` no macOS/Linux; `%TEMP%` no Windows) e nos caminhos configurados em `GHOSTAB_DIRS` (separados por `:` no macOS/Linux ou `;` no Windows). O comando `upload` aceita essas pastas e `~/Downloads` (`%USERPROFILE%\Downloads` no Windows).
- **Ociosidade do CDP:** por padrão, a sessão de depuração é desconectada após 1 minuto sem comandos e reanexada automaticamente no comando seguinte (reiniciando os buffers de console e rede). Os `ref_N` continuam valendo enquanto a página não navegar. A numeração não recomeça na mesma aba, nem depois de um `reload`: um `ref_N` antigo falha em vez de apontar para outro elemento.
- **Paralelismo:** cada aba executa um comando por vez; abas diferentes andam em paralelo, então dois agentes podem trabalhar ao mesmo tempo. O `detach-all` pula as abas com comando em andamento e as lista em `busyTabs`. Quando um comando estoura o tempo, a aba é liberada assim que ele para, ou em 5 segundos.
- **Um Chrome por vez:** se a extensão estiver ativa em dois perfis, os comandos se dividem entre eles. Deixe-a ligada em um só.
- **Sem repetição:** a CLI só reenvia um comando quando a ponte não estava no ar. Se o tempo vencer ou o cliente for encerrado (`Ctrl+C`), um comando que ainda esperava a vez não é executado e o `batch` para no passo em andamento.
- **Atalhos de edição:** `ctrl` ou `cmd` com `a`, `c`, `x`, `v` e `z` funcionam em qualquer sistema. Copiar, recortar e colar usam a sua área de transferência.
- **Escopo:** não opera dentro de `iframe` nem em janelas nativas do sistema operacional (para envio de arquivos, utilize `upload`).
