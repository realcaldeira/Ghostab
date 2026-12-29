<p align="center">
  <img src="docs/images/cover.png" width="100%" alt="Ghostab · Automação em segundo plano para o Chrome">
</p>

<p align="center">
  <a href="#instalação"><b>Instalação</b></a> &nbsp;·&nbsp;
  <a href="#primeira-automação">Primeira automação</a> &nbsp;·&nbsp;
  <a href="#painel-da-extensão">Painel</a> &nbsp;·&nbsp;
  <a href="#desempenho-e-comparação">Desempenho</a> &nbsp;·&nbsp;
  <a href="#rust-vs-nodejs">Rust vs Node.js</a> &nbsp;·&nbsp;
  <a href="CLI.md">Guia da CLI</a> &nbsp;·&nbsp;
  <a href="#segurança">Segurança</a>
</p>

# Você fica na sua aba. O Ghostab trabalha na dele.

O Ghostab conecta o terminal ao **Chrome que você já usa**, com suas sessões abertas. Ele trabalha em um grupo de abas separado, onde pode preencher formulários, clicar, tirar capturas e gravar GIFs enquanto você usa o navegador.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/demo-still.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/demo-dark.webp">
  <img src="docs/images/demo-light.webp" width="100%" alt="Gravação do Ghostab preenchendo um formulário de pedido em 7 passos: cliente, data, frete, cupom, recado, caixa de seleção e o botão Enviar pedido. No fim, a página mostra Pedido enviado.">
</picture>

<sub>Gravação da versão 1.1.0 em uma aba real. A faixa inferior identifica cada passo do pedido.</sub>

## Instalação

Você precisa do Chrome (ou Chromium no Linux), do [Node.js](https://nodejs.org) **18.2 ou mais recente** e de permissão para carregar extensões no modo de desenvolvedor. Funciona no macOS, Windows e Linux, sem pacotes extras.

1. Baixe o projeto e entre na pasta.

   ```sh
   git clone https://github.com/realcaldeira/Ghostab.git
   cd Ghostab
   ```

2. No Chrome, abra `chrome://extensions`, ative **Modo do desenvolvedor** e clique em **Carregar sem compactação**. Escolha a pasta do projeto e fixe o ícone do Ghostab na barra de extensões.
3. Inicie a ponte local pelo terminal.

   ```sh
   npm start
   ```

Quando aparecer `"ready": true`, a extensão está conectada. Se aparecer `"ready": false`, confira a orientação em `fix` ou consulte [Problemas comuns](#problemas-comuns).

A chave pública em `manifest.json` mantém o mesmo ID de extensão em todas as máquinas.

### Primeira automação

Imagine um formulário de teste com um campo **Nome** e um botão **Salvar**. Com sua aplicação rodando, abra a página em um grupo próprio. Troque o endereço pelo da sua aplicação.

```sh
node cli.cjs open "http://localhost:3000" --group "checkout"
```

Copie o `tabId` que o comando devolver e use no lugar de `123`. O primeiro comando lista os elementos interativos para você ajustar os nomes dos alvos.

```sh
node cli.cjs tree 123 interactive
node cli.cjs fill "Nome" "Marina" 123
node cli.cjs click "Salvar" 123
node cli.cjs screenshot /tmp/pedido.png 123
```

No PowerShell do Windows, use `"$env:TEMP\pedido.png"` como destino da captura. Consulte as [pastas liberadas](#pastas-liberadas-para-prints-gifs-e-upload) para salvar em outro lugar.

## Painel da extensão

A **Visão geral** reúne abas, sessões, atalhos e ações recentes. Em **Aparência**, teste a cor do ponteiro, a borda e o texto do aviso na prévia.

<table>
<tr><th width="50%">Visão geral · Tema escuro</th><th width="50%">Aparência · Tema claro</th></tr>
<tr>
<td valign="top"><img src="docs/images/overview.png" width="100%" alt="Duas abas conectadas, atalhos para Loja e Pedidos e histórico de preenchimento, clique e captura."></td>
<td valign="top"><img src="docs/images/appearance.png" width="100%" alt="Prévia de um clique em Salvar com seletor de cor, texto do aviso e controles de animação."></td>
</tr>
</table>

<sub>Capturas da extensão em um perfil de teste na porta 3959. A ponte usa a porta 3939 por padrão.</sub>

## Como ele trabalha

- **Clica de verdade.** O clique sai pelo CDP interno do Chrome. Ele espera o alvo aparecer e a animação assentar, dispara num ponto livre do alvo, de preferência o centro, e recusa se houver outro elemento por cima (`element-obscured`).
- **Mostra o que está fazendo.** Ponteiro animado, rótulo da ação, borda e aviso aparecem na página, e tudo isso é configurável.
- **Tem travas.** Há uma lista de sites só de leitura (`protectedHosts`), `confirm` e `prompt` são recusados por padrão, segredos saem mascarados em logs e respostas, e capturas e uploads só usam as pastas liberadas.
- **Não traz mais nada junto.** Dispensa Playwright, Cypress, navegador embutido e porta de depuração remota (`--remote-debugging-port`).

## Comandos úteis

| Quero… | Comando |
|---|---|
| Consultar a conexão | `node cli.cjs status` |
| Manter o cliente aberto entre comandos | `node cli.cjs session` |
| Listar abas e grupos | `node cli.cjs tabs` |
| Clicar pela referência mostrada por `tree` | `node cli.cjs click ref_7 123` |
| Ver preferências | `node cli.cjs settings` |
| Fechar a aba de teste | `node cli.cjs close 123` |
| Encerrar a ponte | `node cli.cjs stop` |
| Abrir a ajuda no terminal | `node cli.cjs help` |

A referência completa de comandos, lote (`batch`), gravação de GIF (`record-start` / `record-stop`) e tratamento de erros está em [`CLI.md`](CLI.md).

### Sessão persistente

Use uma sessão quando o próximo comando depender da resposta anterior. O Node continua aberto, reaproveita a conexão HTTP com a ponte e devolve uma resposta por vez. Se já conhece todos os passos, também pode enviá-los juntos em um [lote](CLI.md#3-execução-em-lote-batch).

Execute `node cli.cjs session` e envie uma lista JSON de argumentos por linha, com os números entre aspas.

```jsonl
["ping"]
["tabs"]
```

Em um script Node.js, use o `tabId` da resposta para continuar na mesma aba. O exemplo abaixo usa a sintaxe de módulos ES a partir da raiz do projeto.

```js
import { createSession } from "./cli.cjs";

const session = createSession();
try {
  const page = await session.run(["open", "http://localhost:3000"]);
  if (page.error) throw new Error(page.error);
  const tree = await session.run(["tree", String(page.tabId), "interactive"]);
  process.stdout.write(JSON.stringify(tree) + "\n");
} finally {
  await session.close();
}
```

Ao fechar a entrada do terminal ou chamar `close()`, a sessão termina os pedidos já aceitos e libera a conexão. A ponte e as abas continuam abertas. Veja [formatos e erros da sessão](CLI.md#sessão-persistente).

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

As listas começam vazias e aceitam `exemplo.com`, `*.exemplo.com` ou uma URL, da qual fica só o host. O login automático nunca atua em hosts protegidos. As preferências ficam salvas apenas no `chrome.storage.local` do seu navegador.

> [!IMPORTANT]
> Antes de usar em ambientes sensíveis, adicione produção em sites só de leitura.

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

> [!CAUTION]
> Com a flag `--silent-debugger-extension-api` ativa, qualquer extensão com permissão `debugger` pode depurar abas sem exibir a faixa.

## Segurança

> [!WARNING]
> A ponte **não usa senha**: qualquer processo local na sua máquina pode enviar comandos. Não a deixe rodando em máquina compartilhada; `node cli.cjs stop` a encerra.

- A ponte (`bridge.cjs`) escuta somente em `127.0.0.1:3939`, exige header `Host` exato e valida `Origin` da extensão nas rotas dela (`/poll`, `/reply` e `/pending`).
- Como a automação opera com a sua sessão autenticada do Chrome, use dados fictícios em ambientes de teste e cadastre produção em `protected-hosts`.
- O comando `upload` recusa diretórios ocultos e arquivos com nomes de segredo (`.env`, `.pem`, `.key`, `id_rsa`, `credentials`, `token`, `senhas`, etc.).

## Desempenho e comparação

[Tela](#capturas-de-tela) · [Página inteira](#captura-de-página-inteira) · [PNGs](#tamanho-dos-pngs) · [GIFs](#gravação-de-gifs) · [Sessão e ponte](#sessão-e-comunicação-com-a-extensão) · [Rust vs Node.js](#rust-vs-nodejs) · [Automações](#automações)

Cada gráfico usa a referência do próprio ensaio. Abra as tabelas abaixo das imagens para conferir os tempos, os tamanhos e as condições de teste.

### Capturas de tela

A mediana para salvar um PNG da área visível caiu de **101,9 para 41,7 ms**. São **59% menos tempo** para obter a mesma imagem. O gráfico mostra a primeira rodada de otimizações. A [captura de página inteira](#captura-de-página-inteira) foi otimizada em seguida, em um ensaio separado.

<img src="docs/images/capture-times.svg" width="100%" alt="Medianas antes e depois em ms. PNG de 101,9 para 41,7. Após mudança de tela de 103,0 para 45,4. JPEG de 108,8 para 47,6. Zoom de 125% de 109,6 para 51,5. Recorte de 109,5 para 56,6. Página inteira de 134,9 para 133,2.">

**Qualidade.** Os 270 pares de arquivos foram idênticos byte a byte. A comparação pixel a pixel dos 225 pares em PNG também encontrou zero diferenças.

**Como medimos.** Usamos páginas locais em abas de segundo plano no Chrome for Testing 160. Após três rodadas de aquecimento, alternamos a ordem das versões em 45 rodadas por cenário. O tempo inclui a passagem pela ponte e a gravação em disco. Os resultados podem variar conforme a máquina e a página.

### Captura de página inteira

O comando `screenshot-full` usa a compressão rápida de PNG do Chrome. Em uma página de 5.021 pixels de altura, a mediana caiu de **213,6 para 134,5 ms**. O teste incluiu a gravação em disco e a conferência do rodapé.

<img src="docs/images/full-page-times.svg" width="100%" alt="O tempo de captura de página inteira caiu entre 23,8% e 42,1%. Na página longa, a economia foi de 37,0%.">

<details>
<summary><b>Tempos antes e depois nos sete cenários</b></summary>

| Cenário | Antes | Depois | Redução do tempo |
|---|---:|---:|---:|
| PNG de 1.440 × 1.621 px | 123,3 ms | **93,9 ms** | 23,8% |
| Mudança no topo e no rodapé | 130,0 ms | **93,6 ms** | 28,0% |
| Página longa de 1.440 × 5.021 px | 213,6 ms | **134,5 ms** | 37,0% |
| Lista com 90 linhas de texto | 158,4 ms | **91,8 ms** | 42,1% |
| Imagem com ruído sintético | 213,6 ms | **128,4 ms** | 39,9% |
| Zoom de 125% | 173,8 ms | **128,2 ms** | 26,2% |
| JPEG com qualidade de 90% | 135,4 ms | **98,7 ms** | 27,1% |

</details>

**Qualidade.** Em 45 rodadas alternadas por cenário, os 270 pares de PNGs mantiveram as mesmas dimensões e os mesmos pixels. Os 45 pares de JPEGs foram idênticos byte a byte.

**Espaço em disco.** Na primeira otimização, o PNG da página longa passou de 739 kB para 2,77 MB. A [otimização seguinte](#tamanho-dos-pngs) reduziu o arquivo para 1,34 MB. Em lotes, o Ghostab mantém a compressão padrão. Se o PNG rápido ultrapassar 24 MiB em Base64, o Ghostab repete a captura com a compressão padrão para deixar espaço para os demais dados da resposta.

### Tamanho dos PNGs

A ponte pode compactar o PNG antes de salvá-lo. Em 405 capturas, o volume total caiu de **634,8 MB para 481,5 MB** (24,2% menos). Os 405 pares mantiveram as mesmas dimensões e os mesmos pixels. Em 360 deles o arquivo ficou menor. Os outros 45 permaneceram idênticos byte a byte.

<img src="docs/images/png-savings.svg" width="100%" alt="A página de 5.021 px teve a maior redução, de 51,8%. O tamanho do arquivo com ruído sintético permaneceu igual.">

<details>
<summary><b>Tamanho e tempo de gravação dos PNGs antes e depois</b></summary>

| Cenário | Antes | Depois | Economia | Tempo antes → depois |
|---|---:|---:|---:|---:|
| Área visível | 483,8 kB | **257,6 kB** | 46,7% | 42,2 → 39,2 ms |
| Área visível após alteração | 483,8 kB | **257,6 kB** | 46,7% | 57,1 → 39,0 ms |
| Recorte de 500 × 300 px | 79,7 kB | **48,0 kB** | 39,8% | 47,3 → 29,6 ms |
| Página inteira de 1.621 px de altura | 1.062,5 kB | **573,6 kB** | 46,0% | 93,1 → 73,1 ms |
| Mudança no topo e no rodapé | 1.058,9 kB | **571,9 kB** | 46,0% | 90,7 → 73,0 ms |
| Página longa de 5.021 px de altura | 2.771,5 kB | **1.336,3 kB** | 51,8% | 131,0 → 121,1 ms |
| Página inteira com zoom de 125% | 1.198,5 kB | **712,0 kB** | 40,6% | 133,7 → 114,3 ms |
| Lista com 90 linhas de texto | 1.222,8 kB | **1.196,8 kB** | 2,1% | 103,0 → 93,1 ms |
| Ruído sintético em canvas | 5.746,0 kB | 5.746,0 kB | 0% | 127,3 → 129,1 ms |

</details>

**Como medimos.** Esta comparação usa como base a versão já otimizada para captura de página inteira. A tabela mostra as medianas de 45 rodadas por cenário em dois perfis isolados do Chrome. Alternamos a ordem das versões e medimos da chamada à ponte até a resposta após a gravação em disco. O ensaio de controle com JPEG produziu 45 pares idênticos byte a byte.

**Quando se aplica.** Em páginas estáveis, o Ghostab reduz a espera pela renderização e a ponte recomprime os dados do PNG em blocos paralelos. Se a tentativa exceder 24 ms ou não reduzir o arquivo, a ponte grava o original. Lotes, páginas com canvas ou vídeo e imagens com mais de 24 MiB de dados descompactados ficam fora da recompressão.

### Gravação de GIFs

Em um painel que atualiza só o número do pedido, o GIF passou de **945,9 kB para 122,8 kB**. Depois do primeiro quadro, o Ghostab grava apenas o retângulo que contém as mudanças. Quando a tela inteira muda, a economia de espaço é menor.

<img src="docs/images/gif-savings.svg" width="100%" alt="A tela estática economizou 36,6% em tempo e 87,4% em espaço. A atualização da lista toda economizou 34,3% em tempo e 14% em espaço.">

<details>
<summary><b>Tempo de gravação e tamanho dos GIFs antes e depois</b></summary>

| Cenário | Fluxo antes → depois | Tempo economizado | GIF antes → depois | Espaço economizado |
|---|---:|---:|---:|---:|
| Mudança localizada | 3,88 → **2,51 s** | 35,3% | 945,9 → **122,8 kB** | 87,0% |
| Tela estática | 3,89 → **2,47 s** | 36,6% | 944,4 → **118,9 kB** | 87,4% |
| Lista inteira atualizada | 3,91 → **2,57 s** | 34,3% | 975,3 → **839,0 kB** | 14,0% |

</details>

**Qualidade.** Os 21 pares de GIFs mantiveram os oito quadros de 1.280 × 673 px. Comparamos os 168 pares de quadros após a decodificação no Chrome e todos os pixels coincidiram. A referência é o GIF da versão anterior, com a mesma paleta de até 256 cores.

<details>
<summary><b>Tempo para finalizar, duração da animação e método de comparação</b></summary>

| Cenário | `record-stop` antes → depois | Só a codificação antes → depois |
|---|---:|---:|
| Mudança localizada | 454,7 → **126,0 ms** | 268,8 → **99,6 ms** |
| Tela estática | 455,5 → **55,8 ms** | 269,6 → **30,8 ms** |
| Lista inteira atualizada | 454,8 → **147,1 ms** | 268,8 → **122,1 ms** |

**Medição.** Usamos dois perfis isolados do Chrome com páginas locais em segundo plano e o ponteiro da extensão desativado. Depois de um aquecimento, alternamos a ordem das versões em sete rodadas por cenário. As tabelas mostram medianas. O fluxo inclui `record-start`, seis cliques e `record-stop` pela ponte, até o arquivo estar salvo. O tempo de finalização já inclui a codificação.

**Reprodução.** O intervalo entre quadros acompanha o ritmo das ações. Como os cliques terminaram mais cedo, a duração mediana das animações passou de 6,24–6,28 s para 6,00 s. Ao fornecer os mesmos quadros e horários às duas versões, os intervalos e os pixels coincidiram. Repetimos essa verificação com 50 quadros em tamanho original e em meia escala.

</details>

### Sessão e comunicação com a extensão

**Seis cliques passaram de 294,7 para 199,0 ms** com a [sessão persistente](#sessão-persistente) já aberta, uma redução de **32,5%**. Mesmo incluindo a abertura e o encerramento da sessão, a economia foi de 55,3 ms.

<img src="docs/images/node-session.svg" width="100%" alt="De 294,73 ms com um processo por comando para 239,44 ms incluindo a abertura e o encerramento da sessão ou 198,96 ms com a sessão já aberta.">

<details>
<summary><b>Tempos da sessão para seis cliques e um ping</b></summary>

| Operação | Antes | Depois | Redução do tempo |
|---|---:|---:|---:|
| 6 cliques, incluindo abrir e fechar a sessão | 294,73 ms | **239,44 ms** | 18,8% |
| 6 cliques, sessão aberta no script Node.js | 294,73 ms | **198,96 ms** | 32,5% |
| 1 `ping`, sessão aberta no script Node.js | 24,75 ms | **0,39 ms** | 98,4% |

</details>

**Quanto veio da ponte?** A extensão agora recebe vários comandos pela mesma resposta HTTP, renovada a cada 20 segundos ou antes de uma recarga. Para medir esse efeito, mantivemos o cliente aberto nas duas versões e enviamos os mesmos pedidos diretamente à ponte.

<img src="docs/images/bridge-times.svg" width="100%" alt="24 pings em sequência caíram de 6,68 para 4,73 ms. Em paralelo, de 5,09 para 2,43 ms.">

<details>
<summary><b>Tempos da ponte e método dos dois testes</b></summary>

| Comunicação com a extensão | Antes | Depois | Redução do tempo |
|---|---:|---:|---:|
| 24 `ping` em sequência | 6,68 ms | **4,73 ms** | 29,2% |
| 24 `ping` em paralelo | 5,09 ms | **2,43 ms** | 52,4% |

Comparamos a revisão `fbbe3c6` com esta versão em um Apple M6 com Node.js 26.15.0, dois perfis isolados do mesmo Chrome e pontes locais já conectadas. Alternamos a ordem das versões a cada rodada. Os valores são medianas e as porcentagens usam os tempos sem arredondamento.

- **Sessão.** Descartamos 4 rodadas de aquecimento e medimos 24. Antes, cada comando iniciava um processo da CLI. Depois, testamos uma sessão de terminal por sequência e uma sessão mantida no script com `createSession()`. Cada clique aguardou a resposta do anterior. Conferimos o contador da página local em segundo plano, com o ponteiro visual desativado.
- **Ponte.** Descartamos 10 rodadas de aquecimento e medimos 80 sem iniciar processos entre os envios. Cada tempo inclui as 24 respostas. O `ping` mede a comunicação com a extensão, sem renderização ou carregamento de páginas. Os percentuais das duas tabelas não se somam.

</details>

### Rust vs Node.js

**O Ghostab usa Node.js.** Testamos um cliente experimental em Rust com a mesma ponte e a mesma extensão. Abrindo um processo por comando, o Rust reduziu o tempo de seis cliques em **37,1%**. Manter o Node.js aberto reduziu o tempo em **38,5%**.

<img src="docs/images/rust-vs-node.svg" width="100%" alt="Seis cliques em 313,73 ms no Node.js por comando, 238,27 ms em lote, 197,21 ms no cliente Rust e 193,04 ms no Node.js já aberto. Por comando, Rust reduziu o tempo da ajuda em 90,4% e do ping em 84,3%.">

**Por que escolhemos a sessão persistente?** O protótipo em Rust levou **197,21 ms** e o Node.js já aberto levou **193,04 ms**. A diferença de 4,17 ms foi pequena diante da variação entre rodadas. Reutilizar o processo nos permitiu manter a CLI em Node.js. O protótipo cobria apenas parte dos comandos e usava a ponte já conectada.

<details>
<summary><b>Resultados por comando, método e limites da comparação</b></summary>

| Operação | Node.js por comando | Rust por comando | Redução com Rust | Node.js já aberto |
|---|---:|---:|---:|---:|
| Ler a ajuda local (`help`) | 38,99 ms | **3,76 ms** | 90,4% | Não medido |
| Consultar a extensão (`ping`) | 26,76 ms | **4,20 ms** | 84,3% | 1,27 ms |
| Executar 6 cliques em sequência | 313,73 ms | **197,21 ms** | 37,1% | 193,04 ms |

**Como interpretar.** A coluna de redução compara dois clientes que iniciam um processo a cada comando. No mesmo ensaio, os seis cliques em um único `batch` do Node.js levaram **238,27 ms** (24,1% menos tempo). O teste não mede o efeito de reescrever o Ghostab inteiro em Rust.

Medimos a revisão `fbbe3c6` em um Apple M6 com Node.js 26.15.0 e Rust 1.100.1 compilado com otimizações. Alternamos a ordem dos clientes no mesmo perfil isolado do Chrome. Descartamos 4 rodadas de aquecimento e calculamos as medianas de 24 rodadas. Conferimos os 576 cliques medidos pelo contador de uma página local em segundo plano, com o ponteiro visual desativado.

O Node.js já aberto executava os comandos dentro do processo de teste. A [medição da sessão publicada](#sessão-e-comunicação-com-a-extensão) foi feita depois, com outra versão da ponte. Cada tabela tem sua própria referência.

**Capturas de tela.** Excluímos os tempos de captura porque os pixels da página inteira variaram no aquecimento. Não foi possível confirmar ganhos de velocidade ou de tamanho dos PNGs com qualidade equivalente.

</details>

#### E se a codificação de GIFs levasse metade do tempo?

**Esta é uma projeção.** Não implementamos um codificador em Rust. Mantendo as demais etapas constantes, a economia estimada seria de **27,03% a 40,96%** na finalização e de **0,63% a 2,38%** na gravação completa, que inclui seis cliques.

<img src="docs/images/gif-estimates.svg" width="100%" alt="Projeção sem codificador em Rust. A redução estimada no tempo total varia de 0,63% a 2,38%, e na finalização, de 27,03% a 40,96%.">

<details>
<summary><b>Valores e cálculo da projeção</b></summary>

Para cada um dos [21 pares de gravações](#gravação-de-gifs), dividimos metade do tempo de codificação pelo tempo da etapa analisada. A tabela mostra as medianas por cenário.

| Cenário | Economia estimada na finalização (`record-stop`) | Economia estimada no fluxo completo |
|---|---:|---:|
| Mudança localizada | 39,51% | 1,99% |
| Tela estática | 27,03% | 0,63% |
| Lista inteira atualizada | 40,96% | 2,38% |

</details>

### Automações

<img src="docs/images/automation-times.svg" width="100%" alt="Selecionar uma opção economizou 87% do tempo. Clicar economizou 49%, preencher 44%, passar o ponteiro 45% e executar o lote 37%.">

<details>
<summary><b>Tempos por ação antes e depois</b></summary>

| Operação | Antes | Depois | Redução do tempo |
|---|---:|---:|---:|
| Selecionar uma opção | 537,1 ms | **72,2 ms** | 87% |
| Clicar | 67,3 ms | **34,3 ms** | 49% |
| Preencher um campo | 68,4 ms | **38,3 ms** | 44% |
| Passar o ponteiro | 60,5 ms | **33,5 ms** | 45% |
| Executar 8 ações e uma captura em lote | 425,7 ms | **270,2 ms** | 37% |

As medianas desta tabela vêm de um ensaio separado de 45 rodadas por operação, anterior à otimização das capturas. O tempo do lote já inclui a captura daquela etapa.

</details>

**Cobertura.** A suíte inclui 84 testes unitários e 134 checagens de ponta a ponta. Veja [como executar os testes](#atualizar-e-testar).

<details>
<summary><b>O que cada suíte valida</b>, 134 de 134 checagens</summary>
<br>

| Suíte de `npm run test:e2e` | O que valida | Resultado |
|---|---|---:|
| Clique, arraste e rolagem | alvo certo entre parecidos, coberto, desabilitado, sob cabeçalho fixo, dentro de web component ou de painel com rolagem; arraste nativo do HTML5 | **45 / 45** |
| Campos e teclado | `fill`, `type` e `key` em campo escondido, travado ou coberto, editor rico, data, etiquetas e código dividido em caixas; atalhos e repetição | **25 / 25** |
| Leitura, seleção e captura | `text`, `find`, `ref_N`, `js`, `toasts`, `select` com lista virtual, `upload`, `screenshot`, `zoom`, página inteira e reprodução de GIF | **23 / 23** |
| Segurança e travas | site só de leitura diante de clique, tecla, texto, `js`, `upload`, arraste, login e `iframe`; senha e token mascarados; `tabId` inválido recusado | **16 / 16** |
| Espera, navegação e diálogos | página seguinte, página que não termina de carregar, `wait-for-network`, `onDialog` e pergunta de saída | **14 / 14** |
| Abas em paralelo, lote e cancelamento | aba ocupada não segura as outras, `reload` e `detach-all` respeitam o comando em andamento, comando cancelado não é executado | **11 / 11** |
| **Total** | | **134 / 134** |

</details>

## Antes e depois

Comparação histórica entre as versões **1.0.0 e 1.1.0**, anterior às otimizações acima.

<details>
<summary><b>O mesmo pedido nas duas versões</b> · Capturas, passos e resultados</summary>

O mesmo formulário e o mesmo `batch` de 7 passos, uma vez em cada versão. **As duas responderam `ok` nos 7 passos, mas só a 1.1.0 enviou o pedido.**

<table>
<tr><th width="50%">Antes, na 1.0.0</th><th width="50%">Depois, na 1.1.0</th></tr>
<tr>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/form-1.0.0-dark.png"><img src="docs/images/form-1.0.0-light.png" width="100%" alt="Formulário depois da versão 1.0.0: faltam 3 campos para enviar. Entrega está vazia, Frete não foi escolhido, o Cupom tem só o primeiro número e o Recado mistura o texto antigo com o novo."></picture></td>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/form-1.1.0-dark.png"><img src="docs/images/form-1.1.0-light.png" width="100%" alt="Formulário depois da versão 1.1.0: Pedido enviado, com os 6 campos certos."></picture></td>
</tr>
</table>

| Campo | Ficou na 1.0.0 | Ficou na 1.1.0 |
|---|---|---|
| Cliente | Marina Duarte | Marina Duarte |
| Entrega | vazio | **28/12/2026** |
| Frete | Escolha | **Expresso** |
| Cupom, dividido em caixas | só o 4 | **482913** |
| Recado, num editor rico | Texto do pedido anteriorDeixar na portaria.true | **Deixar na portaria.** |
| Conferi o endereço | marcado, mas o `true` também foi digitado no recado | **marcado** |
| Enviar pedido | respondeu `ok` com o botão desabilitado | **pedido enviado** |

A 1.0.0 até conseguia enviar este pedido com o `form-input`, campo por campo e caixa por caixa. O defeito era o `fill` e o `click` responderem `ok` sem ter feito o que foi pedido. A página foi escrita para esta comparação.

<details>
<summary>Ver os 7 passos enviados às duas versões</summary>

```json
{
  "steps": [
    { "action": "fill", "selector": "#cliente", "value": "Marina Duarte" },
    { "action": "fill", "selector": "#entrega", "value": "2026-12-28" },
    { "action": "fill", "selector": "#frete", "value": "Expresso" },
    { "action": "fill", "selector": "#cupom input", "value": "482913" },
    { "action": "fill", "selector": "#recado", "value": "Deixar na portaria." },
    { "action": "fill", "selector": "#aceite", "value": "true" },
    { "action": "click", "text": "Enviar pedido" }
  ]
}
```

Com o JSON salvo em arquivo, o comando é `node cli.cjs batch pedido.json <tabId>`.

</details>

### Quanto cada versão acerta

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/accuracy-dark.svg">
  <img src="docs/images/accuracy-light.svg" width="100%" alt="Acertos da 1.0.0 para a 1.1.0. Cliques e preenchimentos certos em páginas montadas por sorteio: de 66% para 96%. Fluxos com bibliotecas de componentes: de 47% para 100%. Checagens de ponta a ponta: de 18% para 100%. Sequências de teclas barradas num site só de leitura: de 0% para 100%.">
</picture>

Nas páginas montadas por sorteio, as ações no elemento errado caíram de 25% (285 de 1.152) para 1% (12 de 1.152). As checagens de ponta a ponta nasceram de defeitos encontrados na 1.0.0, então os 18% não medem a qualidade geral dela.

### Quanto tempo cada uma leva

| Mediana, em ms | 1.0.0 | 1.1.0 | Na prática |
|---|---:|---:|---|
| Clique com outra aba ocupada por 3 segundos | 2.864,5 | **59,2** | 48 vezes mais rápido |
| Clique numa página com 24 mil células | 105,2 | **83,5** | 21% mais rápido |
| Captura de tela | 95,2 | 91,5 | igual |
| Clique por texto | 57,2 | 58,6 | igual |
| Ler os elementos interativos da página | 4,3 | 5,0 | igual |
| Preencher um campo | **19,1** | 70,3 | 51 ms a mais |
| Lote com 8 ações e 1 print | **232,8** | 355,3 | 123 ms a mais |
| Clicar num alvo que não existe | **4,6** | 1.032,0 | 1 s a mais |

Onde a 1.1.0 é mais lenta, o tempo foi trocado por acerto. O `fill` só digita depois de conferir que o campo continua no lugar e recebeu o foco, e um alvo que não existe é esperado por cerca de 1 segundo, porque pode estar a caminho.

</details>

Tudo foi medido numa bancada local, em Chrome de verdade. O maior desvio em relação ao centro do alvo, em 30 cliques, foi de **0,44 px** nas duas versões, incluindo um botão de `14×14 px`.

<details>
<summary><b>Tempos medidos</b>, 1.0.0 x 1.1.0</summary>
<br>

As duas versões rodaram lado a lado em **macOS arm64**, **Google Chrome for Testing 160** e **Node.js 26.15.0**, cada uma no seu Chrome sem janela (`--headless=new`), com a aba em segundo plano (`active: false`) e a ordem alternada a cada rodada. O tempo vai do envio do comando à ponte até a resposta; pela CLI, some cerca de 24 ms da partida do Node.

| Operação (45 rodadas) | 1.0.0, mediana | 1.1.0, mediana | 1.1.0, mínimo a máximo |
|---|---:|---:|---:|
| `batch` com 8 ações + 1 print | 232,8 ms | 355,3 ms | 316,7 a 388,1 ms |
| Captura de tela (`screenshot`) | 95,2 ms | 91,5 ms | 77,2 a 105,2 ms |
| Preenchimento (`fill`) | 19,1 ms | 70,3 ms | 53,1 a 81,4 ms |
| Clique por texto (`click`) | 57,2 ms | 58,6 ms | 52,4 a 74,0 ms |
| Navegação até carregar (`navigate`) | 33,9 ms | 35,2 ms | 30,4 a 38,0 ms |
| Árvore interativa (`tree interactive`) | 4,3 ms | 5,0 ms | 2,2 a 9,0 ms |
| Busca por texto sem acento (`find`) | 3,2 ms | 4,5 ms | 1,6 a 7,7 ms |
| Tecla (`key`) | 3,2 ms | 4,2 ms | 1,8 a 10,0 ms |
| Texto da página (`text`) | 2,3 ms | 1,8 ms | 0,9 a 3,1 ms |

| Situação (mediana) | 1.0.0 | 1.1.0 |
|---|---:|---:|
| Clique com outra aba ocupada por 3 s (5 rodadas) | 2.864,5 ms | 59,2 ms |
| Clique em alvo que não existe (10 rodadas) | 4,6 ms | 1.032,0 ms |
| `click` numa página com 24 mil células (10 rodadas) | 105,2 ms | 83,5 ms |
| `fill` na mesma página | 17,9 ms | 74,6 ms |
| `tree interactive` na mesma página | 823,7 ms | 818,1 ms |
| `find` na mesma página | 815,5 ms | 816,9 ms |

Onde a 1.1.0 é mais lenta, o tempo foi trocado por acerto: o `fill` só digita depois de conferir que o campo continua no lugar e recebeu o foco, e um alvo que não existe é esperado por cerca de 1 segundo, porque pode estar a caminho.

</details>

<details>
<summary><b>Acertos</b>, 1.0.0 x 1.1.0</summary>
<br>

| Teste em Chrome de verdade | 1.0.0 | 1.1.0 |
|---|---:|---:|
| Checagens de ponta a ponta (`npm run test:e2e`) | 23 de 130 | **130 de 130** |
| Fluxos com Ant Design, MUI, Bootstrap, Quill, CodeMirror e React | 9 de 19 | **19 de 19** |
| Cliques e preenchimentos no elemento errado, em páginas montadas por sorteio | 285 de 1.152 | **12 de 1.152** |
| Cliques e preenchimentos recusados com erro, nas mesmas páginas | 108 de 1.152 | **35 de 1.152** |
| Sequências de teclas que entraram num site só de leitura quando a página mudou para ele | 60 de 60 | **0 de 60** |
| Cliques em botão coberto recusados (`element-obscured`) | 10 de 10 | 10 de 10 |
| Cliques certos em botão que desliza por `250 ms` | 10 de 10 | 10 de 10 |

- As checagens de ponta a ponta nasceram de defeitos encontrados na 1.0.0, e algumas usam comandos que ela não tem. O 23 não mede a qualidade geral dela.
- Dos 12 erros que restam nas páginas sorteadas, 5 são textos em linhas de tabela clicáveis por inteiro, em que o teste registra o clique como sendo da linha, e 7 são textos cobertos só por um enfeite (`::after`) da própria moldura.
- Só a bancada de ponta a ponta está no repositório. As outras medições usaram scripts avulsos.

</details>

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

<details>
<summary><b>Avaliação pelo Google Decision 1</b>, feita na versão 1.0.0</summary>
<br>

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

</details>

## Novidades da 1.1.0

- **Clique e preenchimento mais certeiros:** o alvo é esperado por cerca de 1 segundo, encontrado também dentro de web components e de painéis com rolagem, e conferido de novo com o ponteiro já no lugar. Botão ou campo desabilitado e alvo atrás de um véu de carregamento dão erro em vez de um `ok` enganoso.
- **Mais tipos de campo:** o `fill` grava datas, listas e caixas de seleção, troca o texto de editores ricos e distribui códigos divididos em caixas. O `select` acha a opção que só aparece rolando a lista.
- **Abas em paralelo:** cada aba tem a sua fila, então uma ocupada não segura as outras. Um comando cancelado com `Ctrl+C` enquanto esperava a vez não é executado.
- **Sites só de leitura mais protegidos:** o bloqueio vale dentro de `iframe` e quando a página muda no meio do comando, para clique, tecla, arraste, `js`, `upload` e login automático.
- **Segredos fora da tela:** a senha digitada num web component não aparece mais no rótulo da ação, nem o token de uma URL no `console`.
- **Comandos novos:** `stop`, `restart`, `--tab <tabId>` em qualquer lugar da linha, `drag` por `ref_N` ou coordenada e `settings <lista> --clear`. O `start` avisa em `outdated` quando a ponte ou a extensão no ar é mais antiga que o código.
- **Testes na publicação da 1.1.0:** 66 de unidade (`npm test`) e 130 checagens de ponta a ponta (`npm run test:e2e`).

### Para quem vem da 1.0.0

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
# só na primeira vez, ou defina CHROME_PATH
npx @puppeteer/browsers install chrome --path ~/.cache/puppeteer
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

<details>
<summary>Ver o papel de cada arquivo</summary>
<br>

| Arquivo | Papel |
|---|---|
| `manifest.json` | Declaração MV3 da extensão (permissões, ícones, ID determinístico) |
| `background.js` | Service worker que recebe o fluxo de comandos da ponte e gerencia fila por aba, preferências, histórico e travas |
| `actions.js` | Ações de navegação, clique, preenchimento, captura, lote e seleção |
| `cdp.js` | Camada do Chrome DevTools Protocol (mouse, teclado, rede, console, dialogs) |
| `accessibility.js` | Árvore de acessibilidade e busca com referências `ref_N` |
| `cursor.js` | Ponteiro animado, borda e aviso injetados na página |
| `page.js` | Funções injetadas na página: localizar o alvo, achar o ponto livre, conferir foco e gravar valores |
| `recorder.js` | Captura de quadros e codificador GIF89a puro em JavaScript |
| `popup.html`, `popup.css`, `popup.js` | Interface do popup da extensão |
| `panel.html`, `panel.js` | Canal auxiliar da página da ponte |
| `bridge.cjs` | Ponte HTTP local (`127.0.0.1:3939`) com validação de caminhos e fila |
| `png.cjs` | Recompressão sem perdas dos PNGs antes da gravação em disco |
| `cli.cjs` | Cliente de linha de comando e sessões persistentes para terminal e Node.js |
| `silent-debugger.cjs` | Gerenciador multiplataforma da flag `--silent-debugger-extension-api` |
| `silent-debugger.ps1` | Helper PowerShell para atalhos do Chrome no Windows |
| `CLI.md` | Referência de comandos, erros e comportamento da CLI |
| `test/*.test.cjs` | Testes unitários da ponte, CLI, extensão e helper multiplataforma |
| `e2e/*.cjs` | Bancada de ponta a ponta em Chromes isolados: páginas de teste, checagens e execução em paralelo |
| `docs/images/` | Imagens deste README, em versão clara e escura |

</details>
