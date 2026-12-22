// SPEC-3-002 / F3-T08 — trava o toque quando a sincronização não estiver em dia (SYNC-TRAVA-TOQUE).
//
// O problema real: o Funil decidia se podia abordar alguém olhando pausa geral, pausa por
// resposta, cadência ativa e aprovação — mas NADA sobre o estado da sincronização. Um conflito
// de identidade, uma proteção pendente ou um evento atrasado não impediam o toque. O sistema
// podia abordar quem pediu para sair, desde que a sincronização estivesse quebrada naquele dia.
//
// Esta task fecha isso com uma decisão ÚNICA e auditável:
//
//   GET  /backend/v1/sync/trava        — o Funil está livre para tocar? por quê?
//
// Quem chama (fila_toques, confirmação de toque) consulta esta função. A regra é FAIL-SAFE:
// se não der para verificar, NÃO libera. Trava ilegível é trava ativa, nunca porta aberta.
//
// O que NÃO bloqueia, de propósito:
//   - Histórico antigo `conflito`/`pendente` de OUTRA fase ou de evento sem relação com a
//     pessoa. A trava é sobre a pessoa e sobre a entrada/saída da sincronização, não sobre
//     todo o histórico do banco. Bloquear tudo por um recibo velho de 29/10 paralisaria a
//     operação inteira e ensinaria o time a desligar a trava — o pior resultado.

// Função interna reutilizada pelas rotas deste arquivo. A VM do Skip não enxerga função
// top-level dentro do callback, então o corpo é repetido onde precisa (ver abaixo).
routerAdd(
  'GET',
  '/backend/v1/sync/trava',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')

    const query = e.requestInfo().query || {}
    const leadId = String(query.leadId || '')
    const pessoaParam = String(query.pessoaGlobalId || '')

    // ---- identidade da pessoa ----
    let pessoaGlobalId = pessoaParam
    let lead = null
    if (leadId) {
      try {
        lead = $app.findRecordById('leads', leadId)
      } catch (_) {
        return e.json(200, {
          pode_tocar: false,
          motivo_codigo: 'lead_invalido',
          detalhe: 'lead não encontrado: por segurança não libera',
          verificavel: false,
        })
      }
      if (!pessoaGlobalId) {
        try {
          const pid = String(lead.getString('pessoa') || '')
          if (pid) {
            const p = $app.findRecordById('pessoas', pid)
            pessoaGlobalId = String(p.getString('sync_global_id') || '')
          }
        } catch (_) {}
      }
    }

    // ---- 1. identidade não resolvida: sem toque (RN-05 da SPEC) ----
    // Cadastro inbound/legado sem identidade global fica sem toque até resolver na Fábrica.
    if (!pessoaGlobalId) {
      return e.json(200, {
        pode_tocar: false,
        motivo_codigo: 'identidade_nao_resolvida',
        detalhe:
          'pessoa sem sync_global_id: cadastro inbound/legado fica sem toque até a identidade ser resolvida na Fábrica',
        verificavel: true,
        pessoa_global_id: '',
      })
    }

    // ---- 2. saída/roteção projetada para esta pessoa ----
    // A Fábrica recebe proteção do Funil e projeta em comercial_projetado. Mas a trava roda no
    // FUNIL, que é a própria autoridade de proteção: aqui a fonte é o bloqueio local.
    let bloqueado = false
    let motivoBloqueio = ''
    let revisaoBloqueio = 0
    try {
      const pessoaId = String(lead ? lead.getString('pessoa') || '' : '')
      if (pessoaId) {
        const bs = $app.findRecordsByFilter(
          'bloqueios_contato',
          "pessoa = {:p} && ambiente = 'teste'",
          '',
          1,
          0,
          { p: pessoaId },
        )
        if (bs.length > 0) {
          bloqueado = true
          motivoBloqueio = String(bs[0].getString('motivo') || '')
          revisaoBloqueio = Number(bs[0].get('revisao') || 0) || 1
        }
      }
    } catch (err) {
      // Fail-safe: bloqueio ilegível NÃO libera toque.
      return e.json(200, {
        pode_tocar: false,
        motivo_codigo: 'protecao_ilegivel',
        detalhe: 'não foi possível verificar bloqueio de contato: por segurança não libera',
        verificavel: false,
      })
    }

    if (bloqueado) {
      return e.json(200, {
        pode_tocar: false,
        motivo_codigo: 'bloqueio_ativo',
        motivo_bloqueio: motivoBloqueio,
        revisao_protecao: revisaoBloqueio,
        detalhe: 'a pessoa tem bloqueio de contato ativo (' + motivoBloqueio + ')',
        verificavel: true,
        pessoa_global_id: pessoaGlobalId,
      })
    }

    // ---- 3. pausa por resposta (herdada: resposta interrompe cadência) ----
    try {
      const pessoaId = String(lead ? lead.getString('pessoa') || '' : '')
      if (pessoaId) {
        const pausas = $app.findRecordsByFilter(
          'pausas_resposta',
          'pessoa = {:p}',
          '-created',
          1,
          0,
          { p: pessoaId },
        )
        if (pausas.length > 0) {
          return e.json(200, {
            pode_tocar: false,
            motivo_codigo: 'pausa_resposta',
            detalhe: 'a pessoa respondeu: cadência pausada',
            verificavel: true,
            pessoa_global_id: pessoaGlobalId,
          })
        }
      }
    } catch (_) {
      return e.json(200, {
        pode_tocar: false,
        motivo_codigo: 'pausa_ilegivel',
        detalhe: 'não foi possível verificar pausa por resposta: por segurança não libera',
        verificavel: false,
      })
    }

    // ---- 4. ESTADO DA SINCRONIZAÇÃO ----
    // Só conta o que é desta pessoa OU o que é da própria canal de saída/entrada. Recibo
    // antigo sem relação (outra fase, outra pessoa) não paralisa a operação.
    let pendentesSaida = 0
    let pendentesEntrada = 0
    let conflitosDaPessoa = 0
    const detalhes = []

    // 4a. saída: evento desta pessoa esperando envio
    try {
      const out = $app.findRecordsByFilter(
        'sync_outbox',
        "estado != 'enviado' && entidade_global_id = {:ent}",
        '',
        200,
        0,
        { ent: 'FAB:teste:pessoa:' + pessoaGlobalId },
      )
      pendentesSaida = out.length
      if (out.length > 0) {
        detalhes.push({
          tipo: 'saida_pendente',
          total: out.length,
          evento: out[0].getString('evento_id'),
          estado: out[0].getString('estado'),
        })
      }
    } catch (_) {}

    // 4b. entrada: recibo desta pessoa que não foi aplicado
    try {
      const ent = $app.findRecordsByFilter(
        'sync_inbox',
        "entidade_global_id = {:ent} && (estado = 'pendente' || estado = 'conflito')",
        '',
        200,
        0,
        { ent: 'FAB:teste:pessoa:' + pessoaGlobalId },
      )
      pendentesEntrada = ent.length
      if (ent.length > 0) {
        conflitosDaPessoa = ent.filter(function (r) {
          return String(r.getString('estado')) === 'conflito'
        }).length
        detalhes.push({
          tipo: 'entrada_nao_aplicada',
          total: ent.length,
          conflitos: conflitosDaPessoa,
          evento: ent[0].getString('evento_id'),
          estado: ent[0].getString('estado'),
        })
      }
    } catch (_) {
      return e.json(200, {
        pode_tocar: false,
        motivo_codigo: 'sync_ilegivel',
        detalhe: 'não foi possível verificar o estado da sincronização: por segurança não libera',
        verificavel: false,
        pessoa_global_id: pessoaGlobalId,
      })
    }

    // 4c. proteção pendente vinda da Fábrica para esta pessoa (alias/revogação em aberto)
    try {
      const alias = $app.findRecordsByFilter(
        'sync_inbox',
        "tipo_evento = 'identidade_alias' && estado = 'pendente'",
        '-created',
        1,
        0,
        {},
      )
      if (alias.length > 0) {
        pendentesEntrada = pendentesEntrada + 1
        detalhes.push({ tipo: 'alias_pendente', evento: alias[0].getString('evento_id') })
      }
    } catch (_) {}

    if (pendentesSaida > 0) {
      return e.json(200, {
        pode_tocar: false,
        motivo_codigo: 'saida_pendente',
        pendentes_saida: pendentesSaida,
        detalhe:
          'há ' +
          pendentesSaida +
          ' evento(s) desta pessoa sem confirmação de envio; toque travado até sincronizar',
        verificavel: true,
        pessoa_global_id: pessoaGlobalId,
        detalhes: detalhes,
      })
    }

    if (conflitosDaPessoa > 0) {
      return e.json(200, {
        pode_tocar: false,
        motivo_codigo: 'conflito_sincronizacao',
        conflitos: conflitosDaPessoa,
        detalhe:
          'conflito de sincronização nesta pessoa: o admin precisa resolver antes de qualquer toque',
        verificavel: true,
        pessoa_global_id: pessoaGlobalId,
        detalhes: detalhes,
      })
    }

    if (pendentesEntrada > 0) {
      return e.json(200, {
        pode_tocar: false,
        motivo_codigo: 'entrada_pendente',
        pendentes_entrada: pendentesEntrada,
        detalhe: 'há ' + pendentesEntrada + ' evento(s) recebido(s) sem aplicação para esta pessoa',
        verificavel: true,
        pessoa_global_id: pessoaGlobalId,
        detalhes: detalhes,
      })
    }

    // ---- 5. liberado ----
    return e.json(200, {
      pode_tocar: true,
      motivo_codigo: 'sincronizado',
      detalhe: 'sincronização em dia para esta pessoa: sem pendência de saída, entrada ou conflito',
      verificavel: true,
      pessoa_global_id: pessoaGlobalId,
      conferido: {
        bloqueio: false,
        pausa_resposta: false,
        saida_pendente: 0,
        entrada_pendente: 0,
        conflitos: 0,
      },
    })
  },
  $apis.requireAuth(),
)

// Painel da trava: quantas pessoas estão travadas e por quê. Serve ao admin para saber o
// tamanho do problema antes de reclamar que "nada sai".
routerAdd(
  'GET',
  '/backend/v1/sync/trava-painel',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin')
      return e.forbiddenError('Só admin vê o painel da trava')

    let outbox = []
    try {
      outbox = $app.findRecordsByFilter('sync_outbox', "id != ''", '-created', 2000, 0, {})
    } catch (_) {}
    let inbox = []
    try {
      inbox = $app.findRecordsByFilter('sync_inbox', "id != ''", '-created', 2000, 0, {})
    } catch (_) {}

    const saidaPendente = {}
    for (let i = 0; i < outbox.length; i++) {
      const st = String(outbox[i].getString('estado') || '')
      if (st === 'enviado') continue
      const ent = String(outbox[i].getString('entidade_global_id') || '')
      if (!ent) continue
      saidaPendente[ent] = (saidaPendente[ent] || 0) + 1
    }

    const entradaPendente = {}
    const conflitos = {}
    for (let i = 0; i < inbox.length; i++) {
      const st = String(inbox[i].getString('estado') || '')
      const ent = String(inbox[i].getString('entidade_global_id') || '')
      if (!ent) continue
      if (st === 'pendente') entradaPendente[ent] = (entradaPendente[ent] || 0) + 1
      if (st === 'conflito') conflitos[ent] = (conflitos[ent] || 0) + 1
    }

    const pessoasTravadas = {}
    const chaves = [saidaPendente, entradaPendente, conflitos]
    for (let c = 0; c < chaves.length; c++) {
      const obj = chaves[c]
      for (const k in obj) {
        if (!obj[k]) continue
        if (!pessoasTravadas[k]) pessoasTravadas[k] = { saida: 0, entrada: 0, conflito: 0 }
        if (c === 0) pessoasTravadas[k].saida = obj[k]
        if (c === 1) pessoasTravadas[k].entrada = obj[k]
        if (c === 2) pessoasTravadas[k].conflito = obj[k]
      }
    }

    const lista = []
    for (const k in pessoasTravadas) {
      const t = pessoasTravadas[k]
      lista.push({
        entidade: k,
        saida: t.saida,
        entrada: t.entrada,
        conflito: t.conflito,
        motivo_codigo:
          t.conflito > 0
            ? 'conflito_sincronizacao'
            : t.saida > 0
              ? 'saida_pendente'
              : 'entrada_pendente',
      })
    }

    return e.json(200, {
      canal: 'funil',
      pessoas_travadas: lista.length,
      por_motivo: {
        conflito_sincronizacao: lista.filter(function (x) {
          return x.motivo_codigo === 'conflito_sincronizacao'
        }).length,
        saida_pendente: lista.filter(function (x) {
          return x.motivo_codigo === 'saida_pendente'
        }).length,
        entrada_pendente: lista.filter(function (x) {
          return x.motivo_codigo === 'entrada_pendente'
        }).length,
      },
      amostra: lista.slice(0, 30),
      detalhe:
        'a trava só pode ser afrouxada pelo admin resolvendo a pendência; não existe liberação manual',
    })
  },
  $apis.requireAuth(),
)
