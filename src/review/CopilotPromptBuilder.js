'use strict';

const path = require('path');

const KIND_LABELS = Object.freeze({
  duplicate: 'DUPLICADO',
  alias: 'ALIAS',
  conflict: 'CONFLITO',
  handwritten: 'PAGE MANUAL',
  'same-page-alias': 'ALIAS NO PAGE',
  fragile: 'FRAGIL',
  'generic-label': 'LABEL GENERICO',
});

/** Contexto de Code Review definido pelo time de QA (aplicado a toda revisao). */
const SENIOR_QA_CONTEXT = [
  '## Objetivo e escopo',
  'Atue como Engenheiro de QA Sênior em Playwright JS/TS: integre e revise o cenário novo com Clean Code, SOLID e DRY.',
  'Preserve comportamento, regras de negócio, validações e loggers. Use sintaxe moderna quando houver ganho real, sem comentários explicativos ou abstrações desnecessárias.',
  '**Justificativa de Manutenção:** sem ganho de legibilidade, performance ou reuso, mantenha o código e justifique brevemente.',
  'Leia primeiro os artefatos abaixo, focando o cenário novo e seu código. Consulte BasePage, GeneratedPage, Utils, steps e outros Pages por buscas direcionadas para confirmar contratos e reuso antes de criar lógica.',
  'Amplie a leitura conforme dependências, achados ou usos de APIs alteradas; não revise o projeto inteiro nem refatore infraestrutura sem necessidade do fluxo.',
  'Ausência de achados automáticos não dispensa revisar steps pendentes, integração e comportamento. Não releia arquivos inalterados sem necessidade.',
];

const toPosix = (value) => String(value || '').replace(/\\/g, '/');

/**
 * Monta as instrucoes (markdown) entregues ao GitHub Copilot para integrar o codigo gravado ao
 * projeto Playwright de destino (junto do codigo existente) e revisa-lo com o contexto de QA Senior.
 * O texto fica em arquivo para: nao estourar o limite de linha de comando do Windows,
 * servir como trilha de auditoria e funcionar tanto no Copilot CLI quanto no Copilot Chat.
 */
class CopilotPromptBuilder {
  /**
   * @param {object} params
   * @param {string} params.projectRoot
   * @param {{pageFile: string, featureFile: string, stepsFile?: string, pagesDir: string, supportDir?: string, stepsDir: string, featureDir: string}} params.artifacts
   * @param {ReturnType<import('./ReuseAnalyzer').ReuseAnalyzer['analyze']>} params.analysis
   * @param {string} params.reportFile arquivo onde o Copilot deve gravar o relatorio
   * @param {string[]} [params.protectedFiles] arquivos que nao podem ser alterados
   * @param {boolean} [params.allowEditExistingCode] permite refatorar Pages/Steps/Utils existentes
   * @param {string[]} [params.editableDirs] pastas (relativas ao projeto) que podem ser alteradas
   * @param {boolean} [params.dryRun] a ferramenta valida com cucumber --dry-run apos a revisao
   * @param {string} [params.extraInstructions]
   * @param {{featureStartLine: number, featureEndLine: number, pendingLines: number[]|null}} [params.reviewContext]
   */
  build({
    projectRoot,
    artifacts,
    analysis,
    reportFile,
    protectedFiles = [],
    allowEditExistingCode = true,
    editableDirs = [],
    dryRun = false,
    extraInstructions = '',
    reviewContext,
  }) {
    // Arquivos fora do projeto (ex.: relatorio na pasta da ferramenta) usam caminho absoluto.
    const rel = (file) => {
      const relative = path.relative(projectRoot, file);
      return toPosix(!relative || relative.startsWith('..') || path.isAbsolute(relative) ? file : relative);
    };
    const supportDir = artifacts.supportDir || artifacts.pagesDir;
    const summary = analysis.summary;

    const kinds = new Set(analysis.items.flatMap((item) => item.findings.map((finding) => finding.kind)));
    const repeatedKinds = new Set(['fragile', 'generic-label']);
    const grouped = [...repeatedKinds].flatMap((kind) => {
      const items = analysis.items.filter((item) => item.findings.some((finding) => finding.kind === kind));
      if (!items.length) return [];
      return [
        `- [${KIND_LABELS[kind]}] ${kind === 'fragile' ? 'Seletores posicionais/cadeias frágeis; melhorar somente com evidência.' : 'Labels genéricos; usar nomes descritivos sem alterar comportamento.'}`,
        ...items.map((item) => `  - ${JSON.stringify([item.label, item.selector, item.frames])}`),
      ];
    });
    const findings = analysis.items
      .map((item) => ({ ...item, findings: item.findings.filter((finding) => !repeatedKinds.has(finding.kind)) }))
      .filter((item) => item.findings.length)
      .map((item) => {
        const frames = item.frames.length ? ` (frames: ${item.frames.join(' > ')})` : '';
        const lines = item.findings.map((finding) => `    - [${KIND_LABELS[finding.kind] || finding.kind}] ${finding.detail}`);
        return [`- '${item.label}' -> \`${item.selector}\`${frames}`, ...lines].join('\n');
      });

    const relatedPages = [...new Set(analysis.items.flatMap((item) => item.findings.map((finding) => finding.file)).filter(Boolean))];
    const featurePage = artifacts.featurePageFile || artifacts.pageFile;
    const fallbackPage = artifacts.featurePageFile && path.resolve(artifacts.featurePageFile) !== path.resolve(artifacts.pageFile);
    const scenario = artifacts.scenarioName ? `\`${artifacts.scenarioName}\`` : 'novo';
    const editable = editableDirs.map((dir) => `\`${toPosix(dir)}\``).join(', ') || `\`${rel(artifacts.pagesDir)}\``;
    const envChanges = artifacts.envFile && artifacts.envChanges?.length ? artifacts.envChanges : [];
    const envFile = envChanges.length ? rel(artifacts.envFile) : '';
    const envVariable = artifacts.envVariable || 'QA_SKILL_TARGET_ENV';
    const describeEnvChange = (change) =>
      change.status === 'recordedEnv'
        ? `- \`${change.accessor}()\` passa a abrir \`${change.envToken}\` quando \`${envVariable}\` não estiver definida (ambiente da URL inicial \`${change.url}\`)`
        : change.status === 'variant'
        ? `- \`${change.url}\` -> chave \`${change.envToken}\` adicionada ao mapa \`${change.constName}\`` +
          (change.needsGetterUpdate ? ` (o getter \`${change.accessor}()\` ainda **não** considera esse ambiente)` : '')
        : `- \`${change.url}\` -> \`${change.accessor}()\` (\`${change.constName}\` = \`${change.value}\`, ${
            { template: `template com \`{env}\` (gravada em ${change.envToken})`, map: `mapa por ambiente (${change.envToken})`, plain: 'origem fixa' }[change.kind] || change.kind
          })`;
    const envSection = envChanges.length
      ? [
          `## URLs e ambientes (\`${envFile}\`)`,
          '',
          ...envChanges.map(describeEnvChange),
          `- Fonte única de URLs: \`${envFile}\`; a feature usa nomes de página. Reutilize URLs equivalentes e o protocolo do mesmo host.`,
          `- Ambiente: \`${envVariable}\`. Sem ela, getters gerenciados usam o ambiente gravado (3º argumento de \`resolveEnvUrl\`); os demais mantêm seu padrão.`,
          '- Reutilize `resolveEnvUrl(source, route, recordedEnv)`: template `{env}` para host variável pelo ambiente; mapa para hosts distintos.',
          '- Ajuste getters marcados para considerar a chave nova sem mudar ambientes anteriores, URLs existentes, defaults ou exports.',
          '',
        ]
      : [];

    return [
      '# Code Review e integração do código gravado — Skill Recorder cucumber',
      '',
      `Projeto Playwright + Cucumber de destino: \`${toPosix(projectRoot)}\`.`,
      ...SENIOR_QA_CONTEXT,
      '',
      '## Como a automação gerada funciona (leia antes de alterar)',
      '',
      `- \`${rel(path.join(supportDir, 'GeneratedPage.js'))}\`: ações/validações genéricas; herda BasePage quando existente. Preserve métodos públicos e module.exports.`,
      `- Pages exportados com \`static selectors\` ficam **diretamente** em \`${rel(artifacts.pagesDir)}\`; formato: \`'Label': { selector: '...', frames: [...] },\` (uma entrada por linha).`,
      `- \`${rel(path.join(supportDir, 'SelectorCatalog.js'))}\` indexa esses Pages sem subpastas: labels globais, primeiro arquivo alfabético vence.`,
      '- Steps genéricos resolvem labels pelo catálogo; todo label de elemento na feature/spec precisa existir em algum desses Pages.',
      '',
      '## Artefatos desta geração',
      '',
      artifacts.featureExisted
        ? `- Feature **existente**: \`${rel(artifacts.featureFile)}\` — o cenário ${scenario} foi adicionado ao final do arquivo.`
        : `- Feature nova: \`${rel(artifacts.featureFile)}\` (cenário ${scenario}).`,
      `- Page Object da feature (mesmo nome da feature): \`${rel(featurePage)}\``,
      fallbackPage
        ? `- Seletores gravados provisoriamente em \`${rel(artifacts.pageFile)}\` (classe \`${analysis.className}\`): o Page da feature não pôde ser editado automaticamente.`
        : `- Seletores do fluxo: adicionados ao \`static selectors\` de \`${rel(artifacts.pageFile)}\` (classe \`${analysis.className}\`).`,
      artifacts.featureStepsFile ? `- Steps específicos da feature (mesmo nome da feature): \`${rel(artifacts.featureStepsFile)}\`` : null,
      artifacts.stepsFile ? `- Steps genéricos compartilhados: \`${rel(artifacts.stepsFile)}\`` : '- Steps genéricos: nenhum novo (todos reaproveitados).',
      artifacts.specFile
        ? `- Spec Playwright de apoio: \`${rel(artifacts.specFile)}\` (reutiliza GeneratedPage e SelectorCatalog; não duplique seletores/esperas).`
        : '- Execucao somente pelo Cucumber: mantenha os valores de preenchimento na feature; nao crie spec de apoio nem copie esses valores para Pages ou steps.',
      reviewContext
        ? `- Leitura inicial da feature: linhas ${reviewContext.featureStartLine}-${reviewContext.featureEndLine}; inclua cabeçalho, Background e contexto de tags quando necessários. Confira as linhas antes de editar: podem mudar.`
        : null,
      artifacts.reviewLabels
        ? `- Labels do fluxo (incluem reuso em outros Pages): ${JSON.stringify(artifacts.reviewLabels)}. Localize essas entradas e suas dependências antes de ler o Page inteiro.`
        : null,
      '',
      ...envSection,
      '## Pages relacionados aos achados',
      ...(relatedPages.length ? relatedPages.map((file) => `- ${rel(file)}`) : ['- Nenhum; busque equivalentes conforme necessário, não suponha ausência de reuso.']),
      '',
      '## Análise automática prévia (determinística)',
      '',
      `Seletores analisados${artifacts.reviewLabels ? ' do fluxo' : ' no Page'}: ${summary.total} | reaproveitáveis: ${summary.reusable} | duplicados: ${summary.duplicate}` +
        ` | alias: ${summary.alias} | conflitos: ${summary.conflict} | frágeis: ${summary.fragile} | labels genéricos: ${summary.genericLabel}`,
      '',
      ...(findings.length || grouped.length ? [...findings, ...grouped] : ['- Nenhum achado automático.']),
      '',
      '## Integração',
      '- Preserve os nomes e arquivos principais de feature, Page e steps específicos.',
      '- Reaproveite os arquivos existentes da feature e os steps compartilhados; não crie Pages por cenário ou arquivos FlowPage alternativos. Se a integração segura estiver bloqueada, relate a pendência no arquivo existente.',
      fallbackPage
        ? `- Integre \`${rel(artifacts.pageFile)}\` ao \`static selectors\` de \`${rel(featurePage)}\` sem duplicar labels; deixe o provisório com \`static selectors = {};\` para a ferramenta removê-lo.`
        : '- Mantenha seletores no Page da feature; remova somente duplicados recém-gravados, sem mover entradas para outras features.',
      kinds.has('duplicate') ? '- [DUPLICADO] Remova entradas novas com mesmo label, seletor e frames já disponíveis em outro Page.' : null,
      kinds.has('alias') || kinds.has('same-page-alias')
        ? '- [ALIAS] Mesmo elemento e frames: prefira label existente; remova entrada redundante e ajuste só os labels entre aspas no cenário. Labels distintos podem permanecer quando melhoram a leitura (ex.: Avançar/Entrar/Sim).'
        : null,
      kinds.has('conflict') ? '- [CONFLITO] Mesmo label para alvos distintos: renomeie o novo label no Page, cenário e spec, sem ambiguidade.' : null,
      kinds.has('handwritten') ? '- [PAGE MANUAL] Reutilize seletor mais estável apenas se comprovadamente identificar o mesmo elemento e frames.' : null,
      kinds.has('fragile') || kinds.has('generic-label')
        ? '- [FRÁGIL/LABEL GENÉRICO] Melhore seletor/label somente com evidência no projeto; sem ela, relate a pendência, não invente seletores.'
        : null,
      '- Novos helpers em BasePage/Utils só com ganho real de reuso parametrizado; steps novos só se nenhum existente cobrir o texto, sem ambiguidade.',
      artifacts.featureStepsFile
        ? reviewContext?.pendingLines?.length === 0
          ? '- Nenhum stub literal `return \'pending\'` localizado nos steps específicos; não leia o arquivo inteiro só para procurá-lo. Isso não comprova implementação: confira cobertura e comportamento dos steps usados pelo cenário.'
          : `- Verifique e implemente os stubs \`return 'pending'\` do cenário em \`${rel(artifacts.featureStepsFile)}\`${reviewContext?.pendingLines?.length ? ` (candidatos nas linhas ${reviewContext.pendingLines.join(', ')})` : ''} com Page/BasePage/Utils existentes. Genéricos ficam compartilhados, nunca copiados para steps da feature.`
        : null,
      artifacts.featureExisted
        ? `- Feature existente: altere somente o cenário ${scenario} (último); preserve demais cenários, cabeçalho e tags.`
        : null,
      artifacts.specFile
        ? '- Sincronize labels do spec com o cenário; preserve ordem, valores e validações. Não invente login/massa nem remova fixme sem implementar e verificar a preparação. Em spec compartilhado, preserve testes anteriores.'
        : null,
      '',
      '## Regras obrigatórias',
      '',
      `- Altere apenas arquivos dentro de: ${editable}, a feature gerada${artifacts.specFile ? `, \`${rel(artifacts.specFile)}\`` : ''}${envFile ? ` e \`${envFile}\`` : ''}. A ferramenta desfaz qualquer alteração fora disso.`,
      allowEditExistingCode
        ? '- Refatore código existente somente se necessário ao fluxo; preserve APIs públicas, consultando seus usos antes de alterá-las.'
        : '- **Não altere** código escrito manualmente: apenas os arquivos gerados pelo Skill Recorder cucumber.',
      '- Não altere texto fixo dos steps, mova/renomeie Pages/Steps existentes ou quebre requires.',
      '- Preserve TODOS os steps existentes, inclusive os de outros cenários em arquivos compartilhados (ex.: `And Tab`).',
      '- Não substitua arquivos compartilhados por um catálogo gerado; acrescente somente definições ausentes, preservando helpers, exports e logs.',
      '- Expressões Cucumber são contratos públicos: não remova aliases nem restrinja expressões opcionais (ex.: `I click( on) {string}`).',
      '- Contratos de steps, incluindo flags de regex, são verificados mesmo sem dry-run. No VS Code, peça **Validar revisão**; novas gerações ficam bloqueadas até passar.',
      '- Não execute comandos de shell, não instale pacotes, não faça commit.',
      dryRun
        ? '- A ferramenta executa `cucumber-js --dry-run` de todas as features configuradas após CLI ou em Validar revisão no VS Code. Até isso ocorrer, validação pendente; não declare aprovação sem evidência.'
        : null,
      ...protectedFiles.map((file) => `- **Não altere** \`${rel(file)}\` (regenerado pela ferramenta).`),
      extraInstructions ? `- ${extraInstructions}` : null,
      '',
      '## Relatório (obrigatório)',
      '',
      `Ao final, grave o relatório em \`${rel(reportFile)}\` com as seções:`,
      '`## Resumo`, `## Integração com o código existente` (arquivo: antes -> depois), `## Refatorações aplicadas`,',
      '`## Arquivos mantidos e justificativa`, `## Problemas encontrados no code review`, `## Sugestões que exigem decisão do QA`.',
      'Até 600 palavras, sem repetir regras, código ou achados. Agrupe arquivos mantidos pelo motivo; use "Nenhum" em seções vazias.',
      'Não omita problemas, evidências ou pendências para cumprir esse limite; exceda-o se necessário. Na resposta do Chat, apenas status e caminho do relatório.',
      '',
    ]
      .filter((line) => line !== null)
      .filter((line, index, all) => !(line === '' && all[index - 1] === ''))
      .join('\n');
  }
}

module.exports = { CopilotPromptBuilder, SENIOR_QA_CONTEXT };
