// SPEC-3-002 / F3-T06 — outbox do Funil (SYNC-IDA-VOLTA, lado de VOLTA).
//
// Por que existe: o Funil é a fonte de verdade de estado comercial, proteção e primeira
// abordagem. Até aqui ele só exportava uma FIXTURE que alguém aplicava à mão na Fábrica.
// O outbox é a fila durável: grava o fato, envia depois, e o que não saiu entra sozinho quando
// a Fábrica voltar (é o que a F3-T07 vai reconciliar).
//
// Espelho do outbox da Fábrica (migration 0011 do 50248). Mesmas garantias, papel trocado:
// aqui a origem é `funil` e o destino é a Fábrica.
//
// `createRule: null` e `deleteRule: null`: só hook interno escreve, ninguém apaga histórico
// pela API. Admin lê e pode reprocessar.
migrate(
  (app) => {
    if (!app.hasTable('sync_outbox')) {
      const regraAdmin = "@request.auth.id != '' && @request.auth.role = 'admin'"
      const c = new Collection({
        name: 'sync_outbox',
        type: 'base',
        listRule: regraAdmin,
        viewRule: regraAdmin,
        createRule: null,
        updateRule: regraAdmin,
        deleteRule: null,
        fields: [
          { name: 'evento_id', type: 'text', required: true },
          {
            name: 'origem',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['fabrica', 'funil'],
          },
          {
            name: 'ambiente',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['teste', 'real'],
          },
          { name: 'tipo_evento', type: 'text', required: true },
          {
            name: 'dominio',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['cadastro', 'catalogo', 'pontuacao', 'comercial', 'protecao', 'alias'],
          },
          { name: 'entidade_global_id', type: 'text' },
          { name: 'revisao', type: 'number', required: true, onlyInt: true },
          { name: 'payload_hash', type: 'text', required: true },
          { name: 'payload', type: 'json' },
          { name: 'referencia_ator_mapeada', type: 'text' },
          {
            name: 'estado',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['pendente', 'enviado', 'falhou', 'esgotado'],
          },
          { name: 'tentativas', type: 'number', onlyInt: true },
          { name: 'proxima_tentativa', type: 'date' },
          { name: 'ultimo_erro', type: 'text' },
          { name: 'enviado_em', type: 'date' },
          { name: 'resposta', type: 'json' },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE UNIQUE INDEX idx_sync_outbox_evento ON sync_outbox (evento_id)',
          'CREATE INDEX idx_sync_outbox_estado ON sync_outbox (estado, proxima_tentativa)',
        ],
      })
      app.save(c)
    }
  },
  (app) => {
    try {
      app.delete(app.findCollectionByNameOrId('sync_outbox'))
    } catch (_) {}
  },
)
