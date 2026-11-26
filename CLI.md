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

O comando `start` sobe a ponte HTTP local (`127.0.0.1:3939`) se ela ainda não estiver rodando, aguarda a conexão da extensão no Chrome e retorna `"ready": true`. Caso retorne `"ready": false`, o campo `fix` indica o ajuste necessário.

Para abrir uma aba isolada em um grupo:

```sh
node cli.cjs open "http://localhost:3000" --group "checkout"
```

O comando devolve o `tabId`, que pode ser passado nos comandos seguintes.

## 2. Fluxo típico de automação

1. **Inspecionar a página:** `tree <tabId> interactive` lista elementos clicáveis e editáveis com identificadores `ref_N`. `find "<texto>" <tabId>` localiza elementos por texto e retorna `ref_N` e coordenadas.
2. **Interagir:** `click ref_7 <tabId>`, `fill ref_9 "valor" <tabId>` ou `click "Salvar" <tabId>`. Coordenadas diretas (`click 120,340`) também são suportadas.
3. **Aguardar estado:** `wait "<texto>" <tabId>`, `wait 500 <tabId>` ou `wait-for-network <tabId>`.
4. **Capturar evidências e diagnósticos:** `screenshot /tmp/tela.png <tabId>`, `text <tabId>`, `console <tabId>`, `network <tabId>`.
5. **Encerrar:** `detach <tabId>` e `close <tabId>`.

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

Por padrão, o lote interrompe no primeiro erro informando qual passo falhou (`continueOnError: true` permite prosseguir). No PowerShell, prefira sempre passar o JSON por arquivo (`batch arquivo.json` ou `json @arquivo.json`).

## 4. Comandos disponíveis

| Categoria | Comandos |
|---|---|
| Inicialização | `start` · `status` · `reload` · `help` |
| Abas e grupos | `tabs` · `groups` · `open <URL> [tabId] --group <nome>` · `close <tabId>` |
| Navegação | `navigate <URL> <tabId>` · `back <tabId>` · `forward <tabId>` |
| Leitura | `tree <tabId> [interactive]` · `find "<texto>" <tabId>` · `text <tabId>` · `read <tabId>` · `toasts <tabId>` |
| Mouse | `click <texto\|ref_N\|x,y> <tabId> [double\|triple\|right]` · `hover <alvo> <tabId>` · `drag <origem> <destino> <tabId>` |
| Teclado e campos | `fill <placeholder\|ref_N> <valor> <tabId>` · `type <texto> <tabId>` · `key <Enter\|Escape\|ctrl+a\|cmd+a> <tabId> [repetir]` |
| Formulários | `form-input <ref_N> <valor> <tabId>` · `select <campo> <opção> <tabId> [search]` · `upload <arquivo> <ref_N> <tabId>` |
| Rolagem | `scroll <down\|up\|left\|right> [quantidade] <tabId>` · `scroll <ref_N> <tabId>` |
| Espera | `wait <texto\|ms> <tabId>` · `wait-for-network <tabId>` |
| Captura | `screenshot <arquivo.png\|.jpg> <tabId>` · `zoom <arquivo.png> <x0,y0,x1,y1> <tabId>` · `screenshot-full <arquivo.png> <tabId>` · `record-start <tabId>` · `record-stop <arquivo.gif> <tabId>` |
| Depuração | `console <tabId> [padrão]` · `network [filtro] <tabId>` · `response-body <requestId> <tabId>` · `js <código\|@arquivo.js> <tabId>` |
| Lote e JSON | `batch <arquivo.json> <tabId>` · `json @arquivo.json` |
| Sessão CDP | `attach <tabId>` · `detach <tabId>` · `detach-all` |
| Preferências | `settings` · `settings cursor on\|off` · `settings labels on\|off` · `settings notice on\|off` · `settings idle-detach on\|off` · `settings color "#0077CC"` · `settings notice-text "<texto>"` · `settings protected-hosts "<lista>"` · `settings auto-login-hosts "<lista>"` · `settings shortcuts "Nome \| URL; Nome \| URL"` · `settings reset` |
| Faixa do debugger | `silent-debugger status\|on\|all\|off\|launch` |

Aliases em português (`abrir`, `clicar`, `capturar`, `lote`, etc.) também são aceitos. As respostas são sempre JSON e a CLI retorna código de saída `1` em caso de erro.

## 5. Códigos de erro

| Erro | Causa | Ação recomendada |
|---|---|---|
| `element-not-found` | Nenhum elemento visível corresponde ao texto ou seletor | Consulte `find` ou `tree interactive` e utilize o `ref_N`, ou aguarde com `wait`. |
| `element-obscured` | Outro elemento está sobrepondo o alvo (`obscuredBy` informa qual) | Feche o modal, menu ou overlay (`key Escape`) antes de clicar novamente. |
| `ref-not-found` | O `ref_N` foi invalidado após navegação ou mudança no DOM | Execute `tree` ou `find` novamente para obter novas referências. |
| `host-protected` | O domínio está na lista `protectedHosts` (somente leitura) | Cliques e digitação são bloqueados nesse host por configuração. |
| `no-tab` | O `tabId` informado não existe ou foi fechado | Liste com `tabs` ou abra uma nova aba com `open`. |
| `login-not-completed` | O login automático não concluiu a autenticação | Autentique manualmente na aba aberta. |
| `timeout`, `timed-out`, `network-timeout` | Condição de espera não satisfeita dentro do limite | Verifique a tela com `screenshot` ou ajuste `timeoutMs`. |
| `timed-out-in-extension` | O tempo limite venceu na extensão enquanto a ação executava | Verifique o estado atual da página com `screenshot` ou `tree`. |
| `upload-file-invalid-or-not-allowed` | Arquivo inexistente, fora das pastas permitidas, em diretório oculto ou com nome bloqueado (`.env`, `.key`, `token`, etc.) | Mova o arquivo para uma pasta liberada ou ajuste `GHOSTAB_DIRS`. |
| `extension-disconnected` | Extensão não conectada à ponte `127.0.0.1:3939` | Verifique se o Chrome está aberto e a extensão ativa em `chrome://extensions`. |
| `screenshot-no-response` | Captura de página inteira não retornou | Use `scroll` combinado com `screenshot` padrão. |

## 6. Comportamento e limites

- **Coordenadas em pixels de CSS:** `screenshot`, `find`, `tree` e `click x,y` usam o mesmo sistema de coordenadas em pixels de CSS.
- **Estabilidade do alvo:** antes de clicar, o Ghostab aguarda o elemento parar de se mover e verifica se o ponto central está visível.
- **Diálogos nativos (`alert`, `confirm`, `prompt`):** `alert` é aceito automaticamente; `confirm` e `prompt` são recusados por padrão e relatados no campo `dialogs`. Para aceitar explicitamente, passe `"onDialog": "accept"` no payload JSON.
- **Diretórios permitidos:** capturas e GIFs podem ser salvos na pasta temporária do sistema (`$TMPDIR` e `/tmp` no macOS/Linux; `%TEMP%` no Windows) e nos caminhos configurados em `GHOSTAB_DIRS` (separados por `:` no macOS/Linux ou `;` no Windows). O comando `upload` aceita essas pastas e `~/Downloads` (`%USERPROFILE%\Downloads` no Windows).
- **Ociosidade do CDP:** por padrão, a sessão de depuração é desconectada após 1 minuto sem comandos e reanexada automaticamente no comando seguinte (reiniciando os buffers de console e rede).
- **Escopo:** não opera dentro de `iframe` nem em janelas nativas do sistema operacional (para envio de arquivos, utilize `upload`).
