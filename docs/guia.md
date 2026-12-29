# Guia do Ghostab

[Início](../README.md) · [Referência da CLI](../CLI.md) · [Desempenho](desempenho.md)

[Preferências](#preferências) · [Pastas](#pastas-liberadas) · [Sessão](#sessão-persistente) · [Segurança](#segurança) · [Atualização](#atualizar-e-testar) · [Problemas comuns](#problemas-comuns)

## Preferências

Ajuste as opções no painel do Ghostab ou pelo terminal.

| Preferência | Comando |
|---|---|
| Ponteiro na tela | `node cli.cjs settings cursor on` / `off` |
| Rótulo da ação ("Clicando · Salvar") | `node cli.cjs settings labels on` / `off` |
| Aviso e borda na página | `node cli.cjs settings notice on` / `off` |
| Soltar depuração ociosa (1 min) | `node cli.cjs settings idle-detach on` / `off` |
| Cor do ponteiro e da borda | `node cli.cjs settings color "#0077CC"` |
| Texto do aviso | `node cli.cjs settings notice-text "Ghostab testando"` |
| Sites só de leitura (o comando acrescenta à lista) | `node cli.cjs settings protected-hosts "*.empresa.com.br, app.exemplo.com"` |
| Login automático | `node cli.cjs settings auto-login-hosts "localhost, *.homologacao.exemplo.com"` |
| Atalhos no popup | `node cli.cjs settings shortcuts "App local \| http://localhost:3000; Homologação \| https://hml.exemplo.com"` |
| Restaurar padrão (mantém as listas de sites e os atalhos) | `node cli.cjs settings reset` |

As listas começam vazias e aceitam `exemplo.com`, `*.exemplo.com` ou uma URL, da qual fica só o host. Tirar um site da lista só de leitura é só pelo popup: quem usa a CLI pode acrescentar, mas não afrouxar a proteção. O login automático nunca atua em hosts protegidos. As preferências ficam salvas apenas no `chrome.storage.local` do seu navegador.

> [!IMPORTANT]
> Antes de usar em ambientes sensíveis, adicione produção em sites só de leitura.

## Pastas liberadas

Por padrão, o Ghostab salva capturas e GIFs na pasta temporária do sistema (`$TMPDIR` e `/tmp` no macOS e no Linux, `%TEMP%` no Windows). O comando `upload` também aceita arquivos de `~/Downloads` ou `%USERPROFILE%\Downloads`.

Para liberar diretórios extras, defina `GHOSTAB_DIRS` antes de iniciar a ponte.

**macOS e Linux**

```sh
export GHOSTAB_DIRS="$HOME/projetos/prints:$HOME/evidencias"
node cli.cjs start
```

**Windows com PowerShell**

```powershell
$env:GHOSTAB_DIRS = "C:\meu-projeto\prints;D:\evidencias"
node cli.cjs start
```

Se a ponte já estiver no ar, use `restart` no lugar de `start`.

Para separar abas por assunto, use `--group "nome"` nos comandos ou defina a variável `GHOSTAB_GROUP`.

## Sessão persistente

Use uma sessão quando o próximo comando depender da resposta anterior. O Node continua aberto, reaproveita a conexão HTTP com a ponte e devolve uma resposta por vez. Se já conhece todos os passos, também pode enviá-los juntos em um [lote](../CLI.md#3-execução-em-lote-batch).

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

Ao fechar a entrada do terminal ou chamar `close()`, a sessão termina os pedidos já aceitos e libera a conexão. A ponte e as abas continuam abertas. Veja [formatos e erros da sessão](../CLI.md#sessão-persistente).

## Segurança

> [!WARNING]
> A ponte não exige senha. Qualquer processo local pode enviar comandos. Evite máquinas compartilhadas e encerre a ponte com `node cli.cjs stop` ao terminar.

- A ponte (`bridge.cjs`) escuta somente em `127.0.0.1:3939`, exige header `Host` exato e valida `Origin` da extensão nas rotas dela (`/poll`, `/reply` e `/pending`).
- Os comandos só agem nas abas do Ghostab. Para agir em outra aba, acrescente `--any-tab`.
- Como a automação opera com a sua sessão autenticada do Chrome, use dados fictícios em ambientes de teste e cadastre produção em `protected-hosts`.
- O comando `upload` recusa diretórios ocultos e arquivos com nomes de segredo (`.env`, `.pem`, `.key`, `id_rsa`, `credentials`, `token`, `senhas`, etc.).

### Faixa de depuração do Chrome

O Chrome exibe um banner informativo quando uma extensão usa `chrome.debugger` (ele desaparece sozinho após 1 minuto de ociosidade). Para abrir o Chrome sem a faixa, execute o comando abaixo.

```sh
node cli.cjs silent-debugger on
```

- **macOS:** cria o app atalho `~/Applications/Chrome Ghostab.app`. Encerre o Chrome (`Cmd+Q`) e abra pelo atalho ou com `node cli.cjs silent-debugger launch`.
- **Linux:** cria `~/.local/share/applications/chrome-ghostab.desktop`. Feche o Chrome e abra pelo atalho ou com `node cli.cjs silent-debugger launch`.
- **Windows:** cria o atalho `Chrome Ghostab (sem faixa)` na Área de Trabalho (ou aplica a todos os atalhos com `silent-debugger all`).

Use `status` para conferir o estado e `off` para remover o atalho.

```sh
node cli.cjs silent-debugger status
node cli.cjs silent-debugger off
```

> [!CAUTION]
> Com a flag `--silent-debugger-extension-api` ativa, qualquer extensão com permissão `debugger` pode depurar abas sem exibir a faixa.

## Limites conhecidos

- Não entra em elementos dentro de `iframe` nem interage com diálogos nativos do sistema operacional (para envio de arquivos, use `upload`).
- Um comando por vez na mesma aba. Abas diferentes andam em paralelo.
- Ative a extensão em um único perfil do Chrome. Se dois perfis estiverem ativos, os comandos se dividem entre eles.

## Atualizar e testar

Depois de `git pull`, reinicie a ponte e recarregue a extensão. Mantenha o **Modo do desenvolvedor** ativo em `chrome://extensions` para usar `reload`.

```sh
node cli.cjs restart
node cli.cjs reload
```

Vindo da 1.0.0, o `restart` responde `bridge-outdated`, porque a ponte antiga não sabe encerrar sozinha. Siga essa linha em [Problemas comuns](#problemas-comuns) uma única vez.

Execute `npm test` para os testes unitários. Para os testes de ponta a ponta, execute `npm run test:e2e`. A bancada abre um perfil temporário do Chrome em portas separadas.

Na primeira execução, aponte `CHROME_PATH` para um navegador compatível ou instale o Chrome for Testing com o comando abaixo.

```sh
npx @puppeteer/browsers install chrome --path ~/.cache/puppeteer
```

## Problemas comuns

| Sintoma | O que fazer |
|---|---|
| `"ready": false` e `extension-disconnected` | Confira se o Chrome está aberto e se o Ghostab está ativo em `chrome://extensions`. Recarregue o cartão da extensão. |
| `a porta 3939 já está em uso` | Já existe uma ponte rodando em `127.0.0.1:3939`. Reaproveite-a. |
| `port-in-use` | Outra aplicação responde na porta 3939. Encerre-a e rode `start`. |
| `bridge-unreachable` | Confira se o processo da CLI pode se conectar à porta 3939. |
| `bridge-outdated` ao rodar `stop` ou `restart` | Encerre a ponte da versão 1.0.0 no terminal em que foi iniciada e rode `node cli.cjs start`. |
| `host-protected` | O domínio da página, ou do `iframe` sob o clique, está na lista de sites só de leitura. Altere apenas se for ambiente de teste. |
| `tab-outside-group` | A aba não é do Ghostab. Abra a página com `open` ou, para agir nela mesmo assim, use `--any-tab`. |
| `popup-only` | Tirar um site da lista só de leitura é pelo popup da extensão, em **Preferências**. |
| `image-path-not-allowed` | O destino do print não está na pasta temporária nem em `GHOSTAB_DIRS`. |
| Faixa de depuração visível | Comportamento padrão do Chrome sem `silent-debugger`. A faixa some após um minuto de inatividade com a configuração padrão. |

## Estrutura dos arquivos

<details>
<summary>Ver o papel de cada arquivo</summary>
<br>

| Arquivo | Papel |
|---|---|
| `manifest.json` | Declaração MV3 da extensão (permissões, ícones, ID determinístico) |
| `background.js` | Service worker que recebe o fluxo de comandos da ponte e gerencia fila por aba, preferências, histórico e travas |
| `actions.js` | Ações de navegação, clique, preenchimento, captura, lote e seleção |
| `cdp.js` | Camada do Chrome DevTools Protocol (mouse, teclado, rede, console e diálogos) |
| `accessibility.js` | Árvore de acessibilidade e busca com referências `ref_N` |
| `cursor.js` | Ponteiro animado, borda e aviso injetados na página |
| `page.js` | Funções injetadas na página: localizar o alvo, achar o ponto livre, conferir foco e gravar valores |
| `recorder.js` | Captura de quadros e codificador GIF89a puro em JavaScript |
| `popup.html`, `popup.css`, `popup.js` | Interface do popup da extensão |
| `bridge.cjs` | Ponte HTTP local (`127.0.0.1:3939`) com validação de caminhos e fila |
| `png.cjs` | Recompressão sem perdas dos PNGs antes da gravação em disco |
| `cli.cjs` | Cliente de linha de comando e sessões persistentes para terminal e Node.js |
| `silent-debugger.cjs` | Gerenciador multiplataforma da flag `--silent-debugger-extension-api` |
| `silent-debugger.ps1` | Helper PowerShell para atalhos do Chrome no Windows |
| `CLI.md` | Referência de comandos, erros e comportamento da CLI |
| `test/*.test.cjs` | Testes unitários da ponte, CLI, extensão e helper multiplataforma |
| `e2e/*.cjs` | Bancada de ponta a ponta em Chromes isolados: páginas de teste, checagens e execução em paralelo |
| `docs/images/` | Gráficos e imagens da documentação |

</details>
