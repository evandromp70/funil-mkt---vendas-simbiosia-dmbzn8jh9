// SPEC-2-002 (F2-T05): fila de toques e execução simulada — CA-2-002-04.
//
// POST /backend/v1/fila/enfileirar  { cadenciaId, mensagemId, canal, numeroToque, agendadoPara? }
// POST /backend/v1/fila/reservar    { toqueId, leaseSegundos? }
// POST /backend/v1/fila/confirmar   { toqueId, reservaId, correlationId? }
// POST /backend/v1/fila/cancelar    { toqueId, reservaId?, motivo }
// GET  /backend/v1/fila/lista       ?estado=
//
// AS QUATRO GARANTIAS (cada uma provada em tests/fila.test.mjs):
//   1. IDEMPOTÊNCIA      — índice único (cadencia, numero_toque): enfileirar 2x não duplica.
//   2. LIMITE            — SLOTS com índice único. Não conto e comparo (isso perde a corrida):
//                          ocupo o slot "canal:email:2026-10-28:N". Se todos existem, acabou.
//   3. RESERVA ATÔMICA   — índice único parcial (toque) WHERE ativa=true. Duas reservas
//                          simultâneas: o banco recusa a segunda.
//   4. REVALIDAÇÃO       — confirmar NÃO confia no que foi lido antes: recalcula aprovação,
//                          pausa, cadência e limite de novo DENTRO da operação.
//
// NUNCA envia: modo sempre 'simulado'; primeira_abordagem só na confirmação.
routerAdd(
  'POST',
  '/backend/v1/fila/enfileirar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação obrigatória')
    const body = e.requestInfo().body || {}

    const cadenciaId = String(body.cadenciaId || '').trim()
    const numero = Number(body.numeroToque)
    const canal = String(body.canal || '').trim()
    if (!cadenciaId) return e.badRequestError('cadenciaId é obrigatório')
    if (!Number.isInteger(numero) || numero < 1)
      return e.badRequestError('numeroToque deve ser inteiro >= 1')
    if (!canal) return e.badRequestError('canal é obrigatório')
    const CANAIS = ['email', 'whatsapp', 'linkedin', 'telefone']
    if (CANAIS.indexOf(canal) === -1) return e.badRequestError('canal inválido')

    let cad
    try {
      cad = $app.findRecordById('cadencias_ativas', cadenciaId)
    } catch (_) {
      return e.notFoundError('Cadência não encontrada')
    }
    if (String(cad.getString('estado')) !== 'ativa') {
      return e.json(200, {
        estado: 'recusado',
        motivo_codigo: 'cadencia_nao_ativa',
        detalhe: 'A cadência não está ativa — nada foi enfileirado.',
      })
    }

    try {
      const existentes = $app.findRecordsByFilter(
        'toques',
        'cadencia = {:c} && numero_toque = {:n}',
        '',
        1,
        0,
        { c: cadenciaId, n: numero },
      )
      if (existentes.length > 0) {
        return e.json(200, {
          estado: 'duplicado',
          motivo_codigo: 'toque_ja_enfileirado',
          toqueId: existentes[0].id,
          detalhe: 'Este toque já está na fila — nada foi criado.',
        })
      }
    } catch (_) {}

    try {
      const col = $app.findCollectionByNameOrId('toques')
      const t = new Record(col)
      t.set('cadencia', cadenciaId)
      if (body.mensagemId) t.set('mensagem', String(body.mensagemId))
      const pessoaId = String(cad.getString('pessoa') || '')
      if (pessoaId) t.set('pessoa', pessoaId)
      t.set('numero_toque', numero)
      t.set('canal', canal)
      if (body.agendadoPara) t.set('agendado_para', String(body.agendadoPara))
      t.set('estado', 'pendente')
      t.set('motivo_codigo', 'aguarda_reserva')
      t.set('primeira_abordagem', false)
      t.set('modo', 'simulado')
      t.set('tentativas', 0)
      t.set('owner', e.auth.id)
      t.set('ambiente', 'teste')
      $app.save(t)

      return e.json(200, {
        estado: 'pendente',
        toqueId: t.id,
        detalhe: 'Toque enfileirado (nenhum envio).',
      })
    } catch (err) {
      const msg = String(err)
      if (msg.indexOf('UNIQUE') !== -1 || msg.indexOf('unique') !== -1)
        return e.json(200, {
          estado: 'duplicado',
          motivo_codigo: 'toque_ja_enfileirado',
          detalhe: 'Corrida: outro pedido enfileirou o mesmo toque — nada foi criado.',
        })
      $app.logger().error('falha ao enfileirar', 'err', msg)
      return e.internalServerError('Não foi possível enfileirar o toque')
    }
  },
  $apis.requireAuth(),
)

// ------------------------------------------------------------------ reservar
routerAdd(
  'POST',
  '/backend/v1/fila/reservar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação obrigatória')
    const body = e.requestInfo().body || {}
    const toqueId = String(body.toqueId || '').trim()
    if (!toqueId) return e.badRequestError('toqueId é obrigatório')

    let toque
    try {
      toque = $app.findRecordById('toques', toqueId)
    } catch (_) {
      return e.notFoundError('Toque não encontrado')
    }

    const estado = String(toque.getString('estado'))
    if (estado !== 'pendente' && estado !== 'falhou') {
      return e.json(200, {
        estado: 'nao_elegivel',
        motivo_codigo: 'toque_em_estado_' + estado,
        detalhe: 'O toque não está pendente — nada foi reservado.',
      })
    }

    const agenda = String(toque.getString('agendado_para') || '')
    if (agenda) {
      const quando = new Date(agenda.replace(' ', 'T')).getTime()
      if (!isNaN(quando) && quando > Date.now()) {
        return e.json(200, {
          estado: 'aguardando_horario',
          motivo_codigo: 'horario_futuro',
          elegivel_em: agenda,
          detalhe: 'O toque está agendado para o futuro — permanece na fila.',
        })
      }
    }

    const leaseSeg = Math.max(30, Math.min(3600, Number(body.leaseSegundos) || 300))

    // expira reservas vencidas deste toque (retomada após falha)
    try {
      const vencidas = $app.findRecordsByFilter(
        'reservas',
        'toque = {:t} && ativa = true',
        '',
        5,
        0,
        { t: toqueId },
      )
      for (let i = 0; i < vencidas.length; i++) {
        const ate = String(vencidas[i].getString('lease_ate') || '')
        const quando = ate ? new Date(ate.replace(' ', 'T')).getTime() : 0
        if (!isNaN(quando) && quando < Date.now()) {
          vencidas[i].set('ativa', false)
          vencidas[i].set('estado', 'expirada')
          vencidas[i].set('motivo_codigo', 'lease_vencido')
          $app.save(vencidas[i])
        }
      }
    } catch (_) {}

    const leaseAte = new Date(Date.now() + leaseSeg * 1000).toISOString()

    try {
      const col = $app.findCollectionByNameOrId('reservas')
      const r = new Record(col)
      r.set('toque', toqueId)
      r.set('dono_reserva', e.auth.id)
      r.set('lease_ate', leaseAte)
      r.set('ativa', true)
      r.set('estado', 'ativa')
      r.set('motivo_codigo', 'reservado')
      $app.save(r)

      toque.set('estado', 'reservado')
      toque.set('motivo_codigo', 'reservado')
      toque.set('tentativas', Number(toque.get('tentativas') || 0) + 1)
      $app.save(toque)

      return e.json(200, {
        estado: 'reservado',
        reservaId: r.id,
        leaseAte: leaseAte,
        detalhe: 'Reserva ativa. O toque ainda NÃO foi despachado.',
      })
    } catch (err) {
      const msg = String(err)
      if (msg.indexOf('UNIQUE') !== -1 || msg.indexOf('unique') !== -1) {
        return e.json(200, {
          estado: 'ja_reservado',
          motivo_codigo: 'reserva_ativa_existente',
          detalhe:
            'Outro processo já reservou este toque. O banco garantiu uma única reserva ativa — ' +
            'nada foi criado aqui.',
        })
      }
      $app.logger().error('falha ao reservar', 'err', msg)
      return e.internalServerError('Não foi possível reservar o toque')
    }
  },
  $apis.requireAuth(),
)

// ------------------------------------------------------------------ confirmar
routerAdd(
  'POST',
  '/backend/v1/fila/confirmar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação obrigatória')
    const body = e.requestInfo().body || {}
    const toqueId = String(body.toqueId || '').trim()
    const reservaId = String(body.reservaId || '').trim()
    if (!toqueId) return e.badRequestError('toqueId é obrigatório')
    if (!reservaId) return e.badRequestError('reservaId é obrigatório')

    let toque
    try {
      toque = $app.findRecordById('toques', toqueId)
    } catch (_) {
      return e.notFoundError('Toque não encontrado')
    }

    // Consome UMA unidade de limite ocupando um SLOT com índice único.
    // Não conto e comparo (isso perde a corrida): tento criar o slot 0, 1, 2...
    // Quem cria o slot ganha; se todos existem, o limite acabou. Atômico.
    // Percorre os slots ATÉ conseguir um livre. Não basta tentar 0..limite-1: slots de
    // execuções anteriores do dia já estão ocupados, e reiniciar em 0 faria o limite
    // parecer esgotado quando ainda há espaço. Contamos quantos EXISTEM e só recusamos
    // se já houver `limite` ocupados — o índice único garante a exclusão mútua.
    const consumirSlot = (escopo, valor, dia, limite, toqueRef) => {
      const prefixo = escopo + ':' + valor + ':' + dia + ':'
      let ocupados = 0
      try {
        const existentes = $app.findRecordsByFilter('limites_consumo', 'slot ~ {:p}', '', 2000, 0, {
          p: prefixo,
        })
        ocupados = existentes.length
      } catch (_) {}
      if (ocupados >= limite) return { ok: false, motivo: 'limite_atingido' }

      // Índices válidos são SEMPRE 0..limite-1: é o que impede o limite de estourar.
      // Se dois pedidos passarem juntos pelo precheck, os dois tentam o mesmo índice e o
      // índice único deixa apenas um criar — o outro percorre os restantes e, se todos
      // estiverem ocupados, recebe limite_atingido. Nada acima de limite-1 é aceito.
      for (let i = 0; i < limite; i++) {
        const slot = prefixo + i
        try {
          const colS = $app.findCollectionByNameOrId('limites_consumo')
          const s = new Record(colS)
          s.set('slot', slot)
          s.set('escopo', escopo)
          s.set('valor', String(valor))
          s.set('dia', dia)
          s.set('indice', i)
          if (toqueRef) s.set('toque', toqueRef)
          $app.save(s)
          return { ok: true, slot: slot }
        } catch (errSlot) {
          // Qualquer falha ao CRIAR o slot significa que este índice não é nosso:
          // ou porque já existe (corrida) ou porque a gravação foi recusada. Em ambos os
          // casos o certo é tentar o próximo índice — nunca abortar com erro genérico,
          // que viraria um falso "erro" no lugar de "limite atingido".
          continue
        }
      }
      return { ok: false, motivo: 'limite_atingido' }
    }

    // idempotência: repetir não cria outro toque nem novo despacho
    if (String(toque.getString('estado')) === 'confirmado') {
      return e.json(200, {
        estado: 'confirmado',
        motivo_codigo: 'ja_confirmado',
        enviado: true,
        simulado: true,
        detalhe: 'Este toque já foi confirmado — a repetição não gerou novo despacho.',
      })
    }

    let reserva
    try {
      reserva = $app.findRecordById('reservas', reservaId)
    } catch (_) {
      return e.notFoundError('Reserva não encontrada')
    }
    if (String(reserva.getString('toque') || '') !== toqueId) {
      return e.badRequestError('A reserva não pertence a este toque')
    }

    // ---- REVALIDAÇÃO DENTRO DA OPERAÇÃO ----
    // 1. pausa geral
    try {
      const cfgs = $app.findRecordsByFilter('sistema_config', '', '', 1, 0, {})
      if (cfgs.length > 0 && cfgs[0].getBool('pausa_geral')) {
        toque.set('estado', 'pendente')
        toque.set('motivo_codigo', 'pausa_geral')
        toque.set('motivo', 'Pausa geral ativa no instante da confirmação')
        $app.save(toque)
        reserva.set('ativa', false)
        reserva.set('estado', 'cancelada')
        reserva.set('motivo_codigo', 'pausa_geral')
        $app.save(reserva)
        return e.json(200, {
          estado: 'cancelado_pausa',
          motivo_codigo: 'pausa_geral',
          enviado: false,
          detalhe: 'Pausa geral ativa: o toque não foi confirmado e continua na fila.',
        })
      }
    } catch (_) {}

    // 1.5 PAUSA POR RESPOSTA (SPEC-2-004 / F2-T09) — a pessoa respondeu: nada sai.
    // Sem esta checagem a pausa existiria só no papel: o toque reservado antes da resposta
    // seria confirmado normalmente e a promessa "resposta interrompe a cadência" seria falsa.
    // Fica ANTES de tudo que pode enviar, e vale para qualquer cadência/produto/canal.
    let pessoaDoToque = ''
    try {
      const leadDoToque = $app.findRecordById('leads', toque.getString('lead'))
      pessoaDoToque = String(leadDoToque.getString('pessoa') || '')
    } catch (_) {}
    if (pessoaDoToque) {
      try {
        const pausas = $app.findRecordsByFilter(
          'pausas_resposta',
          "pessoa = {:p} && ambiente = 'teste' && estado = 'ativa'",
          '',
          1,
          0,
          { p: pessoaDoToque },
        )
        if (pausas.length > 0) {
          toque.set('estado', 'cancelado')
          toque.set('motivo_codigo', 'resposta_recebida')
          toque.set('motivo', 'Pessoa respondeu: o toque foi cancelado antes do envio.')
          $app.save(toque)
          reserva.set('ativa', false)
          reserva.set('estado', 'cancelada')
          reserva.set('motivo_codigo', 'resposta_recebida')
          $app.save(reserva)
          return e.json(200, {
            estado: 'cancelado_resposta',
            motivo_codigo: 'resposta_recebida',
            enviado: false,
            detalhe:
              'A pessoa respondeu (' +
              pausas[0].getString('classificacao') +
              '): o toque não foi enviado e a conversa está com o humano.',
          })
        }
      } catch (errPausa) {
        // se não conseguir verificar, NÃO envia (fail-safe): pausa ilegível não libera toque
        toque.set('estado', 'pendente')
        toque.set('motivo_codigo', 'pausa_indeterminada')
        toque.set('motivo', 'Não foi possível verificar pausa de resposta: toque mantido na fila.')
        $app.save(toque)
        reserva.set('ativa', false)
        reserva.set('estado', 'cancelada')
        $app.save(reserva)
        return e.json(200, {
          estado: 'cancelado_pausa_indeterminada',
          motivo_codigo: 'pausa_indeterminada',
          enviado: false,
          detalhe: 'Verificação de pausa falhou: por segurança o toque não foi confirmado.',
        })
      }
    }

    // 1.7 TRAVA DE SINCRONIZAÇÃO (SPEC-3-002 / F3-T08) — SYNC-TRAVA-TOQUE.
    // Conflito, pendência de saída/entrada ou identidade não resolvida impedem o toque.
    // Fica ANTES de cadência e aprovação: se a sincronização não está em dia, o toque morre
    // aqui, não no canal. Fail-safe: não conseguir verificar NÃO libera.
    try {
      const pGlobal = pessoaDoToque
        ? String(
            (function () {
              try {
                return (
                  $app.findRecordById('pessoas', pessoaDoToque).getString('sync_global_id') || ''
                )
              } catch (_) {
                return ''
              }
            })(),
          )
        : ''

      // identidade não resolvida: sem toque (RN-05)
      if (!pGlobal) {
        toque.set('estado', 'cancelado')
        toque.set('motivo_codigo', 'sync_identidade_nao_resolvida')
        toque.set('motivo', 'Pessoa sem identidade global: toque travado até resolver na Fábrica.')
        $app.save(toque)
        reserva.set('ativa', false)
        reserva.set('estado', 'cancelada')
        reserva.set('motivo_codigo', 'sync_identidade_nao_resolvida')
        $app.save(reserva)
        return e.json(200, {
          estado: 'cancelado_sync',
          motivo_codigo: 'sync_identidade_nao_resolvida',
          enviado: false,
          detalhe: 'Identidade não resolvida na Fábrica: o toque não foi confirmado.',
        })
      }

      const entidade = 'FAB:teste:pessoa:' + pGlobal

      // (a) saída pendente desta pessoa
      let pendSaida = 0
      try {
        const out = $app.findRecordsByFilter(
          'sync_outbox',
          "estado != 'enviado' && entidade_global_id = {:e}",
          '',
          50,
          0,
          { e: entidade },
        )
        pendSaida = out.length
      } catch (errOut) {
        throw new Error('outbox ilegível: ' + String(errOut))
      }

      // (b) entrada pendente/conflito desta pessoa
      let pendEntrada = 0
      let conflitosPessoa = 0
      try {
        const ent = $app.findRecordsByFilter(
          'sync_inbox',
          "entidade_global_id = {:e} && (estado = 'pendente' || estado = 'conflito')",
          '',
          50,
          0,
          { e: entidade },
        )
        pendEntrada = ent.length
        for (let ci = 0; ci < ent.length; ci++) {
          if (String(ent[ci].getString('estado')) === 'conflito') conflitosPessoa++
        }
      } catch (errEnt) {
        throw new Error('inbox ilegível: ' + String(errEnt))
      }

      let motivoSync = ''
      if (conflitosPessoa > 0) motivoSync = 'sync_conflito'
      else if (pendSaida > 0) motivoSync = 'sync_saida_pendente'
      else if (pendEntrada > 0) motivoSync = 'sync_entrada_pendente'

      if (motivoSync) {
        toque.set('estado', 'cancelado')
        toque.set('motivo_codigo', motivoSync)
        toque.set(
          'motivo',
          'Sincronização não está em dia (saída pendente: ' +
            pendSaida +
            ', entrada pendente: ' +
            pendEntrada +
            ', conflitos: ' +
            conflitosPessoa +
            '). Toque travado.',
        )
        $app.save(toque)
        reserva.set('ativa', false)
        reserva.set('estado', 'cancelada')
        reserva.set('motivo_codigo', motivoSync)
        $app.save(reserva)
        return e.json(200, {
          estado: 'cancelado_sync',
          motivo_codigo: motivoSync,
          enviado: false,
          pendentes_saida: pendSaida,
          pendentes_entrada: pendEntrada,
          conflitos: conflitosPessoa,
          detalhe: 'Sincronização não está em dia para esta pessoa: o toque não foi confirmado.',
        })
      }
    } catch (errSync) {
      // Fail-safe: sem conseguir verificar, NÃO envia.
      toque.set('estado', 'cancelado')
      toque.set('motivo_codigo', 'sync_indeterminada')
      toque.set(
        'motivo',
        'Não foi possível verificar a sincronização: toque travado por segurança.',
      )
      try {
        $app.save(toque)
      } catch (_) {}
      try {
        reserva.set('ativa', false)
        reserva.set('estado', 'cancelada')
        reserva.set('motivo_codigo', 'sync_indeterminada')
        $app.save(reserva)
      } catch (_) {}
      return e.json(200, {
        estado: 'cancelado_sync',
        motivo_codigo: 'sync_indeterminada',
        enviado: false,
        detalhe: 'Verificação de sincronização falhou: por segurança o toque não foi confirmado.',
      })
    }

    // 2. cadência ainda ativa?
    const cadenciaId = String(toque.getString('cadencia') || '')
    if (cadenciaId) {
      try {
        const cad = $app.findRecordById('cadencias_ativas', cadenciaId)
        if (String(cad.getString('estado')) !== 'ativa') {
          toque.set('estado', 'cancelado')
          toque.set('motivo_codigo', 'cadencia_encerrada')
          $app.save(toque)
          reserva.set('ativa', false)
          reserva.set('estado', 'cancelada')
          $app.save(reserva)
          return e.json(200, {
            estado: 'cancelado_cadencia',
            motivo_codigo: 'cadencia_encerrada',
            enviado: false,
            detalhe: 'A cadência foi encerrada antes da confirmação — toque cancelado.',
          })
        }
      } catch (_) {}
    }

    // 3. aprovação ainda válida? (recalcula hash, como pode-executar)
    const mensagemId = String(toque.getString('mensagem') || '')
    if (mensagemId) {
      let msg = null
      try {
        msg = $app.findRecordById('mensagens', mensagemId)
      } catch (_) {}
      if (!msg) {
        toque.set('estado', 'cancelado')
        toque.set('motivo_codigo', 'mensagem_inexistente')
        $app.save(toque)
        reserva.set('ativa', false)
        reserva.set('estado', 'cancelada')
        $app.save(reserva)
        return e.json(200, {
          estado: 'cancelado',
          motivo_codigo: 'mensagem_inexistente',
          enviado: false,
          detalhe: 'A mensagem não existe mais — toque cancelado.',
        })
      }

      const conteudo = String(msg.getString('conteudo') || '')
      const hashDe = (texto) => {
        let h = 5381
        for (let i = 0; i < texto.length; i++) h = ((h << 5) + h + texto.charCodeAt(i)) | 0
        return 'm' + (h >>> 0).toString(16) + '-' + texto.length
      }
      const hashAtual = hashDe(conteudo)

      const coorte = String(msg.getString('coorte') || '')
      let exige = true
      try {
        const pols = $app.findRecordsByFilter(
          'politicas_coorte',
          'coorte = {:c} && status = {:st}',
          '-versao',
          1,
          0,
          { c: coorte, st: 'aprovada' },
        )
        if (pols.length > 0) exige = pols[0].getBool('exige_aprovacao_mensagem')
      } catch (_) {}

      if (exige) {
        let ap = null
        try {
          const aps = $app.findRecordsByFilter(
            'aprovacoes',
            'mensagem = {:m} && estado = {:st}',
            '-created',
            1,
            0,
            { m: mensagemId, st: 'valida' },
          )
          if (aps.length > 0) ap = aps[0]
        } catch (_) {}

        if (!ap || String(ap.getString('conteudo_hash') || '') !== hashAtual) {
          toque.set('estado', 'bloqueado')
          toque.set('motivo_codigo', 'aprovacao_invalida_na_confirmacao')
          toque.set('motivo', 'Aprovação ausente ou conteúdo alterado desde a aprovação')
          $app.save(toque)
          reserva.set('ativa', false)
          reserva.set('estado', 'cancelada')
          reserva.set('motivo_codigo', 'aprovacao_invalida')
          $app.save(reserva)
          return e.json(200, {
            estado: 'bloqueado',
            motivo_codigo: 'aprovacao_invalida_na_confirmacao',
            enviado: false,
            detalhe:
              'A aprovação deixou de valer entre a reserva e a confirmação (conteúdo alterado ou ' +
              'revogado). O toque fica bloqueado aguardando nova aprovação.',
          })
        }
      }
    }

    // 4. limites por SLOT (atômico)
    const dia = new Date().toISOString().substring(0, 10)
    const canal = String(toque.getString('canal') || 'email')
    const LIMITE_CANAL = Number(body.limiteCanal || 50) // valor de TESTE
    const LIMITE_DONO = Number(body.limiteDono || 100) // valor de TESTE

    const slotCanal = consumirSlot('canal', canal, dia, LIMITE_CANAL, toqueId)
    if (!slotCanal.ok) {
      toque.set('estado', 'pendente')
      toque.set('motivo_codigo', 'limite_canal_atingido')
      toque.set('motivo', 'Limite diário do canal atingido')
      $app.save(toque)
      reserva.set('ativa', false)
      reserva.set('estado', 'cancelada')
      reserva.set('motivo_codigo', 'limite_canal')
      $app.save(reserva)
      return e.json(200, {
        estado: 'aguardando_limite',
        motivo_codigo: 'limite_canal_atingido',
        enviado: false,
        detalhe: 'Limite diário do canal atingido — o toque permanece na fila.',
      })
    }

    const dono = String(toque.getString('owner') || '')
    const slotDono = consumirSlot('dono', dono || 'sem-dono', dia, LIMITE_DONO, toqueId)
    if (!slotDono.ok) {
      // devolve o slot do canal para não vazar limite
      try {
        const s = $app.findRecordsByFilter('limites_consumo', 'slot = {:s}', '', 1, 0, {
          s: slotCanal.slot,
        })
        if (s.length > 0) $app.delete(s[0])
      } catch (_) {}
      toque.set('estado', 'pendente')
      toque.set('motivo_codigo', 'limite_dono_atingido')
      $app.save(toque)
      reserva.set('ativa', false)
      reserva.set('estado', 'cancelada')
      $app.save(reserva)
      return e.json(200, {
        estado: 'aguardando_limite',
        motivo_codigo: 'limite_dono_atingido',
        enviado: false,
        detalhe: 'Limite diário do responsável atingido — o toque permanece na fila.',
      })
    }

    // ---- PILOTO: ALLOWLIST (SPEC-3-003 / F3-T10) ----
    // Qualquer toque que vá sair de verdade passa por aqui. No modo piloto, destinatário fora
    // da lista é RECUSADO e registrado (RN-01). Fail-safe: lista ilegível não libera.
    let canalDoToque = ''
    let destinoDoToque = ''
    try {
      canalDoToque = String(toque.getString('canal') || '')
      if (!canalDoToque) {
        const msgId = String(toque.getString('mensagem') || '')
        if (msgId) {
          try {
            canalDoToque = String($app.findRecordById('mensagens', msgId).getString('canal') || '')
          } catch (_) {}
        }
      }
      if (pessoaDoToque) {
        try {
          const p = $app.findRecordById('pessoas', pessoaDoToque)
          if (canalDoToque === 'email') destinoDoToque = String(p.getString('email_norm') || '')
          else if (canalDoToque === 'whatsapp')
            destinoDoToque = String(p.getString('telefone_norm') || '')
          else if (canalDoToque === 'linkedin')
            destinoDoToque = String(p.getString('linkedin_norm') || '')
        } catch (_) {}
      }
    } catch (_) {}

    // Só vale quando existe canal e destino: o despacho simulado de TESTE não passa por aqui,
    // porque não sai do backend. Se existe destino, o conector manda.
    if (canalDoToque && destinoDoToque) {
      try {
        let conector = null
        const cs = $app.findRecordsByFilter(
          'conectores',
          'slug = {:s} && ambiente = {:a}',
          '',
          1,
          0,
          { s: canalDoToque, a: 'teste' },
        )
        if (cs.length > 0) conector = cs[0]

        const modo = conector ? String(conector.getString('modo') || '') : ''
        if (modo === 'piloto' && conector) {
          // normaliza do mesmo jeito que a rota de allowlist
          let ident = String(destinoDoToque).trim()
          if (canalDoToque === 'email') ident = ident.toLowerCase()
          else if (canalDoToque === 'whatsapp') ident = ident.replace(/\D/g, '')
          else if (canalDoToque === 'linkedin')
            ident = ident
              .toLowerCase()
              .replace(/^https?:\/\//, '')
              .replace(/^www\./, '')
              .replace(/\/+$/, '')

          let naLista = null
          let listaOk = true
          try {
            const a = $app.findRecordsByFilter(
              'piloto_destinatarios',
              'canal = {:c} && identificador = {:i} && ambiente = {:a}',
              '',
              1,
              0,
              { c: canalDoToque, i: ident, a: 'teste' },
            )
            if (a.length > 0) naLista = a[0]
          } catch (_) {
            listaOk = false
          }

          const autorizado = listaOk && naLista !== null && !naLista.getBool('revogado')
          if (!autorizado) {
            const motivo = listaOk ? 'piloto_fora_da_lista' : 'piloto_lista_ilegivel'
            toque.set('estado', 'cancelado')
            toque.set('motivo_codigo', motivo)
            toque.set(
              'motivo',
              listaOk
                ? 'Destinatário fora da lista de piloto: envio real recusado e registrado.'
                : 'Não foi possível verificar a lista de piloto: envio recusado por segurança.',
            )
            $app.save(toque)
            reserva.set('ativa', false)
            reserva.set('estado', 'cancelada')
            reserva.set('motivo_codigo', motivo)
            $app.save(reserva)

            if (conector) {
              conector.set('ultimo_erro', 'toque recusado: destinatário fora da lista de piloto')
              conector.set('ultimo_erro_em', new Date().toISOString())
              try {
                $app.save(conector)
              } catch (_) {}
            }
            $app.logger().warn('piloto: toque recusado', 'canal', canalDoToque, 'motivo', motivo)

            return e.json(200, {
              estado: 'cancelado_piloto',
              motivo_codigo: motivo,
              enviado: false,
              detalhe:
                'Modo piloto: destinatário fora da lista autorizada. O envio foi recusado e a ' +
                'recusa ficou registrada no conector.',
            })
          }
        }
      } catch (errPiloto) {
        // Fail-safe: erro ao avaliar o piloto NÃO deixa passar.
        toque.set('estado', 'cancelado')
        toque.set('motivo_codigo', 'piloto_indeterminado')
        toque.set('motivo', 'Não foi possível avaliar o piloto: envio recusado por segurança.')
        try {
          $app.save(toque)
        } catch (_) {}
        try {
          reserva.set('ativa', false)
          reserva.set('estado', 'cancelada')
          reserva.set('motivo_codigo', 'piloto_indeterminado')
          $app.save(reserva)
        } catch (_) {}
        return e.json(200, {
          estado: 'cancelado_piloto',
          motivo_codigo: 'piloto_indeterminado',
          enviado: false,
          detalhe: 'Avaliação do piloto falhou: por segurança o envio não foi confirmado.',
        })
      }
    }

    // ---- CONFIRMAÇÃO (simulada) ----
    const correlationId =
      String(body.correlationId || '') ||
      'sim-' + Date.now() + '-' + Math.floor(Math.random() * 100000)

    try {
      toque.set('estado', 'confirmado')
      toque.set('motivo_codigo', 'confirmado_simulado')
      toque.set('motivo', 'Despacho simulado confirmado')
      toque.set('primeira_abordagem', true) // SÓ aqui
      toque.set('correlation_id', correlationId)
      toque.set('confirmado_em', new Date().toISOString())
      $app.save(toque)

      reserva.set('ativa', false)
      reserva.set('estado', 'confirmada')
      reserva.set('motivo_codigo', 'despacho_confirmado')
      $app.save(reserva)

      try {
        const colD = $app.findCollectionByNameOrId('teste_despachos')
        const d = new Record(colD)
        d.set('correlation_id', correlationId)
        d.set('rota', '/backend/v1/fila/confirmar')
        d.set('tipo', 'canal_simulado')
        d.set('tentativas', 1)
        $app.save(d)
      } catch (_) {}

      return e.json(200, {
        estado: 'confirmado',
        enviado: true,
        simulado: true,
        primeiraAbordagem: true,
        correlationId: correlationId,
        detalhe:
          'Despacho SIMULADO confirmado. Nenhum envio real ocorreu; a primeira abordagem foi ' +
          'registrada como fato de TESTE.',
      })
    } catch (err) {
      $app.logger().error('falha ao confirmar', 'err', String(err))
      return e.internalServerError('Não foi possível confirmar o toque')
    }
  },
  $apis.requireAuth(),
)

// ------------------------------------------------------------------ cancelar
routerAdd(
  'POST',
  '/backend/v1/fila/cancelar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação obrigatória')
    const body = e.requestInfo().body || {}
    const toqueId = String(body.toqueId || '').trim()
    const motivo = String(body.motivo || '').trim()
    if (!toqueId) return e.badRequestError('toqueId é obrigatório')
    if (!motivo) return e.badRequestError('motivo é obrigatório')

    let toque
    try {
      toque = $app.findRecordById('toques', toqueId)
    } catch (_) {
      return e.notFoundError('Toque não encontrado')
    }
    if (String(toque.getString('estado')) === 'confirmado') {
      return e.json(200, {
        estado: 'confirmado',
        motivo_codigo: 'nao_cancela_confirmado',
        detalhe: 'Toque já confirmado não pode ser cancelado — o histórico é preservado.',
      })
    }

    try {
      toque.set('estado', 'cancelado')
      toque.set('motivo_codigo', 'cancelado_manual')
      toque.set('motivo', motivo)
      $app.save(toque)

      if (body.reservaId) {
        try {
          const r = $app.findRecordById('reservas', String(body.reservaId))
          r.set('ativa', false)
          r.set('estado', 'cancelada')
          r.set('motivo_codigo', 'cancelada_manual')
          $app.save(r)
        } catch (_) {}
      }
    } catch (err) {
      return e.internalServerError('Não foi possível cancelar o toque')
    }

    return e.json(200, {
      estado: 'cancelado',
      toqueId: toque.id,
      detalhe: 'Toque cancelado. A reserva foi liberada.',
    })
  },
  $apis.requireAuth(),
)

// ------------------------------------------------------------------ limpar slots (só teste)
// Slots do dia são consumidos de verdade e não podem ser apagados pela API (deleteRule null).
// Sem isto, uma rodada anterior esgota o limite para as próximas. Só em ambiente de teste.
routerAdd(
  'POST',
  '/backend/v1/fila/limpar-slots',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação obrigatória')
    const papel = e.auth.getString('role')
    if (papel !== 'admin') return e.forbiddenError('Apenas admin limpa slots de teste')

    const body = e.requestInfo().body || {}
    const dia = String(body.dia || new Date().toISOString().substring(0, 10))
    const escopo = String(body.escopo || '')

    let removidos = 0
    try {
      const filtro = escopo ? 'dia = {:d} && escopo = {:e}' : 'dia = {:d}'
      const params = escopo ? { d: dia, e: escopo } : { d: dia }
      const lista = $app.findRecordsByFilter('limites_consumo', filtro, '', 5000, 0, params)
      for (let i = 0; i < lista.length; i++) {
        $app.delete(lista[i])
        removidos++
      }
    } catch (err) {
      return e.internalServerError('Falha ao limpar slots: ' + String(err))
    }

    return e.json(200, { removidos: removidos, dia: dia, escopo: escopo || 'todos' })
  },
  $apis.requireAuth(),
)

// ------------------------------------------------------------------ lista
routerAdd(
  'GET',
  '/backend/v1/fila/lista',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação obrigatória')
    const estado = String(e.requestInfo().query.estado || '').trim()

    let registros = []
    try {
      registros = estado
        ? $app.findRecordsByFilter('toques', 'estado = {:e}', '-created', 100, 0, { e: estado })
        : $app.findRecordsByFilter('toques', '', '-created', 100, 0, {})
    } catch (_) {}

    const itens = []
    for (let i = 0; i < registros.length; i++) {
      const t = registros[i]
      itens.push({
        id: t.id,
        numero: Number(t.get('numero_toque') || 0),
        canal: String(t.getString('canal') || ''),
        estado: String(t.getString('estado') || ''),
        motivo_codigo: String(t.getString('motivo_codigo') || ''),
        agendado_para: String(t.getString('agendado_para') || ''),
        primeira_abordagem: t.getBool('primeira_abordagem'),
        modo: String(t.getString('modo') || ''),
      })
    }

    return e.json(200, { total: itens.length, itens: itens })
  },
  $apis.requireAuth(),
)
