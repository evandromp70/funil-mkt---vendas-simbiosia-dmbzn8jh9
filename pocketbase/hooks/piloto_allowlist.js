// SPEC-3-003 / F3-T10 — modo piloto só para destinatários autorizados (PILOTO-ALLOWLIST).
//
// O risco real que esta task fecha: no modo piloto o conector SAI do backend e manda mensagem
// para uma pessoa de verdade. Sem allowlist, um erro de cadastro manda e-mail frio para quem
// nunca autorizou nada, e a Simbiosia queima o domínio e a reputação antes de perceber.
//
// Regra (RN-01 da SPEC): no modo piloto, envio para destinatário fora da lista é RECUSADO
// e REGISTRADO. Recusa não é erro: é a trava funcionando.
//
// Três decisões que sustentam o desenho:
//   1. A lista é por CANAL. Autorizar alguém no WhatsApp não autoriza e-mail — são riscos
//      diferentes, com políticas diferentes.
//   2. Comparação por identificador NORMALIZADO (e-mail minúsculo, telefone só dígitos,
//      LinkedIn sem protocolo). Sem isso, "Jose@X.com" e "jose@x.com" seriam pessoas diferentes
//      e a allowlist viraria decoração.
//   3. Fail-safe: não conseguir verificar a lista NÃO libera envio.
//
// Toda a lógica é INLINE no callback (VM própria do Skip: declaração de topo não é visível).

// ---------- NORMALIZAR ----------
// Repetida em cada rota: a VM do Skip não enxerga função de topo.

// ---------- LISTAR ----------
routerAdd(
  'GET',
  '/backend/v1/piloto/destinatarios',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin')
      return e.forbiddenError('Só admin vê a lista de piloto')

    const query = e.requestInfo().query || {}
    const ambiente = String(query.ambiente || 'teste')
    const canal = String(query.canal || '')

    let filtro = 'ambiente = {:a}'
    const params = { a: ambiente }
    if (canal) {
      filtro = 'ambiente = {:a} && canal = {:c}'
      params.c = canal
    }

    let regs = []
    try {
      regs = $app.findRecordsByFilter(
        'piloto_destinatarios',
        filtro,
        'canal,identificador',
        500,
        0,
        params,
      )
    } catch (_) {}

    const itens = []
    for (let i = 0; i < regs.length; i++) {
      const r = regs[i]
      itens.push({
        id: r.id,
        canal: r.getString('canal'),
        identificador: r.getString('identificador'),
        rotulo: r.getString('rotulo'),
        revogado: r.getBool('revogado'),
        autorizado_em: r.getString('autorizado_em'),
      })
    }

    return e.json(200, {
      total: itens.length,
      ambiente: ambiente,
      ativos: itens.filter(function (x) {
        return !x.revogado
      }).length,
      destinatarios: itens,
    })
  },
  $apis.requireAuth(),
)

// ---------- ADICIONAR ----------
routerAdd(
  'POST',
  '/backend/v1/piloto/adicionar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin autoriza')

    const normalizar = function (canal, bruto) {
      const s = String(bruto || '').trim()
      if (!s) return ''
      if (canal === 'email') return s.toLowerCase()
      if (canal === 'whatsapp') return s.replace(/\D/g, '')
      if (canal === 'linkedin') {
        // guarda o caminho do perfil, sem protocolo e sem barra final
        return s
          .toLowerCase()
          .replace(/^https?:\/\//, '')
          .replace(/^www\./, '')
          .replace(/\/+$/, '')
      }
      return s.toLowerCase()
    }

    const body = e.requestInfo().body || {}
    const canal = String(body.canal || '')
    const bruto = String(body.identificador || '')
    const rotulo = String(body.rotulo || '')
    const ambiente = String(body.ambiente || 'teste')

    if (['email', 'whatsapp', 'linkedin'].indexOf(canal) === -1)
      return e.badRequestError('canal inválido: use email, whatsapp ou linkedin')

    const identificador = normalizar(canal, bruto)
    if (!identificador) return e.badRequestError('identificador é obrigatório')

    // validação mínima por canal: autorizar lixo na lista é pior que não ter lista
    if (canal === 'email' && identificador.indexOf('@') === -1)
      return e.badRequestError('e-mail inválido para a lista de piloto')
    if (canal === 'whatsapp' && (identificador.length < 10 || identificador.length > 15))
      return e.badRequestError('telefone deve ter 10 a 15 dígitos com DDI/DDD')

    let existente = null
    try {
      const a = $app.findRecordsByFilter(
        'piloto_destinatarios',
        'canal = {:c} && identificador = {:i} && ambiente = {:a}',
        '',
        1,
        0,
        { c: canal, i: identificador, a: ambiente },
      )
      if (a.length > 0) existente = a[0]
    } catch (_) {}

    if (existente) {
      // Reautorizar quem foi revogado é uso legítimo: volta para ativo.
      if (existente.getBool('revogado')) {
        existente.set('revogado', false)
        existente.set('autorizado_em', new Date().toISOString())
        existente.set('autorizado_por', e.auth.id)
        if (rotulo) existente.set('rotulo', rotulo)
        try {
          $app.save(existente)
        } catch (err) {
          return e.internalServerError('Falha ao reautorizar: ' + String(err).substring(0, 140))
        }
        return e.json(200, {
          acao: 'reautorizado',
          id: existente.id,
          canal: canal,
          identificador: identificador,
        })
      }
      return e.json(200, {
        acao: 'ja_autorizado',
        id: existente.id,
        canal: canal,
        identificador: identificador,
      })
    }

    try {
      const col = $app.findCollectionByNameOrId('piloto_destinatarios')
      const r = new Record(col)
      r.set('canal', canal)
      r.set('identificador', identificador)
      if (rotulo) r.set('rotulo', rotulo)
      r.set('revogado', false)
      r.set('autorizado_por', e.auth.id)
      r.set('autorizado_em', new Date().toISOString())
      r.set('ambiente', ambiente)
      $app.save(r)
      $app.logger().info('piloto: destinatário autorizado', 'canal', canal, 'por', e.auth.id)
      return e.json(201, {
        acao: 'autorizado',
        id: r.id,
        canal: canal,
        identificador: identificador,
      })
    } catch (err) {
      return e.internalServerError('Falha ao autorizar: ' + String(err).substring(0, 140))
    }
  },
  $apis.requireAuth(),
)

// ---------- REVOGAR ----------
// Não apaga: marca revogado. Histórico de quem foi autorizado e quando é informação de
// auditoria, não lixo.
routerAdd(
  'POST',
  '/backend/v1/piloto/revogar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin revoga')

    const body = e.requestInfo().body || {}
    const id = String(body.id || '')
    if (!id) return e.badRequestError('id é obrigatório')

    let r
    try {
      r = $app.findRecordById('piloto_destinatarios', id)
    } catch (_) {
      return e.notFoundError('Destinatário não encontrado')
    }

    r.set('revogado', true)
    try {
      $app.save(r)
    } catch (err) {
      return e.internalServerError('Falha ao revogar: ' + String(err).substring(0, 140))
    }

    return e.json(200, {
      acao: 'revogado',
      id: r.id,
      canal: r.getString('canal'),
      identificador: r.getString('identificador'),
    })
  },
  $apis.requireAuth(),
)

// ---------- AUTORIZAR ENVIO (o portão de verdade) ----------
// Chamado ANTES de qualquer envio real. Responde sim/não com motivo, e registra a recusa.
// Esta é a rota que o adaptador de canal usa — não a tela.
routerAdd(
  'POST',
  '/backend/v1/piloto/autorizar-envio',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')

    const normalizar = function (canal, bruto) {
      const s = String(bruto || '').trim()
      if (!s) return ''
      if (canal === 'email') return s.toLowerCase()
      if (canal === 'whatsapp') return s.replace(/\D/g, '')
      if (canal === 'linkedin') {
        return s
          .toLowerCase()
          .replace(/^https?:\/\//, '')
          .replace(/^www\./, '')
          .replace(/\/+$/, '')
      }
      return s.toLowerCase()
    }

    const body = e.requestInfo().body || {}
    const canal = String(body.canal || '')
    const destinatario = String(body.destinatario || '')
    const ambiente = String(body.ambiente || 'teste')

    if (['email', 'whatsapp', 'linkedin'].indexOf(canal) === -1)
      return e.badRequestError('canal inválido')

    const identificador = normalizar(canal, destinatario)
    if (!identificador) return e.badRequestError('destinatario é obrigatório')

    // 1. qual é o modo do conector deste canal?
    let conector = null
    try {
      const cs = $app.findRecordsByFilter(
        'conectores',
        'slug = {:s} && ambiente = {:a}',
        '',
        1,
        0,
        { s: canal, a: ambiente },
      )
      if (cs.length > 0) conector = cs[0]
    } catch (_) {}

    const modo = conector ? String(conector.getString('modo') || '') : ''
    const situacao = conector ? String(conector.getString('situacao') || '') : ''

    // 2. conector fora do piloto: envio real não acontece por aqui
    if (modo !== 'piloto') {
      return e.json(200, {
        permitido: false,
        motivo_codigo: 'modo_nao_piloto',
        modo: modo || 'ausente',
        detalhe:
          'o conector deste canal não está em piloto. Envio real exige modo piloto com credencial e teto.',
        registrado: false,
      })
    }

    if (situacao === 'pausado') {
      return e.json(200, {
        permitido: false,
        motivo_codigo: 'conector_pausado',
        detalhe: 'conector pausado: o admin precisa retomar antes de qualquer envio',
        registrado: false,
      })
    }

    // 3. teto estourado: não sai, e registra
    const teto = Number(conector.get('teto_centavos') || 0)
    const custo = Number(conector.get('custo_centavos') || 0)
    if (teto > 0 && custo >= teto) {
      conector.set('situacao', 'pausado')
      conector.set(
        'pausa_motivo',
        'teto de custo atingido (' + custo + ' >= ' + teto + ' centavos)',
      )
      conector.set('pausa_em', new Date().toISOString())
      try {
        $app.save(conector)
      } catch (_) {}
      return e.json(200, {
        permitido: false,
        motivo_codigo: 'teto_atingido',
        detalhe: 'teto de custo atingido: conector pausado e nada é enviado',
        registrado: true,
      })
    }

    // 4. o destinatário está na lista?
    let naLista = null
    try {
      const a = $app.findRecordsByFilter(
        'piloto_destinatarios',
        'canal = {:c} && identificador = {:i} && ambiente = {:a}',
        '',
        1,
        0,
        { c: canal, i: identificador, a: ambiente },
      )
      if (a.length > 0) naLista = a[0]
    } catch (err) {
      // Fail-safe: lista ilegível NÃO libera.
      return e.json(200, {
        permitido: false,
        motivo_codigo: 'lista_ilegivel',
        detalhe:
          'não foi possível verificar a lista de piloto: por segurança o envio não é autorizado',
        registrado: false,
      })
    }

    if (!naLista || naLista.getBool('revogado')) {
      // RN-01: recusa REGISTRADA. Grava no conector o último erro, que é o que o admin vê.
      const motivoTxt = 'envio recusado: destinatário fora da lista de piloto (' + canal + ')'
      conector.set('ultimo_erro', motivoTxt)
      conector.set('ultimo_erro_em', new Date().toISOString())
      try {
        $app.save(conector)
      } catch (_) {}
      $app
        .logger()
        .warn('piloto: envio recusado por allowlist', 'canal', canal, 'motivo', 'fora_da_lista')
      return e.json(200, {
        permitido: false,
        motivo_codigo: 'fora_da_lista',
        detalhe:
          'destinatário não está autorizado no piloto deste canal. A recusa foi registrada. ' +
          'Para autorizar, o admin inclui o destinatário na lista.',
        registrado: true,
      })
    }

    // 5. autorizado
    return e.json(200, {
      permitido: true,
      motivo_codigo: 'autorizado',
      canal: canal,
      identificador: identificador,
      detalhe: 'destinatário autorizado no piloto deste canal',
      registrado: true,
    })
  },
  $apis.requireAuth(),
)
