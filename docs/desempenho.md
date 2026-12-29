# Desempenho e comparação

[Início](../README.md) · [Guia](guia.md) · [Histórico de versões](historico.md)

[Tela](#capturas-de-tela) · [Página inteira](#captura-de-página-inteira) · [PNGs](#tamanho-dos-pngs) · [GIFs](#gravação-de-gifs) · [Sessão e ponte](#sessão-e-comunicação-com-a-extensão) · [Rust vs Node.js](#rust-vs-nodejs) · [Automações](#automações)

Cada gráfico usa a referência do próprio ensaio. Abra as tabelas abaixo das imagens para conferir os tempos, os tamanhos e as condições de teste.

### Capturas de tela

A mediana para salvar um PNG da área visível caiu de **101,9 para 41,7 ms**. São **59% menos tempo** para obter a mesma imagem. O gráfico mostra a primeira rodada de otimizações. A [captura de página inteira](#captura-de-página-inteira) foi otimizada em seguida, em um ensaio separado.

<img src="images/capture-times.svg" width="100%" alt="Medianas antes e depois em ms. PNG de 101,9 para 41,7. Após mudança de tela de 103,0 para 45,4. JPEG de 108,8 para 47,6. Zoom de 125% de 109,6 para 51,5. Recorte de 109,5 para 56,6. Página inteira de 134,9 para 133,2.">

**Qualidade.** Os 270 pares de arquivos foram idênticos byte a byte. A comparação pixel a pixel dos 225 pares em PNG também encontrou zero diferenças.

**Como medimos.** Usamos páginas locais em abas de segundo plano no Chrome for Testing 160. Após três rodadas de aquecimento, alternamos a ordem das versões em 45 rodadas por cenário. O tempo inclui a passagem pela ponte e a gravação em disco. Os resultados podem variar conforme a máquina e a página.

### Captura de página inteira

O comando `screenshot-full` usa a compressão rápida de PNG do Chrome. Em uma página de 5.021 pixels de altura, a mediana caiu de **213,6 para 134,5 ms**. O teste incluiu a gravação em disco e a conferência do rodapé.

<img src="images/full-page-times.svg" width="100%" alt="O tempo de captura de página inteira caiu entre 23,8% e 42,1%. Na página longa, a economia foi de 37,0%.">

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

<img src="images/png-savings.svg" width="100%" alt="A página de 5.021 px teve a maior redução, de 51,8%. O tamanho do arquivo com ruído sintético permaneceu igual.">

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

<img src="images/gif-savings.svg" width="100%" alt="A tela estática economizou 36,6% em tempo e 87,4% em espaço. A atualização da lista toda economizou 34,3% em tempo e 14% em espaço.">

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

**Seis cliques passaram de 294,7 para 199,0 ms** com a [sessão persistente](guia.md#sessão-persistente) já aberta, uma redução de **32,5%**. Mesmo incluindo a abertura e o encerramento da sessão, a economia foi de 55,3 ms.

<img src="images/node-session.svg" width="100%" alt="De 294,73 ms com um processo por comando para 239,44 ms incluindo a abertura e o encerramento da sessão ou 198,96 ms com a sessão já aberta.">

<details>
<summary><b>Tempos da sessão para seis cliques e um ping</b></summary>

| Operação | Antes | Depois | Redução do tempo |
|---|---:|---:|---:|
| 6 cliques, incluindo abrir e fechar a sessão | 294,73 ms | **239,44 ms** | 18,8% |
| 6 cliques, sessão aberta no script Node.js | 294,73 ms | **198,96 ms** | 32,5% |
| 1 `ping`, sessão aberta no script Node.js | 24,75 ms | **0,39 ms** | 98,4% |

</details>

**Quanto veio da ponte?** A extensão agora recebe vários comandos pela mesma resposta HTTP, renovada a cada 20 segundos ou antes de uma recarga. Para medir esse efeito, mantivemos o cliente aberto nas duas versões e enviamos os mesmos pedidos diretamente à ponte.

<img src="images/bridge-times.svg" width="100%" alt="24 pings em sequência caíram de 6,68 para 4,73 ms. Em paralelo, de 5,09 para 2,43 ms.">

<details>
<summary><b>Tempos da ponte e método dos dois testes</b></summary>

| Comunicação com a extensão | Antes | Depois | Redução do tempo |
|---|---:|---:|---:|
| 24 `ping` em sequência | 6,68 ms | **4,73 ms** | 29,2% |
| 24 `ping` em paralelo | 5,09 ms | **2,43 ms** | 52,4% |

Comparamos a revisão `fbbe3c6` com a `37e8e3d` em um Apple M6 com Node.js 26.15.0, dois perfis isolados do mesmo Chrome e pontes locais já conectadas. Alternamos a ordem das versões a cada rodada. Os valores são medianas e as porcentagens usam os tempos sem arredondamento.

- **Sessão.** Descartamos 4 rodadas de aquecimento e medimos 24. Antes, cada comando iniciava um processo da CLI. Depois, testamos uma sessão de terminal por sequência e uma sessão mantida no script com `createSession()`. Cada clique aguardou a resposta do anterior. Conferimos o contador da página local em segundo plano, com o ponteiro visual desativado.
- **Ponte.** Descartamos 10 rodadas de aquecimento e medimos 80 sem iniciar processos entre os envios. Cada tempo inclui as 24 respostas. O `ping` mede a comunicação com a extensão, sem renderização ou carregamento de páginas. Os percentuais das duas tabelas não se somam.

</details>

### Rust vs Node.js

**O Ghostab usa Node.js.** Testamos um cliente experimental em Rust com a mesma ponte e a mesma extensão. Abrindo um processo por comando, o Rust reduziu o tempo de seis cliques em **37,1%**. Manter o Node.js aberto reduziu o tempo em **38,5%**.

<img src="images/rust-vs-node.svg" width="100%" alt="Seis cliques em 313,73 ms no Node.js por comando, 238,27 ms em lote, 197,21 ms no cliente Rust e 193,04 ms no Node.js já aberto. Por comando, Rust reduziu o tempo da ajuda em 90,4% e do ping em 84,3%.">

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

<img src="images/gif-estimates.svg" width="100%" alt="Projeção sem codificador em Rust. A redução estimada no tempo total varia de 0,63% a 2,38%, e na finalização, de 27,03% a 40,96%.">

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

<img src="images/automation-times.svg" width="100%" alt="Selecionar uma opção economizou 87% do tempo. Clicar economizou 49%, preencher 44%, passar o ponteiro 45% e executar o lote 37%.">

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

**Cobertura.** A suíte inclui 94 testes unitários e 138 checagens de ponta a ponta. Veja [como executar os testes](guia.md#atualizar-e-testar).

<details>
<summary><b>O que cada suíte valida</b>, 138 de 138 checagens</summary>
<br>

| Suíte de `npm run test:e2e` | O que valida | Resultado |
|---|---|---:|
| Clique, arraste e rolagem | alvo certo entre parecidos, coberto, desabilitado, sob cabeçalho fixo, dentro de web component ou de painel com rolagem; arraste nativo do HTML5 | **45 / 45** |
| Campos e teclado | `fill`, `type` e `key` em campo escondido, travado ou coberto, editor rico, data, etiquetas e código dividido em caixas; atalhos e repetição; `fill` sem valor recusado | **26 / 26** |
| Leitura, seleção e captura | `text`, `find`, `ref_N`, `js`, `toasts`, `select` com lista virtual, `upload`, `screenshot`, `zoom`, página inteira e reprodução de GIF | **23 / 23** |
| Segurança e travas | site só de leitura diante de clique, tecla, texto, `js`, `upload`, arraste, login e `iframe`; senha e token mascarados; `tabId` inválido e aba de fora do grupo recusados | **18 / 18** |
| Espera, navegação e diálogos | página seguinte, página que não termina de carregar, `front`, `wait-for-network`, `onDialog` e pergunta de saída | **15 / 15** |
| Abas em paralelo, lote e cancelamento | aba ocupada não segura as outras, `reload` e `detach-all` respeitam o comando em andamento, comando cancelado não é executado | **11 / 11** |
| **Total** | | **138 / 138** |

</details>
