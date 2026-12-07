  # Skill Recorder cucumber

> Esta copia contem apenas o codigo-fonte e exemplos anonimizados; nao inclui
> configuracoes locais, gravacoes, relatorios ou dependencias instaladas. Antes
> de publicar, confirme a autorizacao para compartilhar o codigo e revise todo
> o conteudo, inclusive imagens e exemplos. Novas gravacoes, relatorios e dados
> dos projetos de destino podem conter informacoes sensiveis.

Para executar a partir do codigo-fonte, instale Node.js, rode `npm install` e
depois `npm start`. Para gerar a distribuicao portatil no Windows, rode
`npm run build`. A configuracao inicial usa os valores padrao da ferramenta.
O arquivo `qa-skill.config.json`, criado ao salvar ajustes, e ignorado pelo Git
porque pode conter caminhos locais e outras informacoes do projeto de destino.
Para o empacotamento `npm run build:exe`, copie antes
`qa-skill.config.example.json` para `qa-skill.config.json`.

### Windows e macOS

- **Executar do codigo-fonte (qualquer SO):** `npm install` e `npm start`.
- **Pacote unico (Windows + macOS):** `npm run build` -> `dist/QA-Skill-Recorder/`, uma pasta so com
  `Skill Recorder cucumber.exe` / `Iniciar.cmd` (Windows) e `Iniciar.command` (macOS, duplo clique).
  Se o macOS bloquear, rode `xattr -dr com.apple.quarantine <pasta>`.
  O build embarca o runtime Node do computador que o gera (no Mac, so se for binario autonomo; o do
  Homebrew nao e) e preserva o runtime do outro SO ja existente na pasta. Para informar os runtimes:
  `npm run build -- --node-win /caminho/node.exe --node-mac /caminho/node` (binarios oficiais de nodejs.org).
  Sem runtime do Mac, o `Iniciar.command` usa o Node instalado na maquina.
- **Navegador:** padrao Edge no Windows e Chrome no macOS (com fallback automatico). Para usar outro,
  defina `QA_SKILL_BROWSER_PATH` (ou `browserExecutablePath` na configuracao) com o executavel.
- Os testes que abrem navegador real sao ignorados quando nenhum Chrome/Edge/Chromium abre.

Ferramenta portatil para QA: **voce executa o teste manualmente no navegador e ela devolve
o cenario em Gherkin + o codigo Playwright reutilizavel**.

- Grava cliques, preenchimentos, selecoes, teclas, navegacoes e validacoes (inclusive dentro de `iframe`).
- Converte a gravacao em `Given / When / Then / And`.
- Gera Page Objects e Step Definitions **reaproveitando o que ja existe no seu projeto**.
- Roda como `.exe`, em uma unica pasta, sem instalar nada.

O recorder e independente de qualquer automacao especifica. Seus testes usam
paginas ficticias, projetos temporarios e codigo gerado pela propria ferramenta;
nao importam Pages, steps ou hooks do repositorio que a hospeda. O pacote inclui
o runtime e `playwright-core`. O reaproveitamento de arquivos e a validacao Cucumber
so consultam o projeto de destino como uma integracao explicita.

Novas capturas usam `${ENV:QA_SKILL_PASSWORD}` para senhas e
`QA_SKILL_TARGET_ENV` como variavel padrao de ambiente. Referencias `${ENV:NOME}`
ja geradas continuam validas; projetos com outra variavel de ambiente podem
configurar `reuse.envVariable`, sem renomear sua infraestrutura existente.

---

## 1. Uso rapido (QA)

1. Abra a pasta compartilhada e execute **`Skill Recorder cucumber.exe`** (ou `Iniciar.cmd`).
   No repositorio, ha tambem o atalho **`Skill Recorder cucumber.lnk`** na raiz de
   `tools\qa-skill-recorder\` — basta dar duplo clique.
2. A interface abre no navegador (`http://127.0.0.1:7788`).
   Ao abrir novamente a mesma instalacao, a porta configurada e reutilizada e
   uma nova sessao e iniciada: a gravacao e a revisao em andamento sao
   encerradas e as acoes atuais sao limpas. O historico em `reports` e os
   artefatos gerados sao preservados. Se outra aplicacao ou instalacao ocupar
   a porta, libere-a ou configure outra porta; a ferramenta nao troca de porta
   automaticamente.
3. Preencha a **URL inicial** e o **projeto Playwright de destino**, e clique em **Iniciar gravacao**.
4. Um navegador abre com o painel **QA SKILL** no canto inferior direito:

   | Botao | O que faz |
   |---|---|
   | `Gravando` / `Validando` | Alterna o modo. Em *Validando*, cada clique vira um `Then` em vez de uma acao. |
   | `Pausar` / `Retomar` | Suspende a captura (util para logins ou passos irrelevantes). |
   | `Validar URL` | Cria um `Then` com a URL atual. |

5. Execute o teste como se fosse manual.
6. Volte a interface, clique em **Parar**, revise a pre-visualizacao e clique em **Gerar artefatos**.

### Feature existente ou nova (campo "Feature")

Ao digitar o nome da **Feature**, a ferramenta procura em `tests/features` (inclusive subpastas) uma feature com o
mesmo nome — pelo cabecalho (`Feature: DEMO - PRICES`, sem diferenciar acento/caixa/pontuacao) ou pelo nome do
arquivo (`Prices` ou `05_Prices`). O resultado aparece logo abaixo do campo (e o campo sugere as features existentes):

- **Feature existente** -> o cenario e **adicionado ao final** do `.feature` existente (idioma, indentacao e quebras
  de linha do arquivo sao respeitados; nada do conteudo atual e alterado). Se ja existir um cenario com o mesmo nome,
  a geracao e bloqueada sem gravar nada.
- **Feature nova** -> cria `tests/features/<NN>_<Nome>.feature` seguindo a numeracao da pasta (ex.: `15_Nova_Tela.feature`).

### Background de autenticacao

A pre-visualizacao e a geracao separam o login inicial das acoes capturadas:
navegacao, preenchimento de e-mail/usuario e senha, envio do login e confirmacao
`Sim`/`Yes`, quando gravada. Esses passos formam um `Background` (ou `Contexto`
no idioma pt); a senha usa `${ENV:QA_SKILL_PASSWORD}`. Validacoes como Home e os cliques
em Portugues/Salvar capturados depois do login permanecem no cenario.
O acesso inicial precisa estar gravado para criar um Background de login.

Se a feature ja possui Background, ele e preservado e o login inicial capturado
nao e duplicado no novo cenario. Sem login capturado nem Background no destino,
a ferramenta procura nas features do projeto o bloco padrao Demo: acesso a
`Demo-frontend`, senha `${ENV:QA_SKILL_PASSWORD}`, validacao Home e tabela Portugues/Salvar.
O bloco completo e copiado, incluindo o e-mail do projeto, sem depender do nome
ou numero de uma feature. Blocos equivalentes sao reutilizados; padroes divergentes
bloqueiam a geracao para consolidacao ou criacao explicita do Background no destino.
Projetos sem esse bloco continuam gerando o fluxo capturado normalmente.
Specs opcionais nao executam o Background copiado: ficam com `test.fixme` ate
que essas precondicoes sejam implementadas no spec.

Page e steps usam o **mesmo nome-base da feature** (`05_Prices.feature` -> `Prices`):

| Arquivo | Regra |
|---|---|
| `tests/pages/<Nome>Page.js` | Existe -> os seletores novos entram no `static selectors` da classe (criado se nao existir), inclusive quando o mapa usa constantes, spreads ou `typingDelayMs`; todo o codigo manual e preservado. Nao existe -> criado. Quando a estrutura nao permitir edicao segura, a geracao e bloqueada com erro explicito para ajustar o Page existente; nenhum `FlowPage` alternativo e criado. |
| `tests/step_definitions/...<nome>_steps.js` | Reaproveita o arquivo de steps da feature se existir (ex.: `nml_management_steps.js`); senao cria `<pasta>/<nome>.steps.js` quando ha uma pasta com o nome (ex.: `prices/`) ou `<nome>_steps.js`. Contem apenas steps **especificos** da feature (os pendentes entram como `return 'pending'` para o Copilot implementar). |

Os steps **genericos** (clicar, preencher, validar) continuam no arquivo compartilhado: copia-los para cada feature
causaria erro de "ambiguous step" no Cucumber.

### Artefatos gerados

| Arquivo | Conteudo |
|---|---|
| `tests/features/<feature>.feature` | Cenario adicionado a feature existente ou feature nova. |
| `tests/pages/<Feature>Page.js` | **Mapa de seletores** do fluxo no Page da feature (existente ou novo). |
| `tests/step_definitions/...<feature>_steps.js` | Steps especificos da feature. |
| `tests/pages/base/GeneratedPage.js` | Comportamento compartilhado, herda do `BasePage` (criado uma unica vez). |
| `tests/pages/base/SelectorCatalog.js` | Indice que une os seletores de todos os Pages de `tests/pages` com `static selectors`. |
| `tests/pages/base/UrlCatalog.js` | Traduz o **nome amigavel** da pagina para o getter do `env.js`. |
| `tests/step_definitions/shared/ui-generic.<idioma>.steps.js` | Steps genericos (criados uma unica vez, junto dos steps compartilhados). |
| `reports/session-*.jsonl` (pasta da ferramenta) | Trilha de auditoria da gravacao. |
| `tests/specs/<feature>.spec.js` (opcional) | Somente com `generateSpec: true` na chamada de geracao; reutiliza `GeneratedPage` e `SelectorCatalog`. |
| `reports/copilot/*` (pasta da ferramenta) | Prompt, analise de reuso, log e relatorio da revisao do Copilot. |

Por padrao, **nenhum spec Playwright de apoio e criado ou alterado**: o cenario e os
valores de preenchimento (como E-mail) ficam na feature e a execucao usa Cucumber.
Pages guardam seletores e steps recebem os valores da feature, sem duplicar a massa.
Specs antigos nao sao removidos automaticamente. A revisao do Copilot tambem recebe
a orientacao de nao criar specs quando a geracao usa esse modo.

A geracao opcional de spec exige `generateSpec: true` na chamada
`SkillApplication.generate(...)` ou no corpo de `POST /api/generate`; a interface
padrao nao solicita essa opcao. Nesse modo, os valores tambem aparecem no spec.
A ferramenta procura primeiro um spec com o nome da feature, inclusive em subpastas,
ignorando caixa, acentos, pontuacao e prefixo numerico (ex.: `Settings.Spec.js`).
Se nao existir, procura o nome legado feature/cenario e depois um unico spec com
prefixo da feature. Multiplas correspondencias no mesmo nivel bloqueiam a geracao
com erro explicito para o QA consolidar os arquivos, sem escolher arbitrariamente.
O novo cenario e acrescentado ao spec encontrado, preservando integralmente o
conteudo anterior. Somente sem correspondencia e criado `<feature>.spec.js`
em kebab-case; sem feature descritiva, usa o nome do cenario.
Nao sao criados arquivos por cenario nem sufixos `-2`, `-3`, etc.
O cenario acrescentado fica em um `test.describe` isolado para evitar conflitos de
imports/helpers e limitar seu `test.fixme` ao novo fluxo. A sintaxe do resultado e
verificada antes de gravar o spec; codigo existente invalido gera erro explicito.
Configuracoes antigas com `tests/specs/recorded` passam a gerar em `tests/specs`; pastas
personalizadas continuam respeitadas e specs antigos nao sao movidos automaticamente.
Gravacoes sem navegacao inicial recebem `test.fixme` com a pendencia de login, navegacao e massa;
nao sao executadas como se uma sessao estivesse pronta. Navegacao gravada, por si so, nao comprova
que a massa ou autenticacao estao completas: essas precondicoes continuam sendo revisadas pelo QA.

O `UrlCatalog.js` existente recebe apenas nomes ainda ausentes. Mapeamentos e aliases
ja cadastrados prevalecem, mesmo quando diferentes getters do `env.js` compartilham
a mesma URL ou a nova gravacao nao contem navegacao. Assim, gerar outro cenario nao
remove os nomes usados pelas features anteriores. Helpers e demais implementacoes
do catalogo sao preservados. Se o bloco `PAGES` nao estiver no formato gerado,
a ferramenta informa um erro em vez de sobrescrever o catalogo.

O indexador reconhece constantes de URL indiretas, propriedades de mapas e templates
estaticos (ex.: `FRONTEND_DEV_URL` -> `FRONTEND.dev` -> `getHomeUrl`), sem executar o
`env.js`. Nomes equivalentes da mesma URL, como `Frontend` e `Frontend Dev`, recebem
aliases para o getter correspondente; aliases existentes nunca sao redirecionados.
Preview e geracao validam os nomes de pagina de toda a feature, inclusive Background
preservado. Um nome desconhecido bloqueia a geracao antes de gravar os artefatos,
em vez de produzir um cenario que falha somente na execucao.
Os testes de regressao cobrem URLs novas tambem apos recarregar o registro: o nome
usado no Background resolve pelo catalogo para a URL completa, preservando
querystring e hash de navegacao (ex.: `/#/orders?filter=open`).

Antes de abrir o navegador, a URL inicial http(s) e cadastrada no `reuse.envFilePath`
(padrao `tests/support/env.js`). URLs novas recebem constante/mapa, getter exportado
e rota inicial (incluindo querystring e hash); URLs ja conhecidas reutilizam o getter existente. Se o arquivo nao
existir, ele e criado, incluindo as pastas necessarias. Codigo existente e preservado.
Falhas de leitura, escrita ou sintaxe bloqueiam o inicio da gravacao com erro explicito.
`reuse.registerStartUrl: false` desativa esse cadastro automatico.

O `SelectorCatalog.js` e regenerado a cada geracao de artefatos para atualizar catalogos antigos
com imports fixos. Em runtime, descobre apenas os Pages existentes diretamente em `tests/pages`,
em ordem alfabetica; labels repetidos continuam usando o primeiro Page. Ao remover ou adicionar
um Page em um processo ja aberto, `SelectorCatalog.reload()` atualiza o indice.
Na validacao de revisao, a atualizacao desse arquivo so e aceita quando seu conteudo
e exatamente o produzido pelo gerador oficial. Alteracoes personalizadas continuam bloqueadas;
as verificacoes de labels, contratos e dry-run permanecem obrigatorias quando configuradas.

> **Regra:** a pasta `tools\qa-skill-recorder` contem **somente** o codigo da skill. Todo codigo de cenario
> (feature, pages, steps, spec de apoio e URLs no `env.js`) vai **sempre** para o Projeto Playwright de destino.
> A ferramenta bloqueia qualquer gravacao fora do projeto ou dentro da sua propria pasta.
> Em `reports\` da ferramenta ficam apenas dados de execucao (sessoes gravadas, prompts e logs do Copilot).

> **Nada e sobrescrito**: em Pages existentes so sao **adicionados** labels novos ao `static selectors`; o restante do
> arquivo fica intacto. Na revisao, o Copilot so pode alterar o cenario novo da feature: mudar cenarios existentes
> desfaz a revisao.
>
> **Layout antigo**: na primeira geracao, arquivos da ferramenta em `tests/pages/generated` e
> `tests/step_definitions/generated` sao migrados automaticamente (Pages movidos para `tests/pages` com o `require`
> ajustado; infraestrutura e steps genericos regenerados no novo local; arquivos manuais nunca sao tocados).
>
> **Sem `projectRoot` configurado**, a ferramenta detecta o projeto acima da sua pasta (primeira pasta com
> `cucumber.json` ou `playwright.config.js`, ex.: `C:\Repos\demo-e2e`). Se nao encontrar, a geracao e bloqueada
> ate o projeto de destino ser informado.

---

## 2. Como o reuso funciona (DRY)

Ao gerar, a ferramenta indexa os step definitions existentes (`tests/step_definitions`) e:

- **Se o step ja existe** (ex.: `I am authenticated {string} {string}`), ele **nao e gerado**: o
  cenario aponta para o step do projeto. A interface mostra `reaproveitado: ...`.
- **Se nao existe**, entra no arquivo de steps genericos — que e criado **uma unica vez** para
  todo o projeto.
- **Novas gravacoes nao criam novos steps**: apenas acrescentam seletores ao Page Object.

Antes de montar feature e spec, a ferramenta tambem compara os seletores com os Pages diretos
de `tests/pages`, na mesma ordem alfabetica do `SelectorCatalog`. Mesmo seletor e mesma cadeia
de frames reutilizam o label existente. Em conflito de label, o novo recebe o nome da feature
como contexto e um numero se necessario, sem substituir o seletor usado por cenarios antigos.
Feature e spec recebem os mesmos labels. Constantes literais e spreads de mapas estaticos do
proprio Page sao reconhecidos sem executar o codigo do projeto; expressoes dinamicas nao sao
avaliadas nem substituidas por suposicoes. Seletores apenas parecidos, com estados ou escopos
diferentes, nao sao considerados equivalentes automaticamente.

Arquivos compartilhados existentes nunca sao substituidos pelo catalogo do gerador.
Quando falta uma definicao generica, ela e acrescentada ao final usando o helper
`pageObject` existente. Steps personalizados (como `And Tab`), expressoes opcionais
(como `I click( on) {string}`), helpers, exports e logs permanecem intactos.
Se o helper nao puder ser identificado, a geracao informa um erro em vez de substituir o arquivo.

Antes de gravar um arquivo de steps existente, a ferramenta compara suas expressoes
Cucumber (incluindo opcionais e flags de regex) e bloqueia a perda de contratos.
Pastas legadas `generated` tambem sao indexadas; a migracao e bloqueada quando ainda
ha steps ativos nelas, para que sejam integrados manualmente sem apagar implementacoes.

Na revisao CLI, essa verificacao e automatica e uma regressao desfaz as alteracoes.
No modo VS Code, a linha de base e salva antes de abrir o Chat. Ao terminar as edicoes,
clique em **Validar revisao** na interface da ferramenta: ela compara os contratos por
arquivo e executa o `cucumber-js --dry-run` de todas as features configuradas quando
`copilotReview.dryRun=true` (padrao). Novas geracoes e revisoes ficam bloqueadas ate
a validacao passar. Se houver erro, os arquivos nao sao desfeitos no VS Code:
corrija-os e valide novamente. A linha de base persiste em
`reports/copilot/*.checkpoint.json` na pasta da ferramenta, inclusive apos reinicia-la.
Nao compartilhe esses checkpoints: eles contem copias locais do codigo anterior.
Um dry-run indisponivel ou com falha nao e tratado como aprovacao.

**Limpar acoes** inicia um novo fluxo: limpa as acoes, a pre-visualizacao, o resultado
da ultima geracao e os itens de revisao da interface. Tambem cancela a revisao em
execucao e descarta todos os checkpoints pendentes do projeto, evitando que eles
voltem a bloquear a geracao apos reiniciar. Alteracoes incompletas da revisao CLI
sao restauradas; arquivos ja gerados e edicoes manuais no VS Code sao preservados.
O Chat externo do VS Code nao e encerrado: interrompa-o antes de iniciar outro fluxo.
As requisicoes da interface nao usam cache; cookies e login da aplicacao gravada
nao sao apagados. Logs e relatorios anteriores permanecem como historico.

Essas verificacoes detectam perda de expressoes e problemas de carregamento/cobertura;
nao substituem testes de comportamento nem a execucao real dos cenarios.

Ou seja, o custo marginal de automatizar o 2o, 10o e 50o cenario e quase zero.

```
Gherkin  ->  step generico (1x por projeto)  ->  GeneratedPage (1x)  ->  SelectorCatalog  ->  seletores do fluxo
```

Se a ferramenta encontra o `BasePage` do projeto (`tests/pages/base/BasePage.js`), o
`GeneratedPage` **herda dele**, preservando esperas e helpers ja existentes.

Na captura, os seletores priorizam atributos de teste (`data-testid`, `data-test-id`,
`data-test`, `data-qa`, `data-cy`), IDs nao gerados e `name`. Controles internos usam
esses atributos de um ancestral para delimitar o papel ou a tag, antes de recorrer
a `aria-label`, placeholder ou titulo. Por exemplo, um combo pode gerar
`#dropPartTypeDD [role="combobox"]`, independente do idioma ou do valor selecionado.
Cliques em textos e icones internos de botoes, links e combos usam o controle
interativo correspondente, evitando seletores posicionais de `svg` e `path`.

Opcoes em listas identificadas usam `data-value` ou `value`, quando disponiveis;
sem esses atributos, usam o `aria-label` exato dentro da lista em vez do indice da
opcao. Esse ultimo fallback ainda depende do idioma se o nome da opcao for traduzido.
Para independencia completa, a aplicacao precisa fornecer identificadores estaveis.
Os rotulos dos passos continuam legiveis; eles nao precisam coincidir com o texto
exibido durante a execucao. A melhoria vale para novas capturas, sem reescrever
gravacoes ou Page Objects existentes.

Quando o projeto possui `tests/utils/config-manager.js` e
`tests/config/config.timeouts.properties`, os novos `GeneratedPage` e specs Playwright
importam esse gerenciador: navegacao usa `timeout.page.navigation`, visibilidade
usa `timeout.element.selector` e acoes usam `timeout.action.click/fill/select/wait`.
As esperas sao por condicao e respeitam esses limites; nao sao adicionados sleeps
nem seletores presumidos de spinner/loading. Timeouts explicitos passados aos metodos
de validacao continuam tendo prioridade. Sem esses arquivos, a geracao permanece
compativel com projetos independentes. Como `GeneratedPage` existente nao e
sobrescrito, outras instalacoes precisam atualizar esse arquivo compartilhado
para adotar os timeouts; o arquivo deste projeto ja foi atualizado.

---

## 3. Steps genericos suportados

| Acao | Step (en) | Step (pt) |
|---|---|---|
| Navegar (por nome) | `I access the {string} page` | `que eu acesso a pagina {string}` |
| Clicar | `I click on {string}` | `eu clico em {string}` |
| Clicar em sequencia | `I click on the following elements in order` + tabela | `eu clico nos seguintes elementos na ordem` + tabela |
| Preencher | `I fill {string} with {string}` | `eu preencho {string} com {string}` |
| Selecionar | `I select {string} in {string}` | `eu seleciono {string} em {string}` |
| Marcar | `I check {string}` / `I uncheck {string}` | `eu marco {string}` / `eu desmarco {string}` |
| Tecla | `I press {string}` | `eu pressiono {string}` |
| Ver texto | `I should see {string}` | `eu devo ver {string}` |
| Elemento visivel | `the element {string} should be visible` | `o elemento {string} deve estar visivel` |
| URL | `the current URL should be {string}` | `a URL atual deve ser {string}` |

Campos `password` e campos identificados por `autocomplete="current-password"` ou
`autocomplete="new-password"` registram a etapa de preenchimento como `${ENV:QA_SKILL_PASSWORD}`,
sem ler nem persistir a senha real. O rotulo e `Senha`; HTML e rotulos do campo sensivel
nao sao armazenados. A referencia aparece na feature, na sessao e no spec de apoio.

Configure `QA_SKILL_PASSWORD` no ambiente do processo que executa os testes, preferencialmente
por um gerenciador de segredos ou pelo pipeline. Nao coloque o segredo na feature,
no codigo, em arquivos versionados ou nos prompts. Por exemplo, a etapa gerada e
`When I fill "Senha" with "${ENV:QA_SKILL_PASSWORD}"`.

O GeneratedPage e o spec Playwright resolvem referencias no formato `${ENV:NOME}`
durante a execucao e falham explicitamente se a variavel estiver ausente ou vazia.
Valores comuns continuam literais. Novas gravacoes de senha usam steps genericos
de preenchimento, sem agrupamento em um step de login pendente. As gravacoes antigas
nao ganham retroativamente a etapa omitida: grave novamente o fluxo.

## Protecao da interface local

A interface atende apenas em `127.0.0.1`. Todas as rotas da API exigem um token aleatorio
por execucao, enviado automaticamente pela interface, e validam Host e Origin.
Requisicoes POST exigem `application/json`. A pagina nao pode ser embutida em frames
de outros sites. Recarregue a interface depois de reiniciar a ferramenta.
O token nao e persistido na configuracao nem incluido na URL.

---

## 3.1 Features sem URL, com texto didatico e sem excesso de `And`

Tres comportamentos mantem o cenario legivel para quem le como teste manual:

**1) URLs ficam no `env.js`, nunca na feature.**
Ao gerar, a ferramenta le `tests/support/env.js` (configuravel em `reuse.envFilePath`) e indexa
todas as URLs ja declaradas.

- URL **ja existente** -> reutiliza o getter atual (ex.: `getDemoUrl`). **Nada e alterado.**
- **Mesma origem** (inclusive http x https) -> reutiliza o getter e acrescenta so a rota; o protocolo
  e padronizado com o do `env.js`.
- **Mesma aplicacao em outro ambiente** de um mapa existente (ex.: `FRONTEND = { dev, maverick }`) ->
  acrescenta a chave do ambiente ao mapa; o Copilot ajusta o getter na revisao.
- URL **nova** -> cria a constante e o getter em um bloco gerenciado no fim do `env.js` e
  acrescenta o nome ao `module.exports`. A operacao e **idempotente** e so grava JavaScript valido.

**URL inicial (campo "1. Gravar"):** ao clicar em *Iniciar gravacao* a URL e cadastrada no `env.js`
(se ainda nao existir). Enquanto voce digita, a dica abaixo do campo mostra o que vai acontecer.

> **Fonte unica das URLs = `tests/support/env.js` do projeto.** A ferramenta nao guarda URL nenhuma na
> sua pasta (o `qa-skill.config.json` nao tem mais `startUrl`). O campo e preenchido com a URL da ultima
> gravacao a partir de um marcador no bloco gerenciado do `env.js`
> (`// Skill Recorder cucumber - URL inicial da ultima gravacao: getDemoPortalUrl()`, sem URL literal) e sugere
> todas as URLs ja cadastradas no `env.js`.

**Padrao de ambientes (QA, HML, DEV):** o ambiente vem de `QA_SKILL_TARGET_ENV` (`reuse.envVariable`). Sem a
variavel, os getters gerados abrem o **ambiente da URL informada em "1. Gravar"** (ex.: gravou em
`wwwqa` -> executa em `wwwqa`); a cada nova URL inicial esse padrao e atualizado. Os getters do proprio
projeto continuam com o padrao do arquivo (`dev`). Para trocar de ambiente muda-se **apenas um texto**:

```js
// https://wwwqa.demo.example.com/#  ->  host com o ambiente vira template
const DEMO_EXAMPLE_URL = 'https://www{env}.demo.example.com';
function getDemoExampleUrl(route = '') {
  return resolveEnvUrl(DEMO_EXAMPLE_URL, route, 'qa'); // sem QA_SKILL_TARGET_ENV -> wwwqa; QA_SKILL_TARGET_ENV=hml -> wwwhml
}
// host com ids diferentes por ambiente (Cloud Run) -> mapa { qa: 'https://...' } por ambiente
```

```gherkin
# antes
Given I access the page "https://demo-frontend-dev.run.app"
# depois
Given I access the "Frontend" page
```

**2) Rotulos didaticos em vez de IDs.**
O `LabelHumanizer` descarta candidatos tecnicos (`idSIButton9`, `btn_submit_01`, hashes, ids do
React) e prefere o texto visivel, o `value` do botao, o `<label>` associado ou o `aria-label`.
Quando tudo e tecnico, o identificador e convertido em texto (`txtNome` -> `Nome`).

**3) Cliques consecutivos viram um unico step com tabela.**
A partir de 3 cliques seguidos, em vez de varios `And eu clico em ...`:

```gherkin
When I click on the following elements in order
  | element |
  | Menu    |
  | Pedidos |
  | Novo    |
```

Cliques repetidos no mesmo elemento sao descartados automaticamente. Cliques em
controles de formulario (como `input`, `select`, `textarea`, roles textbox/combobox
e componentes customizados com nomes como `fsn-input-text`) interrompem o agrupamento;
preenchimentos continuam em passos `I fill ... with ...` separados. Assim, a tabela
representa apenas uma sequencia continua de cliques, sem misturar interacoes com campos
que exigem valores.

---

## 3.2 Parametros sempre validos (textos digitados pelo QA)

Todo texto capturado passa por `core/GherkinValue.js` — **a unica regra de escape do
projeto** — antes de entrar na feature. O objetivo e nunca gerar um parametro invalido
nem alterar o dado que sera digitado no teste.

| Risco | Tratamento |
|---|---|
| Aspas no valor (`Primeiro "Acesso"`) | Escapadas como `\"`, **sem trocar por aspas simples**: o valor digitado e preservado. |
| Barra invertida | Escapada como `\\`. |
| `\|` dentro de tabela de dados | Escapado como `\\\|` (o parser devolve o `\|` original). |
| Quebra de linha / tabulacao | Convertidas em espaco: o step nunca vaza para a linha seguinte. |
| Caracteres de controle e invisiveis | Removidos. |

Rotulos recebem uma protecao extra: **nunca podem conter o texto digitado** nem ser um
dado de exemplo. Sem isso, a feature ficaria assim:

```gherkin
# antes — rotulos invalidos e instaveis
When I fill "Someone@example.com" with "qa-user@example.test"

# depois
When I fill "E-mail" with "qa-user@example.test"
```

A escolha do rotulo segue esta ordem: texto de tela -> tipo do campo
(`email` -> `E-mail`) -> atributo legivel -> identificador humanizado.

Para conferir qualquer feature com o **parser oficial do Cucumber**:

```powershell
npm run validate -- C:\Projetos\app-tests\tests\features\15_Meu_Cenario.feature expressions.json C:\Projetos\app-tests
```

Esse comando usa as dependencias Cucumber instaladas no projeto de destino informado
explicitamente. O `npm run smoke` usa uma pagina ficticia e valida os steps gerados
com o matcher do proprio recorder, sem carregar arquivos de uma automacao externa.

---

## 3.1 Verificacao do projeto de destino

O botao **Verificar projeto** (e a geracao dos artefatos) confere se o projeto tem o necessario para
executar os cenarios: `package.json`, `@cucumber/cucumber`, Playwright, configuracao do Cucumber e
hooks que fornecem `this.page`. Ao **gerar**, o que faltar e criado sem sobrescrever nada:

- `package.json` (ou apenas as dependencias/script ausentes, preservando o restante);
- `cucumber.json` com `paths` e `require` apontando para hooks e steps;
- `tests/support/hooks.js` (abre o Chromium, expoe `this.page`, tira print em falhas).

### Runner: Cucumber ou playwright-bdd

O campo **Runner dos testes** define como os steps sao gerados e como o projeto e preparado
(em `Automatico`, detecta `playwright-bdd` no `package.json`/`playwright.config`; senao usa Cucumber):

| Runner | Steps | Preparacao criada | Executar |
|---|---|---|---|
| `cucumber` | `@cucumber/cucumber`, `this.page` | `cucumber.json` + `tests/support/hooks.js` | `npm test` / `npx cucumber-js` |
| `playwright-bdd` | `createBdd()`, fixture `{ page }` | `playwright.config.js` com `defineBddConfig` | `npx bddgen && npx playwright test` |

No `playwright-bdd` a dependencia e `playwright-bdd@^9` + `@playwright/test` (o v8 nao funciona com Playwright >= 1.60).
Adicione `.features-gen/` ao `.gitignore` do projeto. A validacao `cucumber-js --dry-run` da revisao so vale
para o Cucumber; no `playwright-bdd` o equivalente e o proprio `npx bddgen`.

A ferramenta **nao instala pacotes**: ao final ela mostra `npm install` e, se faltar o navegador da versao
do Playwright, `npx playwright install chromium`. Depois execute `npm test` (ou `npx cucumber-js`).
Variaveis dos hooks: `HEADED=1` (janela visivel) e `BROWSER_CHANNEL=chrome|msedge`.
Se o projeto usa `playwright-bdd`, a verificacao avisa: os steps gerados usam `@cucumber/cucumber`.

---

## 4. Rodando o projeto gerado

```powershell
npx cucumber-js tests/features/15_Meu_Cenario.feature `
  --require tests/step_definitions/**/*.js `
  --require tests/support/hooks.js
```

Os steps genericos usam `this.page` do World do Cucumber (ou `global.page`), o mesmo
padrao que os hooks do projeto de destino devem fornecer.

---

## 4.1 Revisao automatica com GitHub Copilot (Code Review + integracao ao codigo existente)

Sempre que **Gerar artefatos** e acionado (checkbox *Revisar com GitHub Copilot*, ligado por padrao),
a ferramenta executa em segundo plano:

1. **Analise deterministica de reuso** (`src/review/ReuseAnalyzer.js`), comparando os seletores do fluxo com:
   - os demais Page Objects gerados — `DUPLICADO` (mesmo label/seletor), `ALIAS` (mesmo seletor, outro label),
     `CONFLITO` (mesmo label, seletor diferente: o `SelectorCatalog` usaria o errado);
   - os Page Objects manuais do projeto (`reuse.scanPageDirs`) — `PAGE MANUAL` (xpath `//*[@id="x"]` = `#x`);
   - qualidade — `FRAGIL` (`nth-of-type`, cadeias longas) e `LABEL GENERICO` (`div`, `span`).
2. **Prompt para o Copilot** gravado em `reports/copilot/<cenario>-<data>.prompt.md` (pasta da ferramenta).
   Ele comeca com o contexto do time — *Engenheiro de QA Senior* (Clean Code, SOLID, DRY, sintaxe moderna,
   reuso via BasePage/Utils, preservar regras de negocio e loggers, sem comentarios no codigo, concisao e
   justificativa quando nao refatorar) — seguido da arquitetura, dos achados e das tarefas:
   - **reaproveitar** o Page da feature e os steps existentes, sem criar Pages por cenario ou `FlowPage` alternativos; geracoes legadas ainda podem solicitar integracao de um Page provisorio;
   - remover duplicados, preferir labels existentes, resolver conflitos (renomeando tambem na feature e no spec gerado);
   - **refatorar** o codigo existente relacionado ao fluxo (Page, BasePage, `GeneratedPage`, Utils, steps), sem alterar comportamento;
   - gravar o relatorio com as secoes *Integracao*, *Refatoracoes*, *Arquivos mantidos e justificativa*, *Problemas* e *Sugestoes*.
   O contexto fica em `src/review/CopilotPromptBuilder.js` (`SENIOR_QA_CONTEXT`); regras extras do time podem ir em
   `copilotReview.extraInstructions`.
3. **Execucao no Copilot**, conforme o canal escolhido:

   | Canal | Como funciona |
   |---|---|
   | `auto` (padrao) | Usa o Copilot CLI; se nao existir ou nao estiver autenticado, abre no Copilot Chat do VS Code. |
   | `cli` | `copilot -p ... --allow-tool=write --deny-tool=shell` no projeto de destino. Aplica, **valida** e gera o relatorio sozinho. |
   | `vscode` | `code chat -m agent` com o prompt, o Page e a feature anexados. O QA acompanha as edicoes no VS Code e depois clica em **Validar revisao** na ferramenta. |
   | `analysis` | Somente a analise/prompt, sem IA (util para colar manualmente no Chat). |

4. **Protecoes (canal CLI)**: antes da execucao e feito snapshot de tudo em `copilotReview.editableDirs`
   (padrao `tests/pages`, `tests/step_definitions`, `tests/utils`), da feature e do spec gerado. Outros specs nao recebem permissao de edicao. Alteracoes **fora** dessas pastas
   sao desfeitas individualmente (via `git`). **Todas** as alteracoes sao desfeitas se houver:
   - erro de sintaxe em qualquer `.js` alterado;
   - alteracao em `SelectorCatalog.js`/`UrlCatalog.js`, ou `GeneratedPage.js` perdendo algum metodo publico;
   - remocao ou alteracao de uma expressao de step existente, inclusive aliases como `Tab`,
     mesmo com `copilotReview.dryRun=false`;
   - label usado na feature ou nas chamadas `ui` do spec que o `SelectorCatalog` (carregado de verdade, em processo isolado) nao encontra mais;
   - feature perdendo steps; falha ou timeout do Copilot;
   - `cucumber-js --dry-run` com step **indefinido/ambiguo novo**, erro de carga ou menos cenarios que antes
     (comparado com uma execucao de linha de base feita antes do Copilot; ~15 s cada).
   Se um Page provisorio de geracao legada ficar vazio (tudo integrado/reaproveitado), sem metodos,
   outras implementacoes ou referencias no codigo de testes, ele e **removido** automaticamente.
   A mesma limpeza acontece ao clicar em **Validar revisao** no VS Code.
   O Page principal da feature e Pages manuais nunca sao removidos por essa limpeza.

No canal VS Code, essas verificacoes sao acionadas por **Validar revisao** depois
das edicoes; a ferramenta preserva o checkpoint e bloqueia novas geracoes enquanto
elas nao passarem. Ao contrario do CLI, uma falha nao desfaz os arquivos do QA:
os problemas sao exibidos para correcao e nova validacao.
Em revisao manual (`analysis`), o QA ainda deve validar todas as features com
`cucumber-js --dry-run` antes de aceitar as alteracoes.

O status aparece no card **4. Resultado** (arquivos alterados/removidos e o relatorio
`*.review.md`). O botao **Revisar novamente com Copilot** reexecuta sobre a ultima geracao.

**Pre-requisitos**: Copilot CLI autenticado (`npm i -g @github/copilot`, depois `copilot` e `/login`)
**ou** VS Code com GitHub Copilot Chat e o comando `code` no PATH.

### Usar o Copilot em outro projeto ou computador

1. Copie a pasta portatil `dist\QA-Skill-Recorder\` e informe o novo projeto
   Playwright no campo **Projeto de destino**.
2. No computador de destino, instale o GitHub Copilot CLI separadamente
   (`npm i -g @github/copilot`), execute `copilot` e use `/login` com a conta
   desejada. A conta precisa ter acesso ao GitHub Copilot.
3. Como alternativa, use o Copilot Chat no VS Code conectado a conta desejada,
   com o comando `code` no PATH. No modo `auto`, a ferramenta tenta o CLI
   primeiro e usa o VS Code se ele nao estiver disponivel ou autenticado.

A autenticacao e gerenciada pelo CLI ou pelo VS Code, nao pela configuracao
do Skill Recorder. Nao coloque senhas ou tokens nos arquivos da ferramenta.
O CLI herda as variaveis de ambiente do processo: verifique se nao ha
credenciais de outra conta configuradas no ambiente do computador de destino.
Antes de compartilhar a pasta, revise a configuracao e `reports\`, que podem
conter caminhos locais, gravacoes, prompts e outras informacoes sensiveis.

---

## 5. Gerando/atualizando a pasta portatil (tech lead)

```powershell
cd tools\qa-skill-recorder
node scripts\vendor-playwright.js   # copia o playwright-core (so precisa 1x)
npm run build                       # gera dist\QA-Skill-Recorder\
```

O build **nao precisa de internet nem de npm**: usa o `csc.exe` do Windows para compilar o
launcher nativo e embarca o `node.exe` da maquina em `runtime\`. Ao final, um atalho
`Skill Recorder cucumber.lnk` e criado na raiz de `tools\qa-skill-recorder\` apontando para o `.exe`.

Basta zipar `dist\QA-Skill-Recorder\` e compartilhar. A pasta contem:

```
Skill Recorder cucumber.exe   launcher nativo
Iniciar.cmd             alternativa sem .exe
runtime\node.exe        runtime embarcado
bin\ src\               aplicacao
node_modules\playwright-core
qa-skill.config.json    configuracao editavel
```

> Alternativa com binario unico: `npm run build:exe` (usa `@yao-pkg/pkg`, exige acesso ao npm).

### Requisitos na maquina do QA

Apenas **Microsoft Edge** ou **Google Chrome** instalado. Nao e necessario Node.js nem
`playwright install`.

---

## 6. Configuracao (`qa-skill.config.json`)

Fica ao lado do `.exe` e pode ser editado (a interface tambem grava nele).

| Chave | Descricao |
|---|---|
| `language` | `en` ou `pt` — idioma do Gherkin gerado. |
| `browserChannel` | `msedge`, `chrome` ou `""` (Chromium do Playwright). |
| `output.projectRoot` | Projeto Playwright de destino (vazio = detectado acima da pasta da ferramenta; nunca a pasta da ferramenta). |
| `output.specDir` | Spec Playwright de apoio, relativo ao projeto (padrao `tests/specs`). |
| `output.featureDir` / `stepsDir` / `pagesDir` | Caminhos relativos ao projeto de destino (padrao `tests/features`, `tests/step_definitions/shared`, `tests/pages`). `tests/features/generated` antigo e migrado para `tests/features`. |
| `output.featureStepsDir` | Raiz dos steps especificos de cada feature (padrao `tests/step_definitions`). |
| `reuse.scanFeatureDirs` | Onde procurar features existentes pelo nome (padrao `tests/features`, com subpastas). |
| `output.pageSupportDir` | Infraestrutura gerada (`GeneratedPage`, `SelectorCatalog`, `UrlCatalog`), padrao `tests/pages/base`. |
| `output.sessionsDir` | Sessoes gravadas e logs/prompts do Copilot, relativo a pasta da ferramenta (padrao `reports`). Nunca recebe codigo de cenario. |
| `reuse.scanStepDirs` | Onde procurar steps existentes para reaproveitar. |
| `reuse.scanPageDirs` | Onde procurar Page Objects manuais para a analise de reuso (padrao `tests/pages`). |
| `reuse.basePagePath` | `BasePage` do projeto a ser herdado. |
| `reuse.envFilePath` | Arquivo de ambiente onde as URLs sao lidas e registradas (padrao `tests/support/env.js`). |
| `reuse.envVariable` / `reuse.defaultEnv` | Variavel que escolhe o ambiente (`QA_SKILL_TARGET_ENV`) e padrao quando ela nao existe (`dev`). |
| `reuse.registerStartUrl` | Cadastra a URL inicial no `env.js` ao iniciar a gravacao (padrao `true`). |
| `capture.ignoreSelectors` | Elementos que nunca devem ser gravados. |
| `copilotReview.enabled` | Liga/desliga a revisao com Copilot apos gerar. |
| `copilotReview.mode` | `auto`, `cli`, `vscode` ou `analysis`. |
| `copilotReview.timeoutSeconds` | Tempo maximo do Copilot CLI (padrao 900). |
| `copilotReview.model` | Modelo do Copilot CLI (vazio = padrao). |
| `copilotReview.cliPath` / `codePath` | Caminho explicito do `copilot` / `code`, se nao estiverem no PATH. |
| `copilotReview.allowEditExistingCode` | Permite ao Copilot refatorar Pages/Steps/Utils existentes (padrao `true`; `false` = so arquivos gerados). |
| `copilotReview.editableDirs` | Pastas que o Copilot pode alterar (padrao `tests/pages`, `tests/step_definitions`, `tests/utils`). |
| `copilotReview.dryRun` | Valida com `cucumber-js --dry-run` antes/depois da revisao (padrao `true`). |
| `copilotReview.cucumberConfig` / `dryRunPaths` | Config do Cucumber (le o `require`) e features validadas (padrao `cucumber.json`, `tests/features/**/*.feature`). |
| `copilotReview.extraInstructions` | Regra adicional anexada ao prompt (ex.: convencoes do time). |
| `server.port` | Porta TCP da interface: inteiro entre 1 e 65535 (padrao 7788). Valores invalidos sao rejeitados. |

Linha de comando: `--project`, `--url`, `--port`, `--language`, `--browser`, `--no-open`, `--help`.

Se a porta estiver ocupada, a ferramenta tenta ate nove portas seguintes, sem ultrapassar 65535.
A abertura automatica aceita apenas a URL local da interface e usa argumentos separados, sem shell.
Se o navegador nao puder ser aberto, a interface continua disponivel e o log informa a URL para acesso manual.

---

## 7. Arquitetura

```
src/
  core/        modelo e contratos (RecordedAction, LabelHumanizer, GherkinValue, ports, naming) — sem I/O
  recorder/    captura com Playwright + script injetado na pagina
  mapper/      acoes -> Gherkin (normalizador + regras plugaveis + frases i18n)
  generator/   feature, Page Objects, UrlCatalog/EnvUrlRegistry, step definitions, spec Playwright
  review/      analise de reuso + integracao GitHub Copilot (CLI/VS Code) com validacao e rollback
  infra/       config, disco, logger, store JSONL
  app/         SkillApplication (fachada que orquestra tudo)
  ui/          servidor HTTP minimo + interface web
```

| Principio | Onde aparece |
|---|---|
| **SRP** | Capturar, normalizar, mapear, gerar e persistir sao modulos distintos. |
| **OCP** | Novo comportamento Gherkin = nova regra em `mapper/rules` (`LoginRule`, `NavigationRule`, `ConsecutiveClickRule`); novo idioma = nova chave em `phrases.js`. |
| **LSP** | `CatalogDrivenPage` substitui `GeneratedPage` sem quebrar contrato. |
| **ISP** | Ports pequenos e focados (`ActionStore`, `ArtifactWriter`, `Recorder`, `Logger`). |
| **DIP** | `SkillApplication` e os geradores dependem de abstracoes injetadas, nunca de implementacoes. |
| **DRY** | `StepRepository` impede steps duplicados; comportamento vive so em `GeneratedPage`; seletores sao dados; `GherkinValue` concentra todo o escape. |

### Desenvolvimento

```powershell
npm test                    # testes unitarios das regras e geradores
npm run smoke               # gravacao real ponta-a-ponta + validacao no parser do Cucumber
node scripts\check-reuse.js # mostra quais steps do projeto serao reaproveitados
npm start                   # sobe a interface em modo dev
```

---

## 8. Limitacoes conhecidas

- Captura `<canvas>`, drag-and-drop e atalhos complexos de forma limitada.
- Steps de negocio (regras, banco, API) continuam sendo escritos manualmente — a interface
  lista esses casos como `implementar manualmente`.
- Rotulos duplicados na mesma pagina recebem sufixo (`Salvar (2)`); renomeie no Page Object
  para deixar o cenario mais legivel.
