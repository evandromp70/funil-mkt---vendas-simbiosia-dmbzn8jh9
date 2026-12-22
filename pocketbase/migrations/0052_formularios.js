// SPEC-3-004 / F3-T12 e F3-T13 — formulários por produto e respostas do inbound.
//
// O que falta hoje: o Funil só recebe lead por cadastro manual ou pelo Raio-X (app separado,
// que não fala com ninguém). Não existe formulário por produto, nem endpoint de entrada.
//
// Duas coleções:
//
//   `formularios`          — um por produto (Farol Free, Farol 2027...). Guarda campos-padrão,
//                            perguntas próprias e a VERSÃO do texto de aviso aceito.
//                            `token_publico` é o que vai no link: sem ele não há página.
//   `formularios_respostas` — cada envio, com `chave_envio` ÚNICA (idempotência no banco, não
//                            em código: consultar-e-depois-inserir perde para duas
//                            requisições simultâneas, o índice não).
//
// A versão do aviso é gravada NA RESPOSTA, não lida do formulário depois: se o texto mudar
// amanhã, precisa continuar sendo possível provar o que a pessoa aceitou hoje.
migrate(
  (app) => {
    const regraAdmin = "@request.auth.id != '' && @request.auth.role = 'admin'"

    if (!app.hasTable('formularios')) {
      const c = new Collection({
        name: 'formularios',
        type: 'base',
        // O visitante NÃO lista formulários pela API: ele recebe a página montada pela rota
        // pública, que entrega só o necessário. Rascunho não é público.
        listRule: regraAdmin,
        viewRule: regraAdmin,
        createRule: regraAdmin,
        // publicar/despublicar e trocar o aviso passa por rota que valida o texto
        updateRule: null,
        deleteRule: regraAdmin,
        fields: [
          {
            name: 'produto',
            type: 'relation',
            required: true,
            collectionId: app.findCollectionByNameOrId('produtos').id,
            maxSelect: 1,
          },
          { name: 'nome', type: 'text', required: true },
          { name: 'slug', type: 'text', required: true },
          // token que vai no link público. É segredo de baixa sensibilidade (o link circula),
          // por isso não é hash: precisa ser comparável e revogável (basta trocar).
          { name: 'token_publico', type: 'text', required: true },
          // campos-padrão ligados/desligados e as perguntas do produto, na ordem
          { name: 'campos_padrao', type: 'json' },
          { name: 'perguntas', type: 'json' },
          // versão do aviso de privacidade aceito (texto TESTE enquanto o real não chega)
          { name: 'aviso_versao', type: 'text' },
          { name: 'aviso_texto', type: 'text' },
          { name: 'aviso_e_teste', type: 'bool' },
          { name: 'publicado', type: 'bool' },
          { name: 'publicado_em', type: 'date' },
          // freio de abuso por origem; 0 = usa o padrão do sistema
          { name: 'limite_por_ip_minuto', type: 'number', onlyInt: true },
          { name: 'coorte', type: 'select', maxSelect: 1, values: ['inbound'] },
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
          'CREATE UNIQUE INDEX idx_form_slug ON formularios (slug, ambiente)',
          'CREATE UNIQUE INDEX idx_form_token ON formularios (token_publico)',
        ],
      })
      app.save(c)
    }

    if (!app.hasTable('formularios_respostas')) {
      const r = new Collection({
        name: 'formularios_respostas',
        type: 'base',
        listRule: regraAdmin,
        viewRule: regraAdmin,
        // escrita SÓ pela rota pública (que valida assinatura, limite e idempotência)
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
          {
            name: 'formulario',
            type: 'relation',
            required: true,
            collectionId: app.findCollectionByNameOrId('formularios').id,
            maxSelect: 1,
          },
          // idempotência: a mesma chave não entra duas vezes (o índice único faz valer)
          { name: 'chave_envio', type: 'text', required: true },
          {
            name: 'origem',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['pagina', 'raiox'],
          },
          { name: 'dados', type: 'json' },
          // versão do aviso aceito NAQUELE envio
          { name: 'aceite_versao', type: 'text' },
          { name: 'aceite_em', type: 'date' },
          {
            name: 'estado',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['recebida', 'aplicada', 'recusada'],
          },
          { name: 'motivo_codigo', type: 'text' },
          // hash da origem, nunca o IP em claro: serve para limite e para investigar abuso
          // sem guardar dado pessoal de quem só preencheu um formulário.
          { name: 'ip_hash', type: 'text' },
          {
            name: 'pessoa',
            type: 'relation',
            collectionId: app.findCollectionByNameOrId('pessoas').id,
            maxSelect: 1,
          },
          {
            name: 'lead',
            type: 'relation',
            collectionId: app.findCollectionByNameOrId('leads').id,
            maxSelect: 1,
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
        indexes: [
          'CREATE UNIQUE INDEX idx_resposta_chave ON formularios_respostas (chave_envio)',
          'CREATE INDEX idx_resposta_form ON formularios_respostas (formulario, created)',
          'CREATE INDEX idx_resposta_ip ON formularios_respostas (ip_hash, created)',
        ],
      })
      app.save(r)
    }
  },
  (app) => {
    for (const nome of ['formularios_respostas', 'formularios']) {
      try {
        app.delete(app.findCollectionByNameOrId(nome))
      } catch (_) {}
    }
  },
)
