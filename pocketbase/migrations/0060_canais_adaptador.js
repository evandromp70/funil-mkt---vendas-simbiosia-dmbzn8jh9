// SPEC-3-006 / F3-T18 — adaptador comum dos canais.
//
// O problema que estas tabelas resolvem: hoje cada canal da fase 2 responde por fixture, e
// não existe lugar para (a) registrar um ENVIO com o ID que o provedor devolveu, (b) guardar
// o evento do webhook com idempotência e ordem, e (c) contar o limite diário por remetente.
//
// Três coleções:
//   `canal_envios`  — o envio. Guarda o ID do provedor (correlação), o estado e o motivo.
//   `canal_eventos` — o que o provedor mandou de volta. Um evento por (provedor, evento_id):
//                     é o que faz duplicado não ter efeito e fora de ordem não regredir estado.
//   `canal_limites` — contador diário por canal e remetente. Sem isso o limite é promessa.
migrate(
  (app) => {
    const regraAdmin = "@request.auth.id != '' && @request.auth.role = 'admin'"

    if (!app.hasTable('canal_envios')) {
      const c = new Collection({
        name: 'canal_envios',
        type: 'base',
        listRule: "@request.auth.id != ''",
        viewRule: "@request.auth.id != ''",
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
          {
            name: 'canal',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['email', 'whatsapp', 'linkedin'],
          },
          { name: 'remetente', type: 'text', required: true },
          { name: 'destinatario', type: 'text', required: true },
          { name: 'assunto', type: 'text' },
          { name: 'corpo', type: 'text', max: 20000 },
          // correlation_id é NOSSO; provedor_id é o que o provedor devolve. Os dois existem
          // porque o webhook só conhece o do provedor, e a tela só conhece o nosso.
          { name: 'correlation_id', type: 'text', required: true },
          { name: 'provedor_id', type: 'text' },
          {
            name: 'estado',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['pendente', 'enviado', 'entregue', 'lido', 'respondido', 'erro', 'recusado'],
          },
          { name: 'motivo_codigo', type: 'text' },
          { name: 'motivo', type: 'text' },
          { name: 'tentativas', type: 'number', onlyInt: true },
          { name: 'modo', type: 'select', maxSelect: 1, values: ['simulador', 'piloto'] },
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
          'CREATE UNIQUE INDEX idx_envio_correlation ON canal_envios (correlation_id)',
          'CREATE INDEX idx_envio_provedor ON canal_envios (canal, provedor_id)',
          'CREATE INDEX idx_envio_estado ON canal_envios (estado)',
        ],
      })
      app.save(c)
    }

    if (!app.hasTable('canal_eventos')) {
      const c = new Collection({
        name: 'canal_eventos',
        type: 'base',
        listRule: regraAdmin,
        viewRule: regraAdmin,
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
          {
            name: 'canal',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['email', 'whatsapp', 'linkedin'],
          },
          { name: 'provedor_evento_id', type: 'text', required: true },
          {
            name: 'envio',
            type: 'relation',
            collectionId: app.findCollectionByNameOrId('canal_envios').id,
            maxSelect: 1,
          },
          {
            name: 'tipo',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['status', 'resposta'],
          },
          { name: 'status_novo', type: 'text' },
          { name: 'ocorrido_em', type: 'date' },
          { name: 'recebido_em', type: 'date' },
          { name: 'payload_hash', type: 'text' },
          { name: 'assinatura_ok', type: 'bool' },
          {
            name: 'resultado',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['aplicado', 'duplicado', 'fora_de_ordem', 'recusado', 'sem_envio', 'pendente'],
          },
          { name: 'detalhe', type: 'text' },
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
          // Um evento por provedor: é esta restrição que faz o duplicado não ter efeito,
          // mesmo com duas entregas simultâneas do mesmo webhook.
          'CREATE UNIQUE INDEX idx_evento_unico ON canal_eventos (canal, provedor_evento_id, ambiente)',
        ],
      })
      app.save(c)
    }

    if (!app.hasTable('canal_limites')) {
      const c = new Collection({
        name: 'canal_limites',
        type: 'base',
        listRule: regraAdmin,
        viewRule: regraAdmin,
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
          {
            name: 'canal',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['email', 'whatsapp', 'linkedin'],
          },
          { name: 'remetente', type: 'text', required: true },
          { name: 'dia', type: 'text', required: true },
          { name: 'enviados', type: 'number', onlyInt: true },
          { name: 'ultimo_envio_em', type: 'date' },
          {
            name: 'ambiente',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['teste', 'producao'],
          },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          { name: 'updated', type: 'autodate', onCreate: true, updateOn: true },
        ],
        indexes: [
          'CREATE UNIQUE INDEX idx_limite_dia ON canal_limites (canal, remetente, dia, ambiente)',
        ],
      })
      app.save(c)
    }
  },
  (app) => {
    for (const nome of ['canal_limites', 'canal_eventos', 'canal_envios']) {
      try {
        app.delete(app.findCollectionByNameOrId(nome))
      } catch (_) {}
    }
  },
)
