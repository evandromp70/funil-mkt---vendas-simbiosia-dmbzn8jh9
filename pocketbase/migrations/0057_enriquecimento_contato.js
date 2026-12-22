// SPEC-3-005 / F3-T16 — onde fica o resultado do fornecedor de faturamento e decisor.
//
// Por que esta coleção fica no FUNIL, e não na Fábrica:
//   1. A chave do fornecedor (LUSHA_API_KEY) está no cofre do Funil, junto do conector
//      `fornecedor_dados` que governa modo e teto de custo.
//   2. O decisor é uma PESSOA, e a autoridade de pessoa é o Funil (decisão de 25/11).
//   3. RN-02 e RN-03 dependem de `pessoas` e `bloqueios_contato`, que só existem aqui. Aplicar
//      essas regras noutro app seria decidir sem ver o dado que decide.
//
// `enriquecimentos_contato` guarda o que o fornecedor devolveu, quanto custou e por que não
// entrou, quando não entrou.
migrate(
  (app) => {
    const regraAdmin = "@request.auth.id != '' && @request.auth.role = 'admin'"

    if (!app.hasTable('enriquecimentos_contato')) {
      const c = new Collection({
        name: 'enriquecimentos_contato',
        type: 'base',
        listRule: regraAdmin,
        viewRule: regraAdmin,
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
          {
            name: 'empresa',
            type: 'relation',
            required: true,
            collectionId: app.findCollectionByNameOrId('empresas').id,
            maxSelect: 1,
          },
          {
            name: 'pessoa',
            type: 'relation',
            collectionId: app.findCollectionByNameOrId('pessoas').id,
            maxSelect: 1,
          },
          { name: 'fonte', type: 'text' },
          { name: 'fornecedor', type: 'text' },
          {
            name: 'papel',
            type: 'select',
            maxSelect: 1,
            values: ['decisor', 'influenciador', 'empresa'],
          },
          // O payload vem inteiro, e por isso vai em texto com limite alto: json do Skip chega
          // no hook como array de bytes, e text sem max corta em 5.000 (lição da F3-T15).
          { name: 'dados_json', type: 'text', max: 500000 },
          { name: 'faturamento_faixa', type: 'text' },
          { name: 'faturamento_min', type: 'number' },
          { name: 'faturamento_max', type: 'number' },
          { name: 'cargo', type: 'text' },
          { name: 'nome_decisor', type: 'text' },
          { name: 'email_decisor', type: 'text' },
          { name: 'telefone_decisor', type: 'text' },
          { name: 'linkedin_decisor', type: 'text' },
          // custo REAL, tirado de isCreditCharged do fornecedor — não de tabela de preço
          { name: 'custou_credito', type: 'bool' },
          { name: 'custo_centavos', type: 'number', onlyInt: true },
          {
            name: 'estado',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['aplicado', 'simulado', 'bloqueado', 'pendente', 'sem_decisor', 'falhou'],
          },
          { name: 'motivo_codigo', type: 'text' },
          { name: 'motivo', type: 'text' },
          { name: 'lote', type: 'text' },
          {
            name: 'ambiente',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['teste', 'producao'],
          },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE INDEX idx_enriq_contato_empresa ON enriquecimentos_contato (empresa)',
          'CREATE INDEX idx_enriq_contato_estado ON enriquecimentos_contato (estado)',
        ],
      })
      app.save(c)
    }

    // Espelho da configuração da Receita que já existe na Fábrica: aqui só o que o Funil
    // precisa para relatar cobertura e custo do lote do fornecedor.
    if (!app.hasTable('enriquecimento_lotes')) {
      const c = new Collection({
        name: 'enriquecimento_lotes',
        type: 'base',
        listRule: regraAdmin,
        viewRule: regraAdmin,
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
          { name: 'lote_id', type: 'text', required: true },
          { name: 'fonte', type: 'text' },
          { name: 'total', type: 'number', onlyInt: true },
          { name: 'aplicados', type: 'number', onlyInt: true },
          { name: 'simulados', type: 'number', onlyInt: true },
          { name: 'bloqueados', type: 'number', onlyInt: true },
          { name: 'pendentes', type: 'number', onlyInt: true },
          { name: 'custou_credito', type: 'number', onlyInt: true },
          { name: 'custo_centavos', type: 'number', onlyInt: true },
          { name: 'cobertura_json', type: 'text', max: 100000 },
          {
            name: 'estado',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['concluido', 'parcial', 'pausado_teto'],
          },
          {
            name: 'ambiente',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['teste', 'producao'],
          },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: ['CREATE UNIQUE INDEX idx_enriq_lote_id ON enriquecimento_lotes (lote_id)'],
      })
      app.save(c)
    }
  },
  (app) => {
    for (const nome of ['enriquecimento_lotes', 'enriquecimentos_contato']) {
      try {
        app.delete(app.findCollectionByNameOrId(nome))
      } catch (_) {}
    }
  },
)
