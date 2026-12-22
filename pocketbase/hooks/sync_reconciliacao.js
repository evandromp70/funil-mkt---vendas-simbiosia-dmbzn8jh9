// SPEC-3-002 / F3-T07 — retomada e reconciliação da sincronização (SYNC-RETOMADA / SYNC-RECONCILIA).
//
// O que faltava: o outbox sabia enviar e o receptor sabia aplicar, mas ninguém respondia
// "ficou algo para trás?". Quando um lado cai, os eventos acumulam em `pendente` e a única
// forma de saber era olhar a fila na mão. Pior: um evento que ficou `esgotado` ou `falhou`
// ficava parado para sempre, sem sinal e sem retomada.
//
// Esta task entrega três coisas:
//
//   POST /backend/v1/sync/retomar        — empurra de novo o que falhou, sem duplicar
//   POST /backend/v1/sync/reconciliar    — compara os dois lados por ID global + hash e
//                                          separa o que está em dia do que divergiu
//   GET  /backend/v1/sync/painel         — o que o admin precisa ver: atraso, pendência,
//                                          conflito e último sucesso, dos dois lados
//
// Regras que valem aqui:
//   - Retomar NÃO cria evento novo: reusa o mesmo `evento_id`. O receptor responde
//     `duplicado` se já tinha, então retomada nunca duplica.
//   - Divergência NÃO é corrigida automaticamente: vira `conflito` e espera o admin.
//     Sobrescrever em silêncio seria perder o fato válido de um dos lados.
//   - Um lado fora NÃO gera conflito: gera atraso, que é estado diferente e não bloqueia
//     ninguém por si só (quem bloqueia é a F3-T08).
//
// Toda a lógica é INLINE no callback (VM própria do Skip: declaração de topo não é visível).

// ---------- RETOMAR ----------
// Recoloca na fila o que parou: `falhou` e `esgotado`. Zera tentativas e a espera.
// Não mexe em `enviado` (esse já cumpriu) nem em `pendente` (esse vai sair no despacho).
routerAdd(
  'POST',
  '/backend/v1/sync/retomar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin retoma')

    const body = e.requestInfo().body || {}
    const eventoId = String(body.evento_id || '')

    let alvos = []
    try {
      if (eventoId) {
        alvos = $app.findRecordsByFilter('sync_outbox', 'evento_id = {:e}', '', 10, 0, {
          e: eventoId,
        })
      } else {
        alvos = $app.findRecordsByFilter(
          'sync_outbox',
          "estado = 'falhou' || estado = 'esgotado'",
          'created',
          200,
          0,
          {},
        )
      }
    } catch (_) {}

    let retomados = 0
    const detalhe = []
    for (let i = 0; i < alvos.length; i++) {
      const reg = alvos[i]
      const estado = String(reg.getString('estado') || '')
      if (estado !== 'falhou' && estado !== 'esgotado') {
        detalhe.push({ evento_id: reg.getString('evento_id'), acao: 'ignorado', estado: estado })
        continue
      }
      reg.set('estado', 'pendente')
      reg.set('tentativas', 0)
      reg.set('proxima_tentativa', '')
      try {
        $app.save(reg)
        retomados++
        detalhe.push({
          evento_id: reg.getString('evento_id'),
          acao: 'retomado',
          tentativas_antes: Number(reg.get('tentativas') || 0),
        })
      } catch (err) {
        detalhe.push({
          evento_id: reg.getString('evento_id'),
          acao: 'erro',
          detalhe: String(err).substring(0, 120),
        })
      }
    }

    return e.json(200, {
      acao: 'retomada',
      retomados: retomados,
      analisados: alvos.length,
      detalhe: detalhe,
      proximo_passo: 'POST /backend/v1/sync/despachar para empurrar o que voltou para a fila',
    })
  },
  $apis.requireAuth(),
)

// ---------- RECONCILIAR ----------
// Compara o que o outbox diz ter enviado com o que o outro lado diz ter recebido.
// Um evento em dia é: enviado no outbox E presente no receptor com o MESMO hash.
// Divergência é: enviado, mas o receptor tem hash diferente na mesma revisão.
routerAdd(
  'POST',
  '/backend/v1/sync/reconciliar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin reconcilia')

    const token = String($secrets.get('SYNC_TOKEN_INTERAPP') || '')
    const destino = String($secrets.get('FABRICA_BACKEND_URL') || '').replace(/\/$/, '')
    if (!token || !destino) {
      return e.json(503, { erro: 'canal não configurado', detalhe: 'faltam segredos do canal' })
    }

    // 1) o que EU digo ter enviado
    let enviados = []
    try {
      enviados = $app.findRecordsByFilter(
        'sync_outbox',
        "estado = 'enviado'",
        'created',
        500,
        0,
        {},
      )
    } catch (_) {}

    if (enviados.length === 0) {
      return e.json(200, {
        acao: 'reconciliacao',
        comparados: 0,
        em_dia: 0,
        divergentes: [],
        ausentes_no_outro: [],
        detalhe: 'nada enviado do meu lado para comparar',
      })
    }

    // 2) peço ao outro lado o estado dele
    let doOutro = {}
    let erroConsulta = ''
    try {
      const res = $http.send({
        url: destino + '/backend/v1/sync/estado-recibos',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ evento_ids: enviados.map((r) => r.getString('evento_id')) }),
        timeout: 15,
      })
      if (res.statusCode === 200 && res.json && res.json.recibos) {
        doOutro = res.json.recibos
      } else {
        erroConsulta =
          'HTTP ' + res.statusCode + ' ' + JSON.stringify(res.json || {}).substring(0, 150)
      }
    } catch (err) {
      erroConsulta = String(err).substring(0, 150)
    }

    if (erroConsulta) {
      // O outro lado fora NÃO é conflito: é atraso. Não invento divergência sem poder conferir.
      return e.json(200, {
        acao: 'reconciliacao',
        comparados: enviados.length,
        em_dia: 0,
        divergentes: [],
        ausentes_no_outro: [],
        outro_lado: 'indisponivel',
        erro: erroConsulta,
        detalhe:
          'não foi possível consultar o outro lado; a divergência NÃO é presumida. Tente quando ele voltar.',
      })
    }

    let mesmo = 0
    const divergentes = []
    const ausentes = []
    for (let i = 0; i < enviados.length; i++) {
      const r = enviados[i]
      const eid = String(r.getString('evento_id'))
      const meuHash = String(r.getString('payload_hash') || '')
      const dele = doOutro[eid]
      if (!dele) {
        ausentes.push({ evento_id: eid, estado_meu: 'enviado' })
        continue
      }
      if (String(dele.payload_hash || '') === meuHash) {
        mesmo++
      } else {
        divergentes.push({
          evento_id: eid,
          hash_meu: meuHash.substring(0, 16),
          hash_dele: String(dele.payload_hash || '').substring(0, 16),
          estado_dele: String(dele.estado || ''),
        })
      }
    }

    return e.json(200, {
      acao: 'reconciliacao',
      comparados: enviados.length,
      em_dia: mesmo,
      divergentes: divergentes,
      ausentes_no_outro: ausentes,
      outro_lado: 'disponivel',
      detalhe:
        divergentes.length === 0 && ausentes.length === 0
          ? 'os dois lados concordam em todos os eventos enviados'
          : 'divergência exige decisão do admin: não foi corrigida automaticamente',
    })
  },
  $apis.requireAuth(),
)

// ---------- ESTADO DOS RECIBOS (consultado pelo outro lado) ----------
// Autenticado por token de serviço, como o receptor. Devolve SÓ hash e estado por evento —
// nunca payload, nunca dado pessoal. É o que permite reconciliação sem expor conteúdo.
routerAdd(
  'POST',
  '/backend/v1/sync/estado-recibos',
  (e) => {
    const esperado = String($secrets.get('SYNC_TOKEN_INTERAPP') || '')
    if (!esperado) {
      return e.json(503, { erro: 'canal não configurado', detalhe: 'SYNC_TOKEN_INTERAPP ausente' })
    }
    const info = e.requestInfo()
    const headers = info.headers || {}
    const autorizacao = String(headers.authorization || '')
    const tokenHeader =
      autorizacao.toLowerCase().indexOf('bearer ') === 0 ? autorizacao.substring(7).trim() : ''
    if (!tokenHeader || tokenHeader !== esperado) {
      return e.json(401, { erro: 'token de serviço inválido', motivo: 'token_invalido' })
    }

    const body = info.body && typeof info.body === 'object' ? info.body : {}
    const ids = Array.isArray(body.evento_ids) ? body.evento_ids : []
    if (ids.length === 0) return e.badRequestError('evento_ids é obrigatório')
    if (ids.length > 500) return e.badRequestError('no máximo 500 evento_ids por chamada')

    const recibos = {}
    for (let i = 0; i < ids.length; i++) {
      const eid = String(ids[i] || '')
      if (!eid) continue
      try {
        const achados = $app.findRecordsByFilter('sync_inbox', 'evento_id = {:e}', '', 1, 0, {
          e: eid,
        })
        if (achados.length > 0) {
          recibos[eid] = {
            payload_hash: String(achados[0].getString('payload_hash') || ''),
            estado: String(achados[0].getString('estado') || ''),
            revisao: Number(achados[0].get('revisao') || 0),
          }
        }
      } catch (_) {}
    }

    return e.json(200, {
      total_consultado: ids.length,
      encontrados: Object.keys(recibos).length,
      recibos: recibos,
    })
  },
  // SEM requireAuth: autenticação por token de serviço, validada acima.
)

// ---------- PAINEL ----------
routerAdd(
  'GET',
  '/backend/v1/sync/painel',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin vê o painel')

    // countRecords não conta nesta VM: contar pelo tamanho da lista.
    let outbox = []
    try {
      outbox = $app.findRecordsByFilter('sync_outbox', "id != ''", '-created', 2000, 0, {})
    } catch (_) {}
    let inbox = []
    try {
      inbox = $app.findRecordsByFilter('sync_inbox', "id != ''", '-created', 2000, 0, {})
    } catch (_) {}

    const fila = { pendente: 0, enviado: 0, falhou: 0, esgotado: 0 }
    let ultimoEnvio = ''
    let atrasoMin = 0
    const agora = Date.now()
    for (let i = 0; i < outbox.length; i++) {
      const r = outbox[i]
      const st = String(r.getString('estado') || '')
      if (fila[st] !== undefined) fila[st]++
      const env = String(r.getString('enviado_em') || '')
      if (env && env > ultimoEnvio) ultimoEnvio = env
      // atraso = há quanto tempo o evento mais antigo sem sucesso está esperando
      if (st === 'pendente' || st === 'falhou' || st === 'esgotado') {
        const criado = new Date(String(r.getString('created') || '')).getTime()
        if (isFinite(criado) && criado > 0) {
          const min = Math.floor((agora - criado) / 60000)
          if (min > atrasoMin) atrasoMin = min
        }
      }
    }

    const recebidos = {
      aplicado: 0,
      duplicado: 0,
      atrasado: 0,
      pendente: 0,
      conflito: 0,
      rejeitado: 0,
    }
    let ultimoRecebimento = ''
    const conflitos = []
    for (let i = 0; i < inbox.length; i++) {
      const r = inbox[i]
      const st = String(r.getString('estado') || '')
      if (recebidos[st] !== undefined) recebidos[st]++
      const rec = String(r.getString('recebido_em') || r.getString('created') || '')
      if (rec && rec > ultimoRecebimento) ultimoRecebimento = rec
      if (st === 'conflito' || st === 'pendente') {
        conflitos.push({
          evento_id: r.getString('evento_id'),
          estado: st,
          revisao: Number(r.get('revisao') || 0),
        })
      }
    }

    // Em dia = nada preso na saída E nada sem aplicar na entrada.
    const emDia =
      fila.pendente === 0 &&
      fila.falhou === 0 &&
      fila.esgotado === 0 &&
      recebidos.pendente === 0 &&
      recebidos.conflito === 0

    return e.json(200, {
      canal: 'funil',
      em_dia: emDia,
      saida: { fila: fila, ultimo_envio: ultimoEnvio, atraso_minutos: atrasoMin },
      entrada: {
        por_estado: recebidos,
        ultimo_recebimento: ultimoRecebimento,
        exigindo_decisao: conflitos.slice(0, 20),
      },
      destino_configurado: String($secrets.get('FABRICA_BACKEND_URL') || '').length > 0,
      token_configurado: String($secrets.get('SYNC_TOKEN_INTERAPP') || '').length > 0,
    })
  },
  $apis.requireAuth(),
)
