<p align="center">
  <img src="docs/images/cover.png" width="100%" alt="Ghostab · Automação em segundo plano para o Chrome">
</p>

<p align="center">
  <a href="#instalação">Instalação</a> ·
  <a href="#primeira-automação">Primeira automação</a> ·
  <a href="CLI.md">Comandos</a> ·
  <a href="#desempenho-e-comparação">Desempenho</a> ·
  <a href="#rust-vs-nodejs">Rust vs Node.js</a>
</p>

# Você fica na sua aba. O Ghostab trabalha na dele.

Automatize o Chrome pelo terminal usando as sessões que já estão abertas. O Ghostab preenche formulários, clica, tira capturas e grava GIFs em um grupo de abas separado.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/demo-still.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/demo-dark.webp">
  <img src="docs/images/demo-light.webp" width="100%" alt="O Ghostab preenche os dados de um pedido em sete passos e a página confirma o envio.">
</picture>

## Instalação

Requer Chrome (ou Chromium no Linux), [Node.js 18.2+](https://nodejs.org) e permissão para carregar extensões no modo de desenvolvedor.

1. Baixe o projeto e entre na pasta.

   ```sh
   git clone https://github.com/realcaldeira/Ghostab.git
   cd Ghostab
   ```

2. Em `chrome://extensions`, ative **Modo do desenvolvedor**, clique em **Carregar sem compactação** e selecione a pasta `Ghostab`.
3. Rode `npm start` no terminal. A resposta `"ready": true` confirma a conexão. Se falhar, veja [Problemas comuns](docs/guia.md#problemas-comuns).

> [!WARNING]
> A ponte local não exige senha. Qualquer processo na máquina pode enviar comandos ao seu Chrome. Use um único perfil, [proteja os sites de produção](docs/guia.md#preferências) e encerre a ponte com `node cli.cjs stop` ao terminar.

## Primeira automação

Abra o formulário de teste da sua aplicação. Troque o endereço pelo que você usa.

```sh
node cli.cjs open "http://localhost:3000" --group "checkout"
```

Substitua `123` pelo `tabId` da resposta. Use `tree` para identificar os campos e botões da página. Neste exemplo, o campo tem o placeholder **Nome** e o botão se chama **Salvar**.

```sh
node cli.cjs tree 123 interactive
node cli.cjs fill "Nome" "Marina" 123
node cli.cjs click "Salvar" 123
node cli.cjs screenshot /tmp/pedido.png 123
```

No PowerShell, salve a captura em `"$env:TEMP\pedido.png"`. Veja como [liberar outras pastas](docs/guia.md#pastas-liberadas).

Para escolher o próximo comando a partir de cada resposta, use [`node cli.cjs session`](CLI.md#sessão-persistente). Se já conhece todos os passos, envie um [lote](CLI.md#3-execução-em-lote-batch).

<details>
<summary><b>Ver o painel da extensão</b> · Abas, atalhos e aparência</summary>

<table>
<tr><th width="50%">Visão geral · Tema escuro</th><th width="50%">Aparência · Tema claro</th></tr>
<tr>
<td valign="top"><img src="docs/images/overview.png" width="100%" alt="Duas abas conectadas, atalhos para Loja e Pedidos e histórico de preenchimento, clique e captura."></td>
<td valign="top"><img src="docs/images/appearance.png" width="100%" alt="Prévia de um clique em Salvar com seletor de cor, texto do aviso e controles de animação."></td>
</tr>
</table>

</details>

## Desempenho e comparação

<img src="docs/images/performance-summary.svg" width="100%" alt="Redução do tempo em seis cliques com sessão aberta (32,5%), seleção de opção (87%), 24 pings em paralelo (52,4%), captura visível (59%) e página inteira (37%). Redução do tamanho do PNG da página longa (51,8%) e do GIF com mudança localizada (87%).">

As barras mostram a redução em cada ensaio local. [Veja os métodos e as verificações de qualidade](docs/desempenho.md).

<details>
<summary><b>Ver os valores em tabela</b></summary>

| Cenário | Antes | Depois | Redução |
|---|---:|---:|---:|
| [6 cliques com a sessão aberta](docs/desempenho.md#sessão-e-comunicação-com-a-extensão) | 294,73 ms | **198,96 ms** | 32,5% |
| [Selecionar uma opção](docs/desempenho.md#automações) | 537,1 ms | **72,2 ms** | 87% |
| [24 pings em paralelo](docs/desempenho.md#sessão-e-comunicação-com-a-extensão) | 5,09 ms | **2,43 ms** | 52,4% |
| [Captura da área visível](docs/desempenho.md#capturas-de-tela) | 101,9 ms | **41,7 ms** | 59% |
| [Página inteira de 5.021 px](docs/desempenho.md#captura-de-página-inteira) | 213,6 ms | **134,5 ms** | 37,0% |
| [PNG dessa página após recompressão](docs/desempenho.md#tamanho-dos-pngs) | 2.771,5 kB | **1.336,3 kB** | 51,8% |
| [GIF com mudança localizada](docs/desempenho.md#gravação-de-gifs) | 945,9 kB | **122,8 kB** | 87,0% |

</details>

<details>
<summary><b>Gráficos de automação, sessão e comunicação com a extensão</b></summary>

<img src="docs/images/automation-times.svg" width="100%" alt="Selecionar uma opção economizou 87% do tempo. Clicar economizou 49%, preencher 44%, passar o ponteiro 45% e executar o lote 37%.">

<img src="docs/images/node-session.svg" width="100%" alt="De 294,73 ms com um processo por comando para 239,44 ms incluindo a abertura e o encerramento da sessão ou 198,96 ms com a sessão já aberta.">

<img src="docs/images/bridge-times.svg" width="100%" alt="24 pings em sequência caíram de 6,68 para 4,73 ms. Em paralelo, de 5,09 para 2,43 ms.">

</details>

<details>
<summary><b>Gráficos de capturas, PNGs e GIFs</b></summary>

<img src="docs/images/capture-times.svg" width="100%" alt="Medianas antes e depois em ms. PNG de 101,9 para 41,7. Após mudança de tela de 103,0 para 45,4. JPEG de 108,8 para 47,6. Zoom de 125% de 109,6 para 51,5. Recorte de 109,5 para 56,6. Página inteira de 134,9 para 133,2.">

<img src="docs/images/full-page-times.svg" width="100%" alt="O tempo de captura de página inteira caiu entre 23,8% e 42,1%. Na página longa, a economia foi de 37,0%.">

<img src="docs/images/png-savings.svg" width="100%" alt="A página de 5.021 px teve a maior redução, de 51,8%. O tamanho do arquivo com ruído sintético permaneceu igual.">

<img src="docs/images/gif-savings.svg" width="100%" alt="A tela estática economizou 36,6% em tempo e 87,4% em espaço. A atualização da lista toda economizou 34,3% em tempo e 14% em espaço.">

</details>

### Rust vs Node.js

Em um teste separado com a mesma ponte e extensão, o protótipo em Rust levou **197,21 ms** para executar seis cliques e o Node.js já aberto levou **193,04 ms**. A diferença de 4,17 ms foi pequena diante da variação entre rodadas. Mantivemos a [sessão persistente em Node.js](CLI.md#sessão-persistente).

<img src="docs/images/rust-vs-node.svg" width="100%" alt="Seis cliques em 313,73 ms no Node.js por comando, 238,27 ms em lote, 197,21 ms no cliente Rust e 193,04 ms no Node.js já aberto. Por comando, Rust reduziu o tempo da ajuda em 90,4% e do ping em 84,3%.">

[Consulte os dados e os limites da comparação](docs/desempenho.md#rust-vs-nodejs).

<details>
<summary><b>Simulação para GIFs com metade do tempo de codificação</b></summary>

<img src="docs/images/gif-estimates.svg" width="100%" alt="Projeção sem codificador em Rust. A redução estimada no tempo total varia de 0,63% a 2,38%, e na finalização, de 27,03% a 40,96%.">

</details>

## Documentação

[Comandos e erros](CLI.md) · [Configuração e segurança](docs/guia.md) · [Atualização e testes](docs/guia.md#atualizar-e-testar) · [Histórico de versões](docs/historico.md)
