// SPEC-3-003 / F3-T09 — conectores, cofre e freios (COFRE-SEM-VAZAMENTO).
//
// O que falta hoje: não existe lugar para credencial de conector real. A fase 2 tinha
// "limites/pausa" e adaptadores locais, mas nada que diga "este canal existe, está em
// simulador ou em piloto, tem credencial configurada ou não, custa quanto, e pode ligar?".
//
// Duas coleções:
//
//   `conectores`           — cadastro vivo de cada canal. O campo `segredo_chave` guarda o
//                            NOME da chave no cofre ($secrets), NUNCA o valor. A credencial
//                            mora no armazenamento de segredos do Skip; o banco só aponta.
//   `piloto_destinatarios` — lista de quem pode receber envio real no modo piloto (F3-T10).
//
// Regra dura: nada aqui guarda segredo. Se alguém tentar gravar um valor de credencial num
// campo da coleção, é erro de desenho — o campo é o NOME da variável do cofre.
migrate(
  (app) => {
    const regraAdmin = "@request.auth.id != '' && @request.auth.role = 'admin'"

    if (!app.hasTable('conectores')) {
      const c = new Collection({
        name: 'conectores',
        type: 'base',
        listRule: regraAdmin,
        viewRule: regraAdmin,
        // Só hooks internos criam/alteram: status e custo são consequência de uso, não de
        // digitação. Admin muda estado e teto pelas rotas, que validam.
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
          {
            name: 'nome',
            type: 'text',
            required: true,
          },
          {
            name: 'slug',
            type: 'text',
            required: true,
          },
          {
            name: 'fornecedor',
            type: 'text',
          },
          {
            name: 'categoria',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['sincronizacao', 'dados', 'email', 'whatsapp', 'linkedin'],
          },
          {
            name: 'modo',
            type: 'select',
            required: true,
            maxSelect: 1,
            // desligado: não opera; simulador: não sai do ambiente; piloto: sai só para a lista
            values: ['desligado', 'simulador', 'piloto'],
          },
          {
            name: 'situacao',
            type: 'select',
            required: true,
            maxSelect: 1,
            // 'pausado' é consequência de falha, não escolha: quem pausa é o monitor (F3-T11)
            values: ['ativo', 'pausado', 'aguardando_chave'],
          },
          { name: 'pausa_motivo', type: 'text' },
          { name: 'pausa_em', type: 'date' },
          // NOME da chave no cofre do Skip — nunca o valor.
          { name: 'segredo_chave', type: 'text' },
          // teto de custo mensal em centavos (inteiro, evita float)
          { name: 'teto_centavos', type: 'number', onlyInt: true },
          { name: 'custo_centavos', type: 'number', onlyInt: true },
          { name: 'custo_mes', type: 'text' },
          { name: 'erros_seguidos', type: 'number', onlyInt: true },
          { name: 'ultimo_sucesso_em', type: 'date' },
          { name: 'ultimo_erro', type: 'text' },
          { name: 'ultimo_erro_em', type: 'date' },
          { name: 'observacoes', type: 'text' },
          {
            name: 'ambiente',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['teste', 'real'],
          },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: ['CREATE UNIQUE INDEX idx_conectores_slug ON conectores (slug, ambiente)'],
      })
      app.save(c)
    }

    if (!app.hasTable('piloto_destinatarios')) {
      const d = new Collection({
        name: 'piloto_destinatarios',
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
          // identificador normalizado: e-mail minúsculo, telefone só dígitos, URL do perfil
          { name: 'identificador', type: 'text', required: true },
          { name: 'rotulo', type: 'text' },
          {
            name: 'autorizado_por',
            type: 'relation',
            collectionId: '_pb_users_auth_',
            maxSelect: 1,
          },
          { name: 'autorizado_em', type: 'date' },
          { name: 'revogado', type: 'bool' },
          {
            name: 'ambiente',
            type: 'select',
            required: true,
            maxSelect: 1,
            values: ['teste', 'real'],
          },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE UNIQUE INDEX idx_piloto_unico ON piloto_destinatarios (canal, identificador, ambiente)',
        ],
      })
      app.save(d)
    }

    // Semeia o cadastro dos conectores que a fase 3 prevê. Todos em simulador, sem chave e
    // sem teto: é o estado válido para parar (SPEC: "todos em simulador ou pausados").
    // Idempotente: só cria o que não existe.
    const previstos = [
      [
        'Sincronização entre apps',
        'sincronizacao',
        'interna',
        'sincronizacao',
        'SYNC_TOKEN_INTERAPP',
      ],
      ['Receita Federal (CNPJ)', 'receita', 'Receita Federal', 'dados', 'RECEITA_API_KEY'],
      [
        'Fornecedor de faturamento e decisor',
        'fornecedor_dados',
        'a definir',
        'dados',
        'FORNECEDOR_API_KEY',
      ],
      ['E-mail frio', 'email', 'a definir', 'email', 'EMAIL_API_KEY'],
      ['WhatsApp oficial', 'whatsapp', 'Meta', 'whatsapp', 'WHATSAPP_API_KEY'],
      ['LinkedIn', 'linkedin', 'a definir', 'linkedin', 'LINKEDIN_API_KEY'],
    ]
    for (let i = 0; i < previstos.length; i++) {
      const p = previstos[i]
      let existe = null
      try {
        const achados = app.findRecordsByFilter(
          'conectores',
          'slug = {:s} && ambiente = {:a}',
          '',
          1,
          0,
          { s: p[1], a: 'teste' },
        )
        if (achados.length > 0) existe = achados[0]
      } catch (_) {}
      if (existe) continue
      const col = app.findCollectionByNameOrId('conectores')
      const r = new Record(col)
      r.set('nome', p[0])
      r.set('slug', p[1])
      r.set('fornecedor', p[2])
      r.set('categoria', p[3])
      r.set('modo', 'simulador')
      r.set('situacao', 'aguardando_chave')
      r.set('segredo_chave', p[4])
      r.set('custo_centavos', 0)
      r.set('erros_seguidos', 0)
      r.set('ambiente', 'teste')
      app.save(r)
    }
  },
  (app) => {
    for (const nome of ['piloto_destinatarios', 'conectores']) {
      try {
        app.delete(app.findCollectionByNameOrId(nome))
      } catch (_) {}
    }
  },
)
