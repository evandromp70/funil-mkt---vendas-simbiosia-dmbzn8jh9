// SPEC-3-002 / F3-T06 — Funil envia proteção e primeira abordagem à Fábrica.
//
// Espelho do outbox da Fábrica (F3-T05), papel trocado: origem `funil`, destino Fábrica.
//
//   POST /backend/v1/sync/enfileirar        — monta o envelope v1 e grava no outbox
//   POST /backend/v1/sync/despachar         — envia o pendente, com retry limitado
//   GET  /backend/v1/sync/outbox-saude      — fila por estado, último envio, travados
//   POST /backend/v1/sync/enfileirar-comercial — monta a partir do LEAD (atalho de uso real)
//
// A última é o que faz a volta acontecer de verdade: o operador registra a primeira abordagem
// ou o pedido de saída, e o fato entra na fila sem ninguém montar envelope à mão.
//
// Toda a lógica é INLINE (VM própria do Skip: declaração de topo não é visível no callback).

// ---------- ENFILEIRAR (envelope cru) ----------
routerAdd(
  'POST',
  '/backend/v1/sync/enfileirar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin')
      return e.forbiddenError('Só admin enfileira evento de sincronização')

    var AUTORIDADE = {
      cadastro_upsert: 'fabrica',
      catalogo_aprovado: 'fabrica',
      pontuacao_snapshot: 'fabrica',
      identidade_alias: 'fabrica',
      identidade_revogacao: 'fabrica',
      identidade_solicitada: 'funil',
      estado_comercial: 'funil',
      protecao_global: 'funil',
    }
    var DOMINIOS_VALIDOS = ['cadastro', 'catalogo', 'pontuacao', 'comercial', 'protecao', 'alias']
    var jsonCanonico = function (valor) {
      var t = typeof valor
      if (valor === null || t === 'undefined') return 'null'
      if (t === 'number') return isFinite(valor) ? String(valor) : 'null'
      if (t === 'boolean') return valor ? 'true' : 'false'
      if (t === 'string') return JSON.stringify(valor)
      if (Array.isArray(valor)) {
        var itens = []
        for (var i = 0; i < valor.length; i++) itens.push(jsonCanonico(valor[i]))
        return '[' + itens.join(',') + ']'
      }
      var chaves = Object.keys(valor).sort()
      var pares = []
      for (var k = 0; k < chaves.length; k++) {
        var c = chaves[k]
        var v = valor[c]
        if (v === undefined) continue
        pares.push(JSON.stringify(c) + ':' + jsonCanonico(v))
      }
      return '{' + pares.join(',') + '}'
    }
    var hashDe = function (texto) {
      var h1 = 0x811c9dc5
      var h2 = 0x1000193
      for (var i = 0; i < texto.length; i++) {
        var c = texto.charCodeAt(i)
        h1 = (h1 ^ c) >>> 0
        h1 = Math.imul(h1, 0x01000193) >>> 0
        h2 = (h2 + Math.imul(c, i + 1)) >>> 0
      }
      var saida = ''
      for (var k = 0; k < 8; k++) {
        saida += ((h1 ^ (h2 + Math.imul(k, 0x9e3779b9))) >>> 0).toString(16).padStart(8, '0')
      }
      return saida.substring(0, 64)
    }

    const body = e.requestInfo().body || {}
    const entidade = String(body.entidade_global_id || '')
    const tipo = String(body.tipo_evento || '')
    const dominio = String(body.dominio || 'comercial')
    const ambiente = String(body.ambiente || 'teste')
    const revisao = Math.max(1, Math.floor(Number(body.revisao) || 1))
    const payload = body.payload && typeof body.payload === 'object' ? body.payload : {}
    const ator = String(body.referencia_ator_mapeada || 'sistema:funil')

    if (!entidade) return e.badRequestError('entidade_global_id é obrigatório')
    if (AUTORIDADE[tipo] !== 'funil') {
      const meus = Object.keys(AUTORIDADE).filter(function (k) {
        return AUTORIDADE[k] === 'funil'
      })
      return e.json(403, { erro: 'autoridade', detalhe: 'o Funil só emite: ' + meus })
    }
    if (DOMINIOS_VALIDOS.indexOf(dominio) === -1)
      return e.badRequestError('dominio inválido: ' + dominio)
    if (ambiente === 'real')
      return e.json(400, {
        erro: 'ambiente real recusado nesta fase',
        motivo: 'ambiente_real',
        detalhe: 'a fase 3 é só teste; o canal existe mas não transporta produção',
      })

    const hash = hashDe(jsonCanonico(payload))
    const semente = tipo + '|' + entidade + '|r' + revisao
    const chaveCurta = hashDe(semente).substring(0, 24)
    const eventoId =
      'funil:' + ambiente + ':evento:' + chaveCurta + ':' + tipo + ':' + entidade + ':r' + revisao

    let existente = null
    try {
      const achados = $app.findRecordsByFilter('sync_outbox', 'evento_id = {:e}', '', 1, 0, {
        e: eventoId,
      })
      if (achados.length > 0) existente = achados[0]
    } catch (_) {}

    if (existente) {
      const hashAnt = String(existente.getString('payload_hash') || '')
      if (hashAnt === hash) {
        return e.json(200, {
          acao: 'ja_enfileirado',
          evento_id: eventoId,
          estado: existente.getString('estado'),
        })
      }
      return e.json(409, {
        acao: 'conflito',
        evento_id: eventoId,
        detalhe: 'mesmo tipo e revisão com payload diferente; incremente a revisão',
      })
    }

    try {
      const col = $app.findCollectionByNameOrId('sync_outbox')
      const reg = new Record(col)
      reg.set('evento_id', eventoId)
      reg.set('origem', 'funil')
      reg.set('ambiente', ambiente)
      reg.set('tipo_evento', tipo)
      reg.set('dominio', dominio)
      reg.set('entidade_global_id', entidade)
      reg.set('revisao', revisao)
      reg.set('payload_hash', hash)
      // NUNCA JSON.stringify num campo json do Skip: a string volta como []uint8 na leitura
      // e o receptor recusa "payload não é objeto". Gravar o OBJETO.
      reg.set('payload', payload)
      reg.set('referencia_ator_mapeada', ator)
      reg.set('estado', 'pendente')
      reg.set('tentativas', 0)
      $app.save(reg)
    } catch (err) {
      return e.json(500, { erro: 'falha ao enfileirar', detalhe: String(err).substring(0, 200) })
    }

    return e.json(201, {
      acao: 'enfileirado',
      evento_id: eventoId,
      payload_hash: hash,
      revisao: revisao,
      estado: 'pendente',
    })
  },
  $apis.requireAuth(),
)

// ---------- ENFILEIRAR A PARTIR DO LEAD (uso real) ----------
// Monta os dois fatos que o Funil tem autoridade de emitir:
//   - estado_comercial: primeira_abordagem_em do lead
//   - protecao_global:  bloqueio de contato ativo (pedido de saída ou relacionamento)
// É idempotente por revisão: repetir com a mesma revisão devolve `ja_enfileirado`.
routerAdd(
  'POST',
  '/backend/v1/sync/enfileirar-comercial',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')

    var jsonCanonico = function (valor) {
      var t = typeof valor
      if (valor === null || t === 'undefined') return 'null'
      if (t === 'number') return isFinite(valor) ? String(valor) : 'null'
      if (t === 'boolean') return valor ? 'true' : 'false'
      if (t === 'string') return JSON.stringify(valor)
      if (Array.isArray(valor)) {
        var itens = []
        for (var i = 0; i < valor.length; i++) itens.push(jsonCanonico(valor[i]))
        return '[' + itens.join(',') + ']'
      }
      var chaves = Object.keys(valor).sort()
      var pares = []
      for (var k = 0; k < chaves.length; k++) {
        var c = chaves[k]
        var v = valor[c]
        if (v === undefined) continue
        pares.push(JSON.stringify(c) + ':' + jsonCanonico(v))
      }
      return '{' + pares.join(',') + '}'
    }
    var hashDe = function (texto) {
      var h1 = 0x811c9dc5
      var h2 = 0x1000193
      for (var i = 0; i < texto.length; i++) {
        var c = texto.charCodeAt(i)
        h1 = (h1 ^ c) >>> 0
        h1 = Math.imul(h1, 0x01000193) >>> 0
        h2 = (h2 + Math.imul(c, i + 1)) >>> 0
      }
      var saida = ''
      for (var k = 0; k < 8; k++) {
        saida += ((h1 ^ (h2 + Math.imul(k, 0x9e3779b9))) >>> 0).toString(16).padStart(8, '0')
      }
      return saida.substring(0, 64)
    }

    const body = e.requestInfo().body || {}
    const leadId = String(body.leadId || '')
    if (!leadId) return e.badRequestError('leadId é obrigatório')

    let lead
    try {
      lead = $app.findRecordById('leads', leadId)
    } catch (_) {
      return e.notFoundError('Lead não encontrado')
    }

    const pessoaId = String(lead.getString('pessoa') || '')
    if (!pessoaId) return e.badRequestError('Lead sem pessoa vinculada')

    let pessoaGlobal = ''
    try {
      const p = $app.findRecordById('pessoas', pessoaId)
      pessoaGlobal = String(p.getString('sync_global_id') || '').trim()
    } catch (_) {}
    if (!pessoaGlobal)
      return e.badRequestError('Pessoa sem sync_global_id: identidade não resolvida na origem')

    // contexto comercial (autoridade do Funil) e a revisão DELE
    let contextoGlobal = ''
    let revisaoComercial = 1
    try {
      const ctxs = $app.findRecordsByFilter(
        'contextos_comerciais',
        "pessoa = {:p} && ambiente = 'teste'",
        '-created',
        1,
        0,
        { p: pessoaId },
      )
      if (ctxs.length > 0) {
        contextoGlobal = String(ctxs[0].getString('sync_global_id') || '') || ctxs[0].id
        const rc = Number(ctxs[0].get('revisao') || 0)
        revisaoComercial = rc > 0 ? rc : 1
      }
    } catch (_) {}
    const contextoGid = contextoGlobal || pessoaGlobal

    const eventos = []
    const enfileirados = []
    const pulados = []

    const enfileirar = function (tipo, dominio, revisao, payload, ocorrido) {
      const hash = hashDe(jsonCanonico(payload))
      const semente = tipo + '|' + pessoaGlobal + '|r' + revisao
      const chave = hashDe(semente).substring(0, 24)
      const eid =
        'funil:teste:evento:' +
        chave +
        ':' +
        tipo +
        ':FAB:teste:pessoa:' +
        pessoaGlobal +
        ':r' +
        revisao

      let existe = null
      try {
        const a = $app.findRecordsByFilter('sync_outbox', 'evento_id = {:e}', '', 1, 0, { e: eid })
        if (a.length > 0) existe = a[0]
      } catch (_) {}
      if (existe) {
        const h = String(existe.getString('payload_hash') || '')
        if (h === hash) {
          pulados.push({ tipo: tipo, evento_id: eid, motivo: 'ja_enfileirado' })
          return
        }
        pulados.push({ tipo: tipo, evento_id: eid, motivo: 'conflito_de_revisao' })
        return
      }

      try {
        const col = $app.findCollectionByNameOrId('sync_outbox')
        const reg = new Record(col)
        reg.set('evento_id', eid)
        reg.set('origem', 'funil')
        reg.set('ambiente', 'teste')
        reg.set('tipo_evento', tipo)
        reg.set('dominio', dominio)
        reg.set('entidade_global_id', 'FAB:teste:pessoa:' + pessoaGlobal)
        reg.set('revisao', revisao)
        reg.set('payload_hash', hash)
        reg.set('payload', payload)
        reg.set('referencia_ator_mapeada', 'sistema:funil')
        reg.set('estado', 'pendente')
        reg.set('tentativas', 0)
        $app.save(reg)
        enfileirados.push({ tipo: tipo, evento_id: eid, revisao: revisao })
      } catch (err) {
        pulados.push({ tipo: tipo, motivo: 'erro', detalhe: String(err).substring(0, 140) })
      }
    }

    // 1) primeira abordagem: só existe se houve fato confirmado
    const primeira = String(lead.getString('primeira_abordagem_em') || '')
    if (primeira) {
      enfileirar(
        'estado_comercial',
        'comercial',
        revisaoComercial,
        {
          contexto_global_id: contextoGid,
          pessoa_global_id: pessoaGlobal,
          primeira_abordagem_em: primeira,
        },
        primeira,
      )
    }

    // 2) proteção: só quando há bloqueio ativo
    let bloqueios = []
    try {
      bloqueios = $app.findRecordsByFilter(
        'bloqueios_contato',
        "pessoa = {:p} && ambiente = 'teste'",
        '',
        10,
        0,
        { p: pessoaId },
      )
    } catch (_) {}
    for (let i = 0; i < bloqueios.length; i++) {
      const b = bloqueios[i]
      const motivoTexto = String(b.getString('motivo') || '')
      const alcance = String(b.getString('alcance') || '')
      const rev = Number(b.get('revisao') || 0) || 1
      enfileirar(
        'protecao_global',
        'protecao',
        rev,
        {
          contexto_global_id: contextoGid,
          pessoa_global_id: pessoaGlobal,
          bloqueio_global: true,
          motivo: motivoTexto,
          alcance: alcance,
        },
        String(b.getString('created') || primeira || new Date().toISOString()),
      )
    }

    if (!primeira && bloqueios.length === 0)
      return e.json(200, {
        acao: 'nada_a_enviar',
        detalhe: 'o lead não tem primeira abordagem confirmada nem bloqueio ativo',
        pessoa_global_id: pessoaGlobal,
      })

    return e.json(201, {
      acao: 'processado',
      pessoa_global_id: pessoaGlobal,
      contexto_global_id: contextoGid,
      enfileirados: enfileirados,
      pulados: pulados,
      total: enfileirados.length,
    })
  },
  $apis.requireAuth(),
)

// ---------- DESPACHAR ----------
routerAdd(
  'POST',
  '/backend/v1/sync/despachar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin despacha')

    const token = String($secrets.get('SYNC_TOKEN_INTERAPP') || '')
    const destino = String($secrets.get('FABRICA_BACKEND_URL') || '').replace(/\/$/, '')
    if (!token || !destino) {
      return e.json(503, {
        erro: 'canal não configurado',
        detalhe: 'faltam SYNC_TOKEN_INTERAPP e/ou FABRICA_BACKEND_URL',
      })
    }

    const MAX_TENTATIVAS = 5
    const agoraMs = Date.now()

    let pendentes = []
    try {
      pendentes = $app.findRecordsByFilter(
        'sync_outbox',
        "estado = 'pendente' || estado = 'falhou'",
        'created',
        50,
        0,
        {},
      )
    } catch (_) {}

    let enviados = 0
    let falhas = 0
    let esgotados = 0
    const detalhe = []

    for (let i = 0; i < pendentes.length; i++) {
      const reg = pendentes[i]

      const tentativas = Number(reg.get('tentativas') || 0)
      if (tentativas >= MAX_TENTATIVAS) {
        reg.set('estado', 'esgotado')
        try {
          $app.save(reg)
        } catch (_) {}
        esgotados++
        detalhe.push({ evento_id: reg.getString('evento_id'), acao: 'esgotado' })
        continue
      }
      const proxima = String(reg.getString('proxima_tentativa') || '')
      if (proxima) {
        const quando = new Date(proxima).getTime()
        if (isFinite(quando) && quando > agoraMs) continue
      }

      let payloadObj = {}
      try {
        const bruto = reg.get('payload')
        if (typeof bruto === 'string' && bruto) {
          payloadObj = JSON.parse(bruto)
        } else if (Object.prototype.toString.call(bruto) === '[object Array]') {
          let texto = ''
          for (let bi = 0; bi < bruto.length; bi++) texto += String.fromCharCode(Number(bruto[bi]))
          payloadObj = texto ? JSON.parse(texto) : {}
        } else if (bruto && typeof bruto === 'object') {
          payloadObj = bruto
        }
      } catch (_) {
        payloadObj = {}
      }
      if (
        !payloadObj ||
        typeof payloadObj !== 'object' ||
        Object.prototype.toString.call(payloadObj) === '[object Array]'
      ) {
        payloadObj = {}
      }

      const envelope = {
        contrato_versao: 1,
        evento_id: reg.getString('evento_id'),
        origem: 'funil',
        ambiente: reg.getString('ambiente'),
        tipo_evento: reg.getString('tipo_evento'),
        entidade_global_id: reg.getString('entidade_global_id'),
        dominio: reg.getString('dominio'),
        revisao: Number(reg.get('revisao') || 1),
        payload_hash: reg.getString('payload_hash'),
        payload: payloadObj,
        ocorrido_em: String(reg.getString('created') || new Date().toISOString()),
        referencia_ator_mapeada: String(
          reg.getString('referencia_ator_mapeada') || 'sistema:funil',
        ),
      }

      let status = 0
      let corpo = null
      let erroTxt = ''
      try {
        const res = $http.send({
          url: destino + '/backend/v1/sync/receber',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ evento: envelope }),
          timeout: 10,
        })
        status = res.statusCode
        corpo = res.json
      } catch (err) {
        erroTxt = String(err).substring(0, 180)
      }

      const aceito = status === 200 || status === 201
      const definitivo = status === 400 || status === 403 || status === 409 || status === 422

      if (aceito) {
        reg.set('estado', 'enviado')
        reg.set('enviado_em', new Date().toISOString())
        reg.set('ultimo_erro', '')
        reg.set('resposta', JSON.stringify(corpo || {}))
        try {
          $app.save(reg)
        } catch (_) {}
        enviados++
        detalhe.push({
          evento_id: reg.getString('evento_id'),
          acao: 'enviado',
          resposta: corpo && corpo.acao ? String(corpo.acao) : '',
        })
        continue
      }

      const novaTentativa = tentativas + 1
      reg.set('tentativas', novaTentativa)
      reg.set(
        'ultimo_erro',
        erroTxt || 'HTTP ' + status + ' ' + JSON.stringify(corpo || {}).substring(0, 140),
      )
      if (definitivo) {
        reg.set('estado', 'falhou')
        reg.set('proxima_tentativa', '')
      } else if (novaTentativa >= MAX_TENTATIVAS) {
        reg.set('estado', 'esgotado')
        reg.set('proxima_tentativa', '')
        esgotados++
      } else {
        reg.set('estado', 'falhou')
        const espera = Math.pow(2, novaTentativa - 1) * 60 * 1000
        reg.set('proxima_tentativa', new Date(agoraMs + espera).toISOString())
      }
      try {
        $app.save(reg)
      } catch (_) {}
      falhas++
      detalhe.push({
        evento_id: reg.getString('evento_id'),
        acao: definitivo ? 'recusado' : 'falhou',
        status: status,
        tentativa: novaTentativa,
      })
    }

    let total = []
    try {
      total = $app.findRecordsByFilter('sync_outbox', "id != ''", '', 2000, 0, {})
    } catch (_) {}
    const porEstado = { pendente: 0, enviado: 0, falhou: 0, esgotado: 0 }
    for (let i = 0; i < total.length; i++) {
      const st = String(total[i].getString('estado') || '')
      if (porEstado[st] !== undefined) porEstado[st]++
    }

    return e.json(200, {
      enviados: enviados,
      falhas: falhas,
      esgotados: esgotados,
      processados: pendentes.length,
      fila: porEstado,
      detalhe: detalhe,
    })
  },
  $apis.requireAuth(),
)

// ---------- SAÚDE DO OUTBOX ----------
routerAdd(
  'GET',
  '/backend/v1/sync/outbox-saude',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin')

    let total = []
    try {
      total = $app.findRecordsByFilter('sync_outbox', "id != ''", '-created', 2000, 0, {})
    } catch (_) {}

    const porEstado = { pendente: 0, enviado: 0, falhou: 0, esgotado: 0 }
    let ultimoEnvio = ''
    const travados = []
    for (let i = 0; i < total.length; i++) {
      const r = total[i]
      const st = String(r.getString('estado') || '')
      if (porEstado[st] !== undefined) porEstado[st]++
      const env = String(r.getString('enviado_em') || '')
      if (env && env > ultimoEnvio) ultimoEnvio = env
      if (st === 'esgotado' || (st === 'falhou' && Number(r.get('tentativas') || 0) >= 3)) {
        travados.push({
          evento_id: r.getString('evento_id'),
          estado: st,
          tentativas: Number(r.get('tentativas') || 0),
          erro: String(r.getString('ultimo_erro') || '').substring(0, 120),
        })
      }
    }

    return e.json(200, {
      canal: 'funil_outbox',
      destino_configurado: String($secrets.get('FABRICA_BACKEND_URL') || '').length > 0,
      token_configurado: String($secrets.get('SYNC_TOKEN_INTERAPP') || '').length > 0,
      total: total.length,
      por_estado: porEstado,
      ultimo_envio: ultimoEnvio,
      travados: travados,
      em_dia: porEstado.pendente === 0 && porEstado.falhou === 0 && porEstado.esgotado === 0,
    })
  },
  $apis.requireAuth(),
)
