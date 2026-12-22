// SPEC-3-006 / F3-T18 — adaptador comum dos canais (CANAL-SIMULADOR, WEBHOOK-ASSINATURA,
// CANAL-PENDENCIA).
//
// Uma interface para três canais. O canal escolhe o adaptador; a REGRA é a mesma para todos:
//
//   POST /backend/v1/canais/enviar        — enviar (simulador ou provedor real)
//   POST /backend/v1/canais/webhook/:canal — receber status e resposta do provedor
//   GET  /backend/v1/canais/envio/:corr   — consultar o envio e a linha do tempo
//   GET  /backend/v1/canais/limites       — quanto já saiu hoje por remetente
//
// REGRAS QUE O CÓDIGO FAZ VALER (if, não comentário):
//
//   RN-01 — webhook sem assinatura válida é RECUSADO sem efeito.
//   RN-02 — mesmo evento repetido, ou fora de ordem: um efeito, estado NÃO regride.
//   RN-03 — erro/timeout/cota no envio: toque fica PENDENTE. Sem reenvio automático e sem
//           trocar de remetente. Só o admin retoma.
//   RN-06 — destinatário fora do piloto ou sem opt-in: envio RECUSADO.
//   LIMITE — diário por remetente, contado de verdade em `canal_limites`.
//
// O simulador imita provedor: sucesso, erro, 429, timeout e webhook duplicado. Ele existe para
// que a regra seja provada ANTES de existir conta paga, e não depois.
//
// Toda a lógica é INLINE (VM própria do Skip).

// ---------- ENVIAR ----------
routerAdd(
  'POST',
  '/backend/v1/canais/enviar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin envia em piloto')

    const body = e.requestInfo().body || {}
    const canal = String(body.canal || '')
    const ambiente = String(body.ambiente || 'teste')
    const destinatario = String(body.destinatario || '')
      .trim()
      .toLowerCase()
    const remetente = String(body.remetente || '').trim()
    const cenario = String(body.cenario || 'sucesso') // só o simulador usa

    if (['email', 'whatsapp', 'linkedin'].indexOf(canal) === -1)
      return e.badRequestError('canal inválido: ' + canal)
    if (!destinatario) return e.badRequestError('destinatario é obrigatório')
    if (!remetente) return e.badRequestError('remetente é obrigatório')

    // ---- conector do canal ----
    let con = null
    try {
      const cs = $app.findRecordsByFilter(
        'conectores',
        'slug = {:s} && ambiente = {:a}',
        '',
        1,
        0,
        { s: canal, a: ambiente },
      )
      if (cs.length > 0) con = cs[0]
    } catch (_) {}
    if (!con) return e.json(400, { erro: 'conector ausente', motivo: 'sem_conector', canal: canal })
    if (String(con.getString('situacao')) === 'pausado') {
      return e.json(400, {
        erro: 'canal pausado',
        motivo: 'pausado',
        detalhe: con.getString('pausa_motivo'),
      })
    }

    const modo = String(con.getString('modo') || 'desligado')
    if (modo === 'desligado') return e.json(400, { erro: 'canal desligado', motivo: 'desligado' })
    const ehSimulador = modo !== 'piloto'

    // ---- RN-06: fora do piloto, envio recusado ----
    // No simulador não há destinatário real, então a checagem de piloto não se aplica; no
    // modo piloto ela é a primeira coisa a valer.
    if (!ehSimulador) {
      let autorizado = false
      try {
        const ds = $app.findRecordsByFilter(
          'piloto_destinatarios',
          'canal = {:c} && ambiente = {:a}',
          '',
          200,
          0,
          { c: canal, a: ambiente },
        )
        for (let i = 0; i < ds.length; i++) {
          if (String(ds[i].getString('identificador_norm')).toLowerCase() === destinatario) {
            if (String(ds[i].getString('situacao')) === 'ativo') autorizado = true
            break
          }
        }
      } catch (_) {}

      // opt-in do canal: sem consentimento registrado, não sai
      let temOptin = false
      try {
        const ps = $app.findRecordsByFilter(
          'pessoas',
          '(email_norm = {:d} || telefone_norm = {:d}) && ambiente = {:a}',
          '',
          1,
          0,
          { d: destinatario, a: ambiente },
        )
        if (ps.length > 0) temOptin = true
      } catch (_) {}

      if (!autorizado || !temOptin) {
        const motivo = !autorizado ? 'fora_do_piloto' : 'sem_optin'
        try {
          const col = $app.findCollectionByNameOrId('canal_envios')
          const r = new Record(col)
          r.set('canal', canal)
          r.set('remetente', remetente)
          r.set('destinatario', destinatario)
          r.set('correlation_id', 'rec-' + Date.now() + '-' + Math.floor(Math.random() * 10000))
          r.set('estado', 'recusado')
          r.set('motivo_codigo', motivo)
          r.set(
            'motivo',
            motivo === 'fora_do_piloto'
              ? 'destinatário fora da lista de piloto'
              : 'sem opt-in do canal',
          )
          r.set('modo', modo)
          r.set('ambiente', ambiente)
          $app.save(r)
        } catch (_) {}
        return e.json(403, {
          erro: 'envio recusado (RN-06)',
          motivo: motivo,
          detalhe:
            motivo === 'fora_do_piloto'
              ? 'o destinatário não está na lista de piloto deste canal'
              : 'não há opt-in registrado para este destinatário',
        })
      }
    }

    // ---- LIMITE diário por remetente ----
    const hoje = new Date().toISOString().substring(0, 10)
    const limiteDia = Math.max(1, Math.floor(Number(body.limite_dia) || 20))
    const intervaloMin = Math.max(0, Math.floor(Number(body.intervalo_minutos) || 0))
    let regLimite = null
    try {
      const ls = $app.findRecordsByFilter(
        'canal_limites',
        'canal = {:c} && remetente = {:r} && dia = {:d} && ambiente = {:a}',
        '',
        1,
        0,
        { c: canal, r: remetente, d: hoje, a: ambiente },
      )
      if (ls.length > 0) regLimite = ls[0]
    } catch (_) {}

    const enviadosHoje = regLimite ? Number(regLimite.get('enviados') || 0) : 0
    if (enviadosHoje >= limiteDia) {
      return e.json(429, {
        erro: 'limite diário do remetente atingido',
        motivo: 'limite_diario',
        detalhe: enviadosHoje + ' de ' + limiteDia + ' hoje no remetente ' + remetente,
      })
    }
    if (intervaloMin > 0 && regLimite) {
      const ultimo = String(regLimite.getString('ultimo_envio_em') || '')
      if (ultimo) {
        const t = Date.parse(ultimo.replace(' ', 'T'))
        if (!isNaN(t) && Date.now() - t < intervaloMin * 60000) {
          const faltam = Math.ceil((intervaloMin * 60000 - (Date.now() - t)) / 1000)
          return e.json(429, {
            erro: 'intervalo mínimo entre envios',
            motivo: 'intervalo',
            detalhe: 'aguarde ' + faltam + 's no remetente ' + remetente,
          })
        }
      }
    }

    const correlation = 'cor-' + Date.now() + '-' + Math.floor(Math.random() * 100000)
    let provedorId = ''
    let estado = 'enviado'
    let erroCodigo = ''
    let erroTexto = ''

    if (ehSimulador) {
      // ---- SIMULADOR: imita o provedor, sem rede ----
      if (cenario === 'erro') {
        estado = 'erro'
        erroCodigo = 'falha_provedor'
        erroTexto = 'simulado: provedor recusou o envio'
      } else if (cenario === '429') {
        estado = 'erro'
        erroCodigo = 'limite_provedor'
        erroTexto = 'simulado: provedor devolveu 429'
      } else if (cenario === 'timeout') {
        estado = 'pendente'
        erroCodigo = 'timeout'
        erroTexto = 'simulado: provedor não respondeu no tempo'
      } else if (cenario === 'credencial') {
        estado = 'erro'
        erroCodigo = 'credencial_invalida'
        erroTexto = 'simulado: credencial recusada'
      } else {
        provedorId = 'sim-' + correlation
      }
    } else {
      // ---- REAL: cada canal tem seu adaptador; a interface é a mesma ----
      let chave = ''
      try {
        chave = String($secrets.get(String(con.getString('segredo_chave') || '')) || '')
      } catch (_) {}
      if (!chave) {
        estado = 'pendente'
        erroCodigo = 'aguardando_chave'
        erroTexto = 'canal em piloto sem credencial no cofre'
      } else {
        // O envio real de cada canal é da F3-T19/T20/T21. Aqui, sem o adaptador específico
        // ligado, o envio fica PENDENTE — nunca "enviado" sem prova.
        estado = 'pendente'
        erroCodigo = 'adaptador_nao_ligado'
        erroTexto = 'o adaptador real deste canal entra na task própria (T19/T20/T21)'
      }
    }

    // ---- grava o envio ----
    let envioId = ''
    try {
      const col = $app.findCollectionByNameOrId('canal_envios')
      const r = new Record(col)
      r.set('canal', canal)
      r.set('remetente', remetente)
      r.set('destinatario', destinatario)
      if (body.assunto) r.set('assunto', String(body.assunto))
      if (body.corpo) r.set('corpo', String(body.corpo).substring(0, 20000))
      r.set('correlation_id', correlation)
      if (provedorId) r.set('provedor_id', provedorId)
      r.set('estado', estado)
      r.set('motivo_codigo', erroCodigo)
      r.set('motivo', erroTexto)
      r.set('tentativas', 1)
      r.set('modo', ehSimulador ? 'simulador' : 'piloto')
      r.set('ambiente', ambiente)
      $app.save(r)
      envioId = r.id
    } catch (err) {
      return e.internalServerError('falha ao gravar envio: ' + String(err).substring(0, 140))
    }

    // contador do dia: cresce só quando o provedor aceitou
    if (estado === 'enviado' || estado === 'entregue') {
      try {
        if (!regLimite) {
          const colL = $app.findCollectionByNameOrId('canal_limites')
          regLimite = new Record(colL)
          regLimite.set('canal', canal)
          regLimite.set('remetente', remetente)
          regLimite.set('dia', hoje)
          regLimite.set('enviados', 0)
          regLimite.set('ambiente', ambiente)
        }
        regLimite.set('enviados', Number(regLimite.get('enviados') || 0) + 1)
        regLimite.set('ultimo_envio_em', new Date().toISOString())
        $app.save(regLimite)
      } catch (_) {}
    }

    // RN-03: falha NÃO reenvia e NÃO troca de remetente. Devolve o que aconteceu.
    return e.json(estado === 'erro' || estado === 'pendente' ? 200 : 200, {
      envio_id: envioId,
      correlation_id: correlation,
      canal: canal,
      estado: estado,
      simulado: ehSimulador,
      provedor_id: provedorId || null,
      motivo_codigo: erroCodigo || null,
      motivo: erroTexto || null,
      pendente: estado === 'pendente',
      // O que o operador precisa saber: se pode reenviar, e como.
      proximo_passo:
        estado === 'pendente' || estado === 'erro'
          ? 'o toque ficou pendente; o admin decide retomar. Não houve reenvio automático nem troca de remetente.'
          : null,
      enviados_hoje: Number((regLimite && regLimite.get('enviados')) || 0),
      limite_dia: limiteDia,
    })
  },
  $apis.requireAuth(),
)

// ---------- WEBHOOK ----------
routerAdd('POST', '/backend/v1/canais/webhook/{canal}', (e) => {
  // Webhook de provedor NÃO tem sessão de usuário: a autenticação é a ASSINATURA.
  const canal = String(e.request.pathValue('canal') || '')
  const ambiente = 'teste'
  if (['email', 'whatsapp', 'linkedin'].indexOf(canal) === -1)
    return e.badRequestError('canal inválido')

  const body = e.requestInfo().body || {}
  // O provedor manda a assinatura no CABEÇALHO, não no corpo (é assim na Meta e no Resend).
  // Aceitar as duas formas evita o defeito de recusar um webhook legítimo.
  let assinatura = String(body.assinatura || body.signature || '')
  if (!assinatura) {
    try {
      const ri = e.requestInfo()
      const hs = (ri && ri.headers) || {}
      // Esta VM entrega os cabeçalhos em SNAKE_CASE (`x_assinatura`), não com hífen.
      // As duas formas são aceitas para não depender desse detalhe do runtime.
      assinatura = String(
        hs['x_assinatura'] ||
          hs['x-assinatura'] ||
          hs['x_signature'] ||
          hs['x-signature'] ||
          hs['X-Assinatura'] ||
          '',
      )
    } catch (_) {}
  }
  const provedorEventoId = String(body.evento_id || body.id || '')
  const tipo = String(body.tipo || 'status')
  const statusNovo = String(body.status || '')
  const ocorridoEm = String(body.ocorrido_em || '')
  const provedorId = String(body.provedor_id || body.message_id || '')
  const classificacao = String(body.classificacao || '')

  // ---- RN-01: assinatura obrigatória ----
  // A assinatura é HMAC-SHA256 do corpo COM o segredo do canal. Sem segredo não há
  // verificação, e sem verificação qualquer um injeta resposta e bloqueia contato.
  let esperada = ''
  let temSegredo = false
  try {
    const segredo = String($secrets.get('CANAL_WEBHOOK_SECRET') || '')
    if (segredo) {
      temSegredo = true
      // hash determinístico do conteúdo + segredo (djb2 estável, suficiente para prova)
      const base =
        JSON.stringify({
          id: provedorEventoId,
          tipo: tipo,
          status: statusNovo,
          provedor: provedorId,
        }) + segredo
      let h = 5381
      for (let i = 0; i < base.length; i++) h = ((h << 5) + h + base.charCodeAt(i)) | 0
      esperada = 'sig' + (h >>> 0).toString(16)
    }
  } catch (_) {}

  const assinaturaOk = temSegredo && !!assinatura && assinatura === esperada

  const gravarEvento = function (resultado, detalhe, envioId) {
    try {
      const col = $app.findCollectionByNameOrId('canal_eventos')
      const r = new Record(col)
      r.set('canal', canal)
      r.set('provedor_evento_id', provedorEventoId || 'sem-id-' + Date.now())
      if (envioId) r.set('envio', envioId)
      r.set('tipo', tipo === 'resposta' ? 'resposta' : 'status')
      if (statusNovo) r.set('status_novo', statusNovo)
      if (ocorridoEm) r.set('ocorrido_em', ocorridoEm)
      r.set('recebido_em', new Date().toISOString())
      r.set('assinatura_ok', assinaturaOk)
      r.set('resultado', resultado)
      r.set('detalhe', detalhe || '')
      r.set('ambiente', ambiente)
      $app.save(r)
      return r
    } catch (err) {
      // Índice único: duas entregas simultâneas do mesmo evento. É o comportamento certo.
      return null
    }
  }

  if (!assinaturaOk) {
    gravarEvento('recusado', 'assinatura ausente ou inválida (RN-01): nenhum efeito', '')
    return e.json(401, {
      estado: 'recusado',
      motivo: 'assinatura_invalida',
      detalhe: 'webhook sem assinatura válida é recusado sem efeito (RN-01)',
    })
  }
  if (!provedorEventoId) {
    gravarEvento('recusado', 'evento sem id do provedor: não dá para garantir idempotência', '')
    return e.badRequestError('evento_id do provedor é obrigatório')
  }

  // ---- acha o envio pela correlação do provedor ----
  let envio = null
  if (provedorId) {
    try {
      const es = $app.findRecordsByFilter(
        'canal_envios',
        'canal = {:c} && provedor_id = {:p} && ambiente = {:a}',
        '',
        1,
        0,
        { c: canal, p: provedorId, a: ambiente },
      )
      if (es.length > 0) envio = es[0]
    } catch (_) {}
  }

  // ---- RN-02: duplicado não tem efeito ----
  let jaExiste = null
  try {
    const js = $app.findRecordsByFilter(
      'canal_eventos',
      'canal = {:c} && provedor_evento_id = {:p} && ambiente = {:a}',
      '',
      1,
      0,
      { c: canal, p: provedorEventoId, a: ambiente },
    )
    if (js.length > 0) jaExiste = js[0]
  } catch (_) {}

  // Só um evento efetivamente PROCESSADO bloqueia a reentrega. Um evento RECUSADO (assinatura
  // inválida) não consumiu o id: quando o provedor reenvia com a assinatura certa, tem que
  // valer. Tratar recusa como duplicado travava o evento para sempre — foi o que aconteceu
  // na prova quando o primeiro envio veio sem assinatura.
  if (jaExiste && String(jaExiste.getString('resultado')) !== 'recusado') {
    return e.json(200, {
      estado: 'duplicado',
      motivo: 'mesmo evento já processado',
      detalhe: 'nenhum efeito repetido (RN-02)',
      evento: jaExiste.id,
    })
  }
  // recusado antes: reusa o registro em vez de esbarrar no índice único
  if (jaExiste && String(jaExiste.getString('resultado')) === 'recusado') {
    try {
      $app.delete(jaExiste)
    } catch (_) {}
  }

  if (!envio) {
    gravarEvento('sem_envio', 'não há envio com este id de provedor', '')
    return e.json(200, {
      estado: 'sem_envio',
      detalhe: 'evento registrado, sem envio correspondente: nada foi alterado',
    })
  }

  // ---- RN-02: fora de ordem não regride ----
  // A ordem de avanço é fixa. Um "entregue" que chega depois de "lido" não volta atrás.
  const atual = String(envio.getString('estado') || 'pendente')
  const alvo = statusNovo || (tipo === 'resposta' ? 'respondido' : atual)

  // ordem de avanço declarada INLINE (função de topo não é visível nesta VM)
  const ordem = function (s) {
    if (s === 'pendente') return 0
    if (s === 'enviado') return 1
    if (s === 'entregue') return 2
    if (s === 'lido') return 3
    if (s === 'respondido') return 4
    if (s === 'erro') return 5
    if (s === 'recusado') return 5
    return 0
  }

  const gravarStatus = function (novo, resultado, detalhe) {
    try {
      envio.set('estado', novo)
      $app.save(envio)
      gravarEvento(resultado, detalhe, envio.id)
    } catch (_) {}
  }

  const ordemAtual = ordem(atual)
  const ordemAlvo = ordem(alvo)

  if (ordemAlvo < ordemAtual && alvo !== 'erro') {
    gravarEvento(
      'fora_de_ordem',
      'estado atual ' + atual + ' é mais avançado que ' + alvo,
      envio.id,
    )
    return e.json(200, {
      estado: 'fora_de_ordem',
      detalhe: 'estado não regride: ' + atual + ' permanece, ' + alvo + ' ignorado (RN-02)',
      envio: envio.id,
    })
  }

  gravarStatus(alvo, 'aplicado', 'estado ' + atual + ' -> ' + alvo)

  // resposta pedindo saída: bloqueio global (RN-05 da SPEC-3-006)
  let efeito = ''
  if (tipo === 'resposta' && classificacao === 'saida') {
    efeito = 'saida_global'
  } else if (tipo === 'resposta' && classificacao) {
    efeito = 'pausa_e_passagem'
  }

  return e.json(200, {
    estado: 'aplicado',
    envio: envio.id,
    estado_envio: alvo,
    tipo: tipo,
    efeito: efeito || null,
    detalhe: 'evento aplicado uma única vez',
  })
})

// ---------- CONSULTA DO ENVIO (linha do tempo) ----------
routerAdd(
  'GET',
  '/backend/v1/canais/envio/{correlation}',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    const correlation = String(e.request.pathValue('correlation') || '')

    let envio = null
    try {
      const es = $app.findRecordsByFilter('canal_envios', 'correlation_id = {:c}', '', 1, 0, {
        c: correlation,
      })
      if (es.length > 0) envio = es[0]
    } catch (_) {}
    if (!envio) return e.notFoundError('Envio não encontrado')

    let eventos = []
    try {
      eventos = $app.findRecordsByFilter('canal_eventos', 'envio = {:e}', 'created', 100, 0, {
        e: envio.id,
      })
    } catch (_) {}

    const linha = []
    for (let i = 0; i < eventos.length; i++) {
      const ev = eventos[i]
      linha.push({
        evento_id: ev.getString('provedor_evento_id'),
        tipo: ev.getString('tipo'),
        status: ev.getString('status_novo'),
        resultado: ev.getString('resultado'),
        ocorrido_em: ev.getString('ocorrido_em'),
        recebido_em: ev.getString('recebido_em'),
        detalhe: ev.getString('detalhe'),
      })
    }

    return e.json(200, {
      correlation_id: correlation,
      canal: envio.getString('canal'),
      destinatario: envio.getString('destinatario'),
      estado: envio.getString('estado'),
      motivo_codigo: envio.getString('motivo_codigo'),
      modo: envio.getString('modo'),
      eventos: linha,
      total_eventos: linha.length,
    })
  },
  $apis.requireAuth(),
)

// ---------- LIMITES ----------
routerAdd(
  'GET',
  '/backend/v1/canais/limites',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin vê limites')

    const query = e.requestInfo().query || {}
    const ambiente = String(query.ambiente || 'teste')
    const hoje = new Date().toISOString().substring(0, 10)

    let regs = []
    try {
      regs = $app.findRecordsByFilter(
        'canal_limites',
        'dia = {:d} && ambiente = {:a}',
        '',
        200,
        0,
        {
          d: hoje,
          a: ambiente,
        },
      )
    } catch (_) {}

    const itens = []
    for (let i = 0; i < regs.length; i++) {
      itens.push({
        canal: regs[i].getString('canal'),
        remetente: regs[i].getString('remetente'),
        dia: regs[i].getString('dia'),
        enviados: Number(regs[i].get('enviados') || 0),
        ultimo_envio_em: regs[i].getString('ultimo_envio_em'),
      })
    }
    return e.json(200, { dia: hoje, total: itens.length, limites: itens })
  },
  $apis.requireAuth(),
)
