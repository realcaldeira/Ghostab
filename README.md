<p align="center">
  <img src="icon128.png" width="112" height="112" alt="Logo do Ghostab: um fantasma sobre a janela de um navegador, com um ponteiro">
</p>

<h1 align="center">Ghostab</h1>

<p align="center">
  <b>Automação no seu Chrome já aberto, em abas próprias e em segundo plano.</b><br>
  macOS · Windows · Linux · Google Chrome · Node.js 18+ · versão 1.0.0
</p>

---

Extensão de Chrome e CLI sem dependências externas para automatizar o **seu Chrome já aberto**, aproveitando os seus logins, em abas isoladas num grupo próprio e em segundo plano. Você continua trabalhando normalmente na sua aba enquanto seus scripts abrem telas, clicam, preenchem formulários, tiram prints e gravam GIFs na aba do Ghostab.

- **Clique real via CDP interno do Chrome:** dispara no centro do elemento, esperando a animação assentar e recusando clicar se houver outro elemento cobrindo o alvo (`element-obscured`).
- **Feedback visual na página:** ponteiro animado, rótulo da ação, borda e aviso configuráveis.
- **Travas de segurança:** lista de sites só de leitura (`protectedHosts`), `confirm`/`prompt` recusados por padrão, mascaramento de segredos em logs/respostas e restrição de pastas para capturas e uploads.
- **Zero dependências externas:** não requer Playwright, Cypress, navegador embutido nem porta de depuração remota (`--remote-debugging-port`).

### Em números (bancada local em macOS arm64 · Chrome 159 · Node 26)

| Resultado | O que significa |
|---:|---|
| **61 de 61** | checagens aprovadas em bancada local com a aba em segundo plano |
| **470 ms** | mediana para 8 ações + 1 print em um único `batch` (9 rodadas) |
| **6,8 ms** | mediana para ler a árvore de elementos interativos (`tree interactive`) |
| **0,52 px** | desvio máximo no centro de 3 alvos (incluindo botão `14×14 px`) |
| **3 de 3** | recusa de cliques em elemento coberto (`element-obscured`) e acerto em botão em movimento (`250 ms`) |

Detalhes completos em [Desempenho e comparação](#desempenho-e-comparação).

## Requisitos

- **macOS**, **Windows** ou **Linux** com Google Chrome (ou Chromium no Linux).
- [Node.js](https://nodejs.org) 18 ou mais novo. Confira com `node --version`.
- Permissão para carregar extensão sem compactação no modo de desenvolvedor do Chrome.

## Instalação (cerca de 2 minutos)

1. Clone o repositório:

   ```sh
   git clone https://github.com/realcaldeira/Ghostab.git
   cd Ghostab
   ```

2. No Chrome, abra `chrome://extensions`, ative **Modo do desenvolvedor** (canto superior direito) e clique em **Carregar sem compactação**, escolhendo a pasta clonada.
3. Fixe o ícone do Ghostab na barra de extensões do Chrome.
4. No terminal, dentro da pasta:

   ```sh
   npm start
   ```

   Deve retornar `"ready": true`. Se retornar `"ready": false`, o campo `fix` indica o que falta.

O ID da extensão é determinístico (definido pela chave pública em `manifest.json`), funcionando igual em qualquer máquina sem configuração adicional.

## Comandos úteis

```sh
node cli.cjs start                          # sobe a ponte local e valida a extensão
node cli.cjs status                         # verifica estado da ponte e conexão
node cli.cjs help                           # imprime o guia completo (CLI.md)
node cli.cjs open "http://localhost:3000"   # abre uma aba no grupo Ghostab
node cli.cjs tabs                           # lista as abas do grupo
node cli.cjs tree <tabId> interactive       # lê a árvore de elementos interativos com ref_N
node cli.cjs click ref_7 <tabId>            # clica no elemento via CDP
node cli.cjs screenshot /tmp/tela.png <tabId>
node cli.cjs settings                       # mostra as preferências atuais
```

A referência completa de comandos, lote (`batch`), gravação de GIF (`record-start` / `record-stop`) e tratamento de erros está em [`CLI.md`](CLI.md).

## Preferências

Configuráveis pelo popup da extensão ou pela linha de comando:

| Preferência | Comando |
|---|---|
| Ponteiro na tela | `node cli.cjs settings cursor on` / `off` |
| Rótulo da ação ("Clicando · Salvar") | `node cli.cjs settings labels on` / `off` |
| Aviso e borda na página | `node cli.cjs settings notice on` / `off` |
| Soltar depuração ociosa (1 min) | `node cli.cjs settings idle-detach on` / `off` |
| Cor do ponteiro e da borda | `node cli.cjs settings color "#0077CC"` |
| Texto do aviso | `node cli.cjs settings notice-text "Ghostab testando"` |
| Sites só de leitura | `node cli.cjs settings protected-hosts "*.empresa.com.br, app.exemplo.com"` |
| Login automático | `node cli.cjs settings auto-login-hosts "localhost, *.homologacao.exemplo.com"` |
| Atalhos no popup | `node cli.cjs settings shortcuts "App local \| http://localhost:3000; Homologação \| https://hml.exemplo.com"` |
| Restaurar padrão | `node cli.cjs settings reset` |

As listas começam vazias. **Antes de usar em ambientes sensíveis, adicione produção em sites só de leitura.** O login automático nunca atua em hosts protegidos. As preferências ficam salvas apenas no `chrome.storage.local` do seu navegador.

## Pastas liberadas para prints, GIFs e upload

Por padrão:
- **Prints e GIFs:** pasta temporária do sistema (`$TMPDIR` e `/tmp` no macOS/Linux; `%TEMP%` no Windows).
- **Uploads:** as mesmas pastas + `~/Downloads` (`%USERPROFILE%\Downloads` no Windows).

Para liberar diretórios extras, defina `GHOSTAB_DIRS` antes de subir a ponte:

**macOS / Linux (zsh/bash):**

```sh
export GHOSTAB_DIRS="$HOME/projetos/prints:$HOME/evidencias"
node cli.cjs start
```

**Windows (PowerShell):**

```powershell
$env:GHOSTAB_DIRS = "C:\meu-projeto\prints;D:\evidencias"
node cli.cjs start
```

Para separar abas por assunto, use `--group "nome"` nos comandos ou defina a variável `GHOSTAB_GROUP`.

## Esconder a faixa "começou a depurar este navegador"

O Chrome exibe um banner informativo quando uma extensão usa `chrome.debugger` (ele desaparece sozinho após 1 minuto de ociosidade). Se quiser iniciar o Chrome sem a faixa:

```sh
node cli.cjs silent-debugger on
```

- **macOS:** cria o app atalho `~/Applications/Chrome Ghostab.app`. Encerre o Chrome (`Cmd+Q`) e abra pelo atalho ou com `node cli.cjs silent-debugger launch`.
- **Linux:** cria `~/.local/share/applications/chrome-ghostab.desktop`. Feche o Chrome e abra pelo atalho ou com `node cli.cjs silent-debugger launch`.
- **Windows:** cria o atalho `Chrome Ghostab (sem faixa)` na Área de Trabalho (ou aplica a todos os atalhos com `silent-debugger all`).

Para conferir o estado ou remover:

```sh
node cli.cjs silent-debugger status
node cli.cjs silent-debugger off
```

> Com a flag `--silent-debugger-extension-api` ativa, qualquer extensão com permissão `debugger` pode depurar abas sem exibir a faixa.

## Segurança

- A ponte (`bridge.cjs`) escuta somente em `127.0.0.1:3939`, exige header `Host` exato e valida `Origin` da extensão em `/poll` e `/reply`, mas **não usa senha**: qualquer processo local na sua máquina pode enviar comandos. Não deixe a ponte rodando em máquina compartilhada.
- Como a automação opera com a sua sessão autenticada do Chrome, use dados fictícios em ambientes de teste e cadastre produção em `protected-hosts`.
- O comando `upload` recusa diretórios ocultos e arquivos com nomes de segredo (`.env`, `.pem`, `.key`, `id_rsa`, `credentials`, `token`, etc.).

## Desempenho e comparação

### Bancada local e tempos medidos

Medidos localmente em **macOS arm64**, **Google Chrome for Testing 159** e **Node.js 26.13.0**, com a aba do Ghostab operando em segundo plano (`active: false`):

| Operação (9 rodadas) | Mediana | Mínimo | Máximo |
|---|---:|---:|---:|
| `batch` com 8 ações + 1 print | **470,2 ms** | 433,7 ms | 478,8 ms |
| Árvore interativa (`tree interactive`) | **6,8 ms** | 6,1 ms | 19,6 ms |
| Busca por texto sem acento (`find`) | **6,0 ms** | 5,4 ms | 11,7 ms |
| Captura de tela (`screenshot`, aguardando quadro estável) | **140,1 ms** | 133,6 ms | 165,8 ms |

| Suíte local | O que valida | Resultado |
|---|---|---:|
| Precisão (3 rodadas) | centro em 3 alvos (incl. `14×14 px`, desvio máx. `0,52 px`), busca sem acento, botão coberto recusado (`3/3`), botão deslizando por `250 ms` acertado (`3/3`), formulário (`input`, `select`, `checkbox`) | **27 / 27** |
| Comandos gerais | `ping`, `open`, `tabs`, `groups`, `navigate`, `back`, `forward`, `upload`, `scroll`, `screenshot`, `zoom`, `screenshot-full`, `wait-for-network`, `console`, `network`, `detach`, `close` | **16 / 16** |
| Segurança e travas | mascaramento de `access_token`/`Bearer` em `response-body`, `alert` aceito, `confirm`/`prompt` recusados por padrão, bloqueio de `.env` no `upload`, bloqueio de pasta proibida no `screenshot`, bloqueio `host-protected` | **7 / 7** |
| Visual e gravação | preferências de aparência e gravação de GIF (`GIF89a`) via `record-start`/`record-stop` | **2 / 2** |
| Benchmark de lote | 9 rodadas consecutivas de 8 ações + 1 print em uma ida e volta | **9 / 9** |
| **Total** | | **61 / 61** |

### Ghostab x Claude in Chrome

| Critério | Ghostab | Claude in Chrome | Destaque |
|---|---|---|:---:|
| Execução em lote (8 ações + print) | mediana **470 ms** em uma ida e volta (`batch`) | suporta lote por referência de elemento | **Ghostab** |
| Árvore de elementos interativos | mediana **6,8 ms** com `ref_N` reutilizável | suportado (`read_page`) | **Ghostab** |
| Busca de elementos (`find`) | palavras-chave normalizadas sem acento (**6,0 ms**) | busca semântica em linguagem natural | Depende do uso |
| Botão coberto por overlay/painel | recusa com `element-obscured` indicando o bloqueador (**3/3**) | não verifica sobreposição antes do clique | **Ghostab** |
| Botão em movimento (`250 ms`) | aguarda estabilizar antes de clicar (**3/3**) | não aguarda estabilização da animação | **Ghostab** |
| Diálogos `alert`, `confirm` e `prompt` | tratados automaticamente sem travar, com relato em `dialogs` | recomenda evitar pois podem travar a extensão | **Ghostab** |
| Entrega de screenshots | grava em arquivo em disco (`$TMPDIR` / `GHOSTAB_DIRS`) | retorna diretamente na conversa | **Claude in Chrome** |
| Recursos exclusivos | `protectedHosts`, `autoLoginHosts`, `screenshot-full`, Select do Ant Design, CLI multiplataforma independente | extensão oficial na Chrome Web Store, `upload_image`, `resize_window`, atalhos nativos | Depende do uso |
| Instalação e manutenção | Node.js 18+, modo desenvolvedor e ponte local `127.0.0.1:3939` | instalação direta pela Chrome Web Store | **Claude in Chrome** |

### Avaliação pelo Google Decision 1 (`gemini-decision-1`)

As perguntas fechadas abaixo foram avaliadas pelo modelo **Google Decision 1** (`gemini-decision-1`) diretamente sobre os resultados medidos na bancada local acima e nas capacidades implementadas em cada extensão:

#### Comparativo ferramenta por ferramenta

| Pergunta | Resposta | Confiança |
|---|---|---:|
| Tem equivalente ao `navigate` do Claude in Chrome, com voltar e avançar? | Sim | 98% |
| Tem equivalente ao `read_page`, com `ref` reutilizável e filtro de interativos? | Sim | 99% |
| A busca `find` funciona com busca semântica como a do Claude in Chrome? | Não | 98% |
| Cobre cliques (simples, duplo, triplo, direito), teclado, rolagem, hover e arrastar? | Sim | 99% |
| Tem print, zoom por região, página inteira, GIF, JavaScript, console, rede e upload? | Sim | 98% |
| Executa vários passos numa única ida e volta via lote (`batch`)? | Sim | 97% |
| Entrega o print diretamente na conversa do mesmo jeito que o Claude in Chrome? | Não | 98% |
| Tem recursos de segurança e controle que o Claude in Chrome não tem? | Sim | 99% |
| Com o alvo coberto por um painel ou em movimento, o Ghostab é mais seguro e confiável? | Sim | 98% |
| Em facilidade de instalação e manutenção para o usuário comum, o Claude in Chrome é melhor? | Sim | 98% |
| Grau de equivalência funcional em relação ao Claude in Chrome | **Muito alta** | 55% *(Alta + Muito alta: 94%)* |

#### Escolha por cenário

| Cenário | Escolha | Confiança |
|---|---|---:|
| Automação e testes locais em equipe no Chrome do desenvolvedor (via CLI multiplataforma) | **Ghostab** | 93% |
| Uso geral por qualquer pessoa no dia a dia, sem configurar Node.js ou modo desenvolvedor | **Claude in Chrome** | 98% |

#### Precisão e maturidade operacional

| Pergunta | Resposta | Confiança |
|---|---|---:|
| Os resultados medidos localmente sustentam o uso diário para testes automatizados de tela? | Sim | 93% |
| Evita cliques errados quando o alvo está coberto ou em movimento? | Sim | 99% |
| Gera evidências suficientes para auditar testes (print, zoom, GIF, console e rede com mascaramento)? | Sim | 98% |
| Cobre conteúdo dentro de `iframe` e caixas nativas do sistema operacional? | Não | 99% |
| Nível de precisão para automação de tela | **Alto** | 98% |
| Grau de maturidade operacional | **Produção / Uso diário** | 89% *(Produção: 47% · Uso diário: 42%)* |

## Limites conhecidos

- Não entra em elementos dentro de `iframe` nem interage com diálogos nativos do sistema operacional (para envio de arquivos, use `upload`).
- Um comando por vez na mesma aba.
- Não é um framework de asserções: devolve dados estruturados (JSON), capturas e registros de rede/console para quem orquestra os testes.

## Atualizar e testar

Depois de `git pull`, recarregue a extensão direto pelo terminal:

```sh
node cli.cjs reload
```

Para rodar os testes unitários locais (usando o runner nativo do Node.js, sem dependências):

```sh
npm test
```

## Problemas comuns

| Sintoma | O que fazer |
|---|---|
| `"ready": false` e `extension-disconnected` | Confira se o Chrome está aberto e se o Ghostab está ativo em `chrome://extensions`. Recarregue o cartão da extensão. |
| `a porta 3939 já está em uso` | Já existe uma ponte rodando em `127.0.0.1:3939`. Reaproveite-a. |
| `host-protected` | O domínio está na lista de sites só de leitura. Altere apenas se for ambiente de teste. |
| `image-path-not-allowed` | O destino do print não está na pasta temporária nem em `GHOSTAB_DIRS`. |
| Faixa de depuração visível | Comportamento padrão do Chrome sem `silent-debugger`; some automaticamente após 1 minuto ocioso. |

## Estrutura dos arquivos

| Arquivo | Papel |
|---|---|
| `manifest.json` | Declaração MV3 da extensão (permissões, ícones, ID determinístico) |
| `background.js` | Service worker: polling da ponte, preferências, histórico e travas |
| `actions.js` | Ações de navegação, clique, preenchimento, captura, lote e seleção |
| `cdp.js` | Camada do Chrome DevTools Protocol (mouse, teclado, rede, console, dialogs) |
| `accessibility.js` | Árvore de acessibilidade e busca com referências `ref_N` |
| `cursor.js` | Ponteiro animado, borda e aviso injetados na página |
| `page.js` | Utilitário injetado na página para manipulação por `ref_N` |
| `recorder.js` | Captura de quadros e codificador GIF89a puro em JavaScript |
| `popup.html`, `popup.css`, `popup.js` | Interface do popup da extensão |
| `panel.html`, `panel.js` | Canal auxiliar da página da ponte |
| `bridge.cjs` | Ponte HTTP local (`127.0.0.1:3939`) com validação de caminhos e fila |
| `cli.cjs` | Cliente de linha de comando multiplataforma |
| `silent-debugger.cjs` | Gerenciador multiplataforma da flag `--silent-debugger-extension-api` |
| `silent-debugger.ps1` | Helper PowerShell para atalhos do Chrome no Windows |
| `CLI.md` | Referência de comandos, erros e comportamento da CLI |
| `test/ghostab.test.cjs` | Testes unitários da ponte, CLI e helper multiplataforma |
