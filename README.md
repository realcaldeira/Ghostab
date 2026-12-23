<p align="center">
  <img src="icon128.png" width="112" height="112" alt="Logo do Ghostab: um fantasma sobre a janela de um navegador, com um ponteiro">
</p>

<h1 align="center">Ghostab</h1>

<p align="center">
  <b>Automação no seu Chrome já aberto, em abas próprias e em segundo plano.</b><br>
  macOS · Windows · Linux · Google Chrome · Node.js 18.2+ · versão 1.1.0
</p>

---

Extensão de Chrome e CLI sem dependências externas para automatizar o **seu Chrome já aberto**, aproveitando os seus logins, em abas isoladas num grupo próprio e em segundo plano. Você continua trabalhando normalmente na sua aba enquanto seus scripts abrem telas, clicam, preenchem formulários, tiram prints e gravam GIFs na aba do Ghostab.

- **Clique real via CDP interno do Chrome:** espera o alvo aparecer e a animação assentar, dispara num ponto livre dele, de preferência o centro, e recusa o clique se houver outro elemento por cima (`element-obscured`).
- **Feedback visual na página:** ponteiro animado, rótulo da ação, borda e aviso configuráveis.
- **Travas de segurança:** lista de sites só de leitura (`protectedHosts`), `confirm`/`prompt` recusados por padrão, mascaramento de segredos em logs/respostas e restrição de pastas para capturas e uploads.
- **Zero dependências externas:** não requer Playwright, Cypress, navegador embutido nem porta de depuração remota (`--remote-debugging-port`).

### Em números (versão 1.1.0, bancada local em macOS arm64 · Chrome 160 · Node 26)

| Resultado | O que significa |
|---:|---|
| **130 de 130** | checagens de ponta a ponta aprovadas em Chrome de verdade, com a aba em segundo plano |
| **355 ms** | mediana para 8 ações + 1 print em um único `batch` (45 rodadas) |
| **5,0 ms** | mediana para ler a árvore de elementos interativos (`tree interactive`) |
| **59 ms** | mediana de um clique enquanto outra aba está ocupada; na 1.0.0, 2,9 s |
| **0,44 px** | desvio máximo do centro em 30 cliques, incluindo um botão de `14×14 px` |
| **1%** | ações no elemento errado em páginas montadas por sorteio (12 de 1.152); na 1.0.0, 25% |

Detalhes completos em [Desempenho e comparação](#desempenho-e-comparação). O que mudou desde a 1.0.0 está em [Novidades da 1.1.0](#novidades-da-110).

## Requisitos

- **macOS**, **Windows** ou **Linux** com Google Chrome (ou Chromium no Linux).
- [Node.js](https://nodejs.org) 18.2 ou mais novo. Confira com `node --version`.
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
node cli.cjs stop                           # encerra a ponte local (restart reinicia)
node cli.cjs status                         # verifica estado da ponte e conexão
node cli.cjs help                           # imprime o guia completo (CLI.md)
node cli.cjs open "http://localhost:3000"   # abre uma aba no grupo Ghostab
node cli.cjs tabs                           # lista as abas do Chrome e o grupo de cada uma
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
| Restaurar padrão (mantém as listas de sites e os atalhos) | `node cli.cjs settings reset` |

As listas começam vazias e aceitam `exemplo.com`, `*.exemplo.com` ou uma URL, da qual fica só o host. **Antes de usar em ambientes sensíveis, adicione produção em sites só de leitura.** O login automático nunca atua em hosts protegidos. As preferências ficam salvas apenas no `chrome.storage.local` do seu navegador.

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

Se a ponte já estiver no ar, use `restart` no lugar de `start`.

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

- A ponte (`bridge.cjs`) escuta somente em `127.0.0.1:3939`, exige header `Host` exato e valida `Origin` da extensão nas rotas dela (`/poll`, `/reply` e `/pending`), mas **não usa senha**: qualquer processo local na sua máquina pode enviar comandos. Não deixe a ponte rodando em máquina compartilhada; `node cli.cjs stop` a encerra.
- Como a automação opera com a sua sessão autenticada do Chrome, use dados fictícios em ambientes de teste e cadastre produção em `protected-hosts`.
- O comando `upload` recusa diretórios ocultos e arquivos com nomes de segredo (`.env`, `.pem`, `.key`, `id_rsa`, `credentials`, `token`, `senhas`, etc.).

## Desempenho e comparação

### Tempos medidos: 1.0.0 x 1.1.0

As duas versões rodaram lado a lado em **macOS arm64**, **Google Chrome for Testing 160** e **Node.js 26.15.0**, cada uma no seu Chrome sem janela (`--headless=new`), com a aba em segundo plano (`active: false`) e a ordem alternada a cada rodada. O tempo vai do envio do comando à ponte até a resposta; pela CLI, some cerca de 24 ms da partida do Node.

| Operação (45 rodadas) | 1.0.0, mediana | 1.1.0, mediana | 1.1.0, mínimo a máximo |
|---|---:|---:|---:|
| `batch` com 8 ações + 1 print | 232,8 ms | **355,3 ms** | 316,7 a 388,1 ms |
| Captura de tela (`screenshot`) | 95,2 ms | **91,5 ms** | 77,2 a 105,2 ms |
| Preenchimento (`fill`) | 19,1 ms | **70,3 ms** | 53,1 a 81,4 ms |
| Clique por texto (`click`) | 57,2 ms | **58,6 ms** | 52,4 a 74,0 ms |
| Navegação até carregar (`navigate`) | 33,9 ms | **35,2 ms** | 30,4 a 38,0 ms |
| Árvore interativa (`tree interactive`) | 4,3 ms | **5,0 ms** | 2,2 a 9,0 ms |
| Busca por texto sem acento (`find`) | 3,2 ms | **4,5 ms** | 1,6 a 7,7 ms |
| Tecla (`key`) | 3,2 ms | **4,2 ms** | 1,8 a 10,0 ms |
| Texto da página (`text`) | 2,3 ms | **1,8 ms** | 0,9 a 3,1 ms |

| Situação (mediana) | 1.0.0 | 1.1.0 |
|---|---:|---:|
| Clique com outra aba ocupada por 3 s (5 rodadas) | 2.864,5 ms | **59,2 ms** |
| Clique em alvo que não existe (10 rodadas) | 4,6 ms | **1.032,0 ms** |
| `click` numa página com 24 mil células (10 rodadas) | 105,2 ms | **83,5 ms** |
| `fill` na mesma página | 17,9 ms | **74,6 ms** |
| `tree interactive` na mesma página | 823,7 ms | **818,1 ms** |
| `find` na mesma página | 815,5 ms | **816,9 ms** |

Onde a 1.1.0 é mais lenta, o tempo foi trocado por acerto: o `fill` só digita depois de conferir que o campo continua no lugar e recebeu o foco, e um alvo que não existe é esperado por cerca de 1 segundo, porque pode estar a caminho.

### Acertos: 1.0.0 x 1.1.0

| Teste em Chrome de verdade | 1.0.0 | 1.1.0 |
|---|---:|---:|
| Checagens de ponta a ponta (`npm run test:e2e`) | 23 de 130 | **130 de 130** |
| Fluxos com Ant Design, MUI, Bootstrap, Quill, CodeMirror e React | 9 de 19 | **19 de 19** |
| Cliques e preenchimentos no elemento errado, em páginas montadas por sorteio | 285 de 1.152 | **12 de 1.152** |
| Cliques e preenchimentos recusados com erro, nas mesmas páginas | 108 de 1.152 | **35 de 1.152** |
| Sequências de teclas que entraram num site só de leitura quando a página mudou para ele | 60 de 60 | **0 de 60** |
| Cliques em botão coberto recusados (`element-obscured`) | 10 de 10 | **10 de 10** |
| Cliques certos em botão que desliza por `250 ms` | 10 de 10 | **10 de 10** |

- As checagens de ponta a ponta nasceram de defeitos encontrados na 1.0.0, e algumas usam comandos que ela não tem. O 23 não mede a qualidade geral dela.
- Dos 12 erros que restam nas páginas sorteadas, 5 são textos em linhas de tabela clicáveis por inteiro, em que o teste registra o clique como sendo da linha, e 7 são textos cobertos só por um enfeite (`::after`) da própria moldura.
- Só a bancada de ponta a ponta está no repositório. As outras medições usaram scripts avulsos.

| Suíte de `npm run test:e2e` | O que valida | Resultado |
|---|---|---:|
| Clique, arraste e rolagem | alvo certo entre parecidos, coberto, desabilitado, sob cabeçalho fixo, dentro de web component ou de painel com rolagem; arraste nativo do HTML5 | **45 / 45** |
| Campos e teclado | `fill`, `type` e `key` em campo escondido, travado ou coberto, editor rico, data, etiquetas e código dividido em caixas; atalhos e repetição | **25 / 25** |
| Leitura, seleção e captura | `text`, `find`, `ref_N`, `js`, `toasts`, `select` com lista virtual, `upload`, `screenshot`, `zoom`, página inteira e GIF | **19 / 19** |
| Segurança e travas | site só de leitura diante de clique, tecla, texto, `js`, `upload`, arraste, login e `iframe`; senha e token mascarados; `tabId` inválido recusado | **16 / 16** |
| Espera, navegação e diálogos | página seguinte, página que não termina de carregar, `wait-for-network`, `onDialog` e pergunta de saída | **14 / 14** |
| Abas em paralelo, lote e cancelamento | aba ocupada não segura as outras, `reload` e `detach-all` respeitam o comando em andamento, comando cancelado não é executado | **11 / 11** |
| **Total** | | **130 / 130** |

### Ghostab x Claude in Chrome

| Critério | Ghostab | Claude in Chrome | Destaque |
|---|---|---|:---:|
| Execução em lote (8 ações + print) | mediana **355 ms** em uma ida e volta (`batch`) | suporta lote por referência de elemento | **Ghostab** |
| Árvore de elementos interativos | mediana **5,0 ms** com `ref_N` reutilizável | suportado (`read_page`) | **Ghostab** |
| Busca de elementos (`find`) | palavras-chave normalizadas sem acento (**4,5 ms**) | busca semântica em linguagem natural | Depende do uso |
| Botão coberto por overlay/painel | recusa com `element-obscured` indicando o bloqueador (**10/10**) | não verifica sobreposição antes do clique | **Ghostab** |
| Botão em movimento (`250 ms`) | aguarda estabilizar antes de clicar (**10/10**) | não aguarda estabilização da animação | **Ghostab** |
| Diálogos `alert`, `confirm` e `prompt` | tratados automaticamente sem travar, com relato em `dialogs` | recomenda evitar pois podem travar a extensão | **Ghostab** |
| Entrega de screenshots | grava em arquivo em disco (`$TMPDIR` / `GHOSTAB_DIRS`) | retorna diretamente na conversa | **Claude in Chrome** |
| Recursos exclusivos | `protectedHosts`, `autoLoginHosts`, `screenshot-full`, Select do Ant Design, CLI multiplataforma independente | extensão oficial na Chrome Web Store, `upload_image`, `resize_window`, atalhos nativos | Depende do uso |
| Instalação e manutenção | Node.js 18.2+, modo desenvolvedor e ponte local `127.0.0.1:3939` | instalação direta pela Chrome Web Store | **Claude in Chrome** |

### Avaliação pelo Google Decision 1 (`gemini-decision-1`)

As perguntas fechadas abaixo foram avaliadas pelo modelo **Google Decision 1** (`gemini-decision-1`) sobre a **versão 1.0.0**: os resultados que ela teve na bancada local da época (61 de 61) e as capacidades implementadas em cada extensão. A avaliação não foi refeita na 1.1.0.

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

## Novidades da 1.1.0

- **Clique e preenchimento mais certeiros:** o alvo é esperado por cerca de 1 segundo, encontrado também dentro de web components e de painéis com rolagem, e conferido de novo com o ponteiro já no lugar. Botão ou campo desabilitado e alvo atrás de um véu de carregamento dão erro em vez de um `ok` enganoso.
- **Mais tipos de campo:** o `fill` grava datas, listas e caixas de seleção, troca o texto de editores ricos e distribui códigos divididos em caixas. O `select` acha a opção que só aparece rolando a lista.
- **Abas em paralelo:** cada aba tem a sua fila, então uma ocupada não segura as outras. Um comando cancelado com `Ctrl+C` enquanto esperava a vez não é executado.
- **Sites só de leitura mais protegidos:** o bloqueio vale dentro de `iframe` e quando a página muda no meio do comando, para clique, tecla, arraste, `js`, `upload` e login automático.
- **Segredos fora da tela:** a senha digitada num web component não aparece mais no rótulo da ação, nem o token de uma URL no `console`.
- **Comandos novos:** `stop`, `restart`, `--tab <tabId>` em qualquer lugar da linha, `drag` por `ref_N` ou coordenada e `settings <lista> --clear`. O `start` avisa em `outdated` quando a ponte ou a extensão no ar é mais antiga que o código.
- **Testes:** 66 de unidade (`npm test`) e 130 checagens de ponta a ponta (`npm run test:e2e`).

**O que muda para quem vem da 1.0.0:**

- O `fill` leva cerca de 50 ms a mais, e um alvo que não existe só dá erro depois de cerca de 1 segundo.
- O `close` aceita a pergunta "sair da página?", então o que não foi salvo no formulário se perde.
- O `settings reset` mantém as listas de sites e os atalhos, e uma lista só é esvaziada com `--clear` ou `""`; sem valor, o comando é recusado.
- O `status` só consulta: com a ponte parada, responde `bridge-not-running` em vez de subi-la.
- Um `tabId` inválido dá erro em vez de agir na aba do grupo.

## Limites conhecidos

- Não entra em elementos dentro de `iframe` nem interage com diálogos nativos do sistema operacional (para envio de arquivos, use `upload`).
- Um comando por vez na mesma aba; abas diferentes andam em paralelo.
- Um perfil do Chrome por vez: com a extensão ativa em dois, os comandos se dividem entre eles.
- Não é um framework de asserções: devolve dados estruturados (JSON), capturas e registros de rede/console para quem orquestra os testes.

## Atualizar e testar

Depois de `git pull`, reinicie a ponte e recarregue a extensão direto pelo terminal (o `reload` precisa do Modo do desenvolvedor ligado em `chrome://extensions`):

```sh
node cli.cjs restart
node cli.cjs reload
```

Vindo da 1.0.0, o `restart` responde `bridge-outdated`, porque a ponte antiga não sabe encerrar sozinha. Siga essa linha em [Problemas comuns](#problemas-comuns) uma única vez.

Para rodar os testes unitários locais (usando o runner nativo do Node.js, sem dependências):

```sh
npm test
```

Para a bancada de ponta a ponta, que abre um Chrome for Testing isolado (perfil temporário e outras portas, sem tocar no seu Chrome):

```sh
npx @puppeteer/browsers install chrome --path ~/.cache/puppeteer   # só na primeira vez, ou defina CHROME_PATH
npm run test:e2e
```

## Problemas comuns

| Sintoma | O que fazer |
|---|---|
| `"ready": false` e `extension-disconnected` | Confira se o Chrome está aberto e se o Ghostab está ativo em `chrome://extensions`. Recarregue o cartão da extensão. |
| `a porta 3939 já está em uso` | Já existe uma ponte rodando em `127.0.0.1:3939`. Reaproveite-a. |
| `port-in-use` | Outra aplicação responde na porta 3939. Encerre-a e rode `start`. |
| `bridge-unreachable` | O processo que chamou a CLI não tem permissão para conectar na porta 3939, como dentro de um sandbox. Rode fora dele ou, no Claude Code, ligue `sandbox.network.allowLocalBinding`. |
| `bridge-outdated` ao rodar `stop` ou `restart` | A ponte no ar é da versão 1.0.0, que não sabe encerrar sozinha. Encerre o processo uma vez (macOS/Linux: `lsof -ti tcp:3939 -sTCP:LISTEN \| xargs kill`) e rode `start`. |
| `host-protected` | O domínio da página, ou do `iframe` sob o clique, está na lista de sites só de leitura. Altere apenas se for ambiente de teste. |
| `image-path-not-allowed` | O destino do print não está na pasta temporária nem em `GHOSTAB_DIRS`. |
| Faixa de depuração visível | Comportamento padrão do Chrome sem `silent-debugger`; some automaticamente após 1 minuto ocioso. |

## Estrutura dos arquivos

| Arquivo | Papel |
|---|---|
| `manifest.json` | Declaração MV3 da extensão (permissões, ícones, ID determinístico) |
| `background.js` | Service worker: polling da ponte, fila por aba, preferências, histórico e travas |
| `actions.js` | Ações de navegação, clique, preenchimento, captura, lote e seleção |
| `cdp.js` | Camada do Chrome DevTools Protocol (mouse, teclado, rede, console, dialogs) |
| `accessibility.js` | Árvore de acessibilidade e busca com referências `ref_N` |
| `cursor.js` | Ponteiro animado, borda e aviso injetados na página |
| `page.js` | Funções injetadas na página: localizar o alvo, achar o ponto livre, conferir foco e gravar valores |
| `recorder.js` | Captura de quadros e codificador GIF89a puro em JavaScript |
| `popup.html`, `popup.css`, `popup.js` | Interface do popup da extensão |
| `panel.html`, `panel.js` | Canal auxiliar da página da ponte |
| `bridge.cjs` | Ponte HTTP local (`127.0.0.1:3939`) com validação de caminhos e fila |
| `cli.cjs` | Cliente de linha de comando multiplataforma |
| `silent-debugger.cjs` | Gerenciador multiplataforma da flag `--silent-debugger-extension-api` |
| `silent-debugger.ps1` | Helper PowerShell para atalhos do Chrome no Windows |
| `CLI.md` | Referência de comandos, erros e comportamento da CLI |
| `test/*.test.cjs` | Testes unitários da ponte, CLI, extensão e helper multiplataforma |
| `e2e/*.cjs` | Bancada de ponta a ponta em Chromes isolados: páginas de teste, checagens e execução em paralelo |
