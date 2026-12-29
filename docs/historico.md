# Histórico de versões

[Início](../README.md) · [Medições atuais](desempenho.md) · [Atualização e testes](guia.md#atualizar-e-testar)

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
- O `settings reset` mantém as listas de sites e os atalhos, e uma lista só é esvaziada com `--clear` ou `""`. Sem valor, o comando é recusado.
- O `status` só consulta: com a ponte parada, responde `bridge-not-running` em vez de subi-la.
- Um `tabId` inválido dá erro em vez de agir na aba do grupo.

## Antes e depois

Esta comparação entre as versões **1.0.0 e 1.1.0** foi feita antes das otimizações de captura, gravação de GIFs e comunicação com o navegador.

O mesmo formulário e o mesmo `batch` de 7 passos, uma vez em cada versão. **As duas responderam `ok` nos 7 passos, mas só a 1.1.0 enviou o pedido.**

<table>
<tr><th width="50%">Antes, na 1.0.0</th><th width="50%">Depois, na 1.1.0</th></tr>
<tr>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="images/form-1.0.0-dark.png"><img src="images/form-1.0.0-light.png" width="100%" alt="Formulário depois da versão 1.0.0: faltam 3 campos para enviar. Entrega está vazia, Frete não foi escolhido, o Cupom tem só o primeiro número e o Recado mistura o texto antigo com o novo."></picture></td>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="images/form-1.1.0-dark.png"><img src="images/form-1.1.0-light.png" width="100%" alt="Formulário depois da versão 1.1.0: Pedido enviado, com os 6 campos certos."></picture></td>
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

Com o JSON salvo em `pedido.json`, execute `node cli.cjs batch pedido.json <tabId>`.

</details>

### Quanto cada versão acerta

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/accuracy-dark.svg">
  <img src="images/accuracy-light.svg" width="100%" alt="Acertos da 1.0.0 para a 1.1.0. Cliques e preenchimentos certos em páginas montadas por sorteio: de 66% para 96%. Fluxos com bibliotecas de componentes: de 47% para 100%. Checagens de ponta a ponta: de 18% para 100%. Sequências de teclas barradas num site só de leitura: de 0% para 100%.">
</picture>

Nas páginas montadas por sorteio, as ações no elemento errado caíram de 25% (285 de 1.152) para 1% (12 de 1.152). As checagens de ponta a ponta nasceram de defeitos encontrados na 1.0.0, então os 18% não medem a qualidade geral dela.

### Tempos de execução

Tudo foi medido numa bancada local, em Chrome de verdade. O maior desvio em relação ao centro do alvo, em 30 cliques, foi de **0,44 px** nas duas versões, incluindo um botão de `14×14 px`.

<details>
<summary><b>Tempos medidos</b>, 1.0.0 x 1.1.0</summary>
<br>

As duas versões rodaram lado a lado em **macOS arm64**, **Google Chrome for Testing 160** e **Node.js 26.15.0**, cada uma no seu Chrome sem janela (`--headless=new`), com a aba em segundo plano (`active: false`) e a ordem alternada a cada rodada. O tempo vai do envio do comando à ponte até a resposta. Pela CLI, some cerca de 24 ms da partida do Node.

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

O `fill` passou a conferir a posição e o foco antes de digitar. A versão 1.1.0 também espera cerca de um segundo por alvos que ainda podem aparecer.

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

A [comparação histórica com outra extensão](https://github.com/realcaldeira/Ghostab/blob/0171d8e69c3a3ab439bbabf8799864eaf0b21e23/README.md#L563-L617) permanece disponível na revisão original.
