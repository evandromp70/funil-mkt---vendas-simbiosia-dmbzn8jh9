// SPEC-3-003 / F3-T11 — saúde dos canais e pausa na falha (SAUDE-PAUSA).
//
// O que falta: um canal pode estar quebrado — chave revogada, cota estourada, fornecedor com
// restrição — e o sistema continua tentando. Cada tentativa custa dinheiro, queima reputação
// e, no caso de e-mail, aquece o domínio na direção errada.
//
// Esta task entrega:
//   POST /backend/v1/saude/registrar   — o adaptador informa sucesso/erro/cota/restrição
//   POST /backend/v1/saude/avaliar     — aplica as regras de pausa e retomada
//   GET  /backend/v1/saude/painel      — estado de todos os canais
//
// Regra (RN-04): 3 erros SEGUIDOS, cota estourada ou restrição de canal → pausa com motivo,
// e nada é reenviado. Sucesso zera a contagem. Pausa não se desfaz sozinha: quem retoma é o
// admin (F3-T09 já tem a rota), porque retomada automática em canal quebrado é loop de dano.
//
// Toda a lógica é INLINE no callback (VM própria do Skip: declaração de topo não é visível).

// ---------- REGISTRAR RESULTADO ----------
routerAdd(
  'POST',
  '/backend/v1/saude/registrar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')

    const body = e.requestInfo().body || {}
    const slug = String(body.slug || '')
    const resultado = String(body.resultado || '') // sucesso | erro | cota | restricao | timeout | credencial_invalida
    const detalhe = String(body.detalhe || '').substring(0, 180)
    const ambiente = String(body.ambiente || 'teste')
    const custoCentavos = Math.max(0, Math.floor(Number(body.custo_centavos) || 0))

    if (!slug) return e.badRequestError('slug é obrigatório')
    const validos = ['sucesso', 'erro', 'cota', 'restricao', 'timeout', 'credencial_invalida']
    if (validos.indexOf(resultado) === -1)
      return e.badRequestError('resultado inválido: use ' + validos.join(', '))

    let con
    try {
      const cs = $app.findRecordsByFilter(
        'conectores',
        'slug = {:s} && ambiente = {:a}',
        '',
        1,
        0,
        { s: slug, a: ambiente },
      )
      if (cs.length === 0) return e.notFoundError('Conector não encontrado: ' + slug)
      con = cs[0]
    } catch (err) {
      return e.internalServerError('Falha ao ler conector: ' + String(err).substring(0, 140))
    }

    const agora = new Date().toISOString()

    if (resultado === 'sucesso') {
      con.set('erros_seguidos', 0)
      con.set('ultimo_sucesso_em', agora)
      con.set('ultimo_erro', '')
      con.set('ultimo_erro_em', '')
      let custoNovo = Number(con.get('custo_centavos') || 0)
      if (custoCentavos > 0) {
        custoNovo = custoNovo + custoCentavos
        con.set('custo_centavos', custoNovo)
      }

      // O TETO É VERIFICADO NO SUCESSO TAMBÉM. É o sucesso que gasta dinheiro: checar só na
      // falha deixaria o canal furar o teto enquanto tudo desse certo, que é o caso comum.
      const tetoOk = Number(con.get('teto_centavos') || 0)
      let pausouOk = false
      let motivoOk = ''
      if (tetoOk > 0 && custoNovo >= tetoOk) {
        pausouOk = true
        motivoOk = 'teto de custo atingido (' + custoNovo + ' >= ' + tetoOk + ' centavos)'
        con.set('situacao', 'pausado')
        con.set('pausa_motivo', motivoOk)
        con.set('pausa_em', agora)
      }

      try {
        $app.save(con)
      } catch (err) {
        return e.internalServerError('Falha ao salvar: ' + String(err).substring(0, 140))
      }
      if (pausouOk) {
        $app.logger().warn('saude: conector pausado por teto', 'slug', slug, 'motivo', motivoOk)
      }
      return e.json(200, {
        slug: slug,
        resultado: 'sucesso',
        erros_seguidos: 0,
        pausou: pausouOk,
        motivo_pausa: motivoOk || null,
        custo_centavos: custoNovo,
        teto_centavos: tetoOk,
        situacao: con.getString('situacao'),
        proximo_passo: pausouOk
          ? 'teto atingido: nada é reenviado até o admin aumentar o teto ou retomar'
          : null,
      })
    }

    // ---- falha: acumula e decide ----
    const erros = Number(con.get('erros_seguidos') || 0) + 1
    con.set('erros_seguidos', erros)
    con.set('ultimo_erro', resultado + (detalhe ? ': ' + detalhe : ''))
    con.set('ultimo_erro_em', agora)
    if (custoCentavos > 0) {
      con.set('custo_centavos', Number(con.get('custo_centavos') || 0) + custoCentavos)
    }

    // Pausa imediata: cota, restrição de canal e credencial inválida não esperam 3 erros.
    // Repetir uma cota estourada é pagar para receber a mesma recusa.
    const pausaImmediata =
      resultado === 'cota' || resultado === 'restricao' || resultado === 'credencial_invalida'

    let pausou = false
    let motivoPausa = ''
    if (pausaImmediata) {
      pausou = true
      motivoPausa =
        resultado === 'cota'
          ? 'cota do fornecedor estourada'
          : resultado === 'restricao'
            ? 'restrição de canal aplicada pelo fornecedor'
            : 'credencial inválida ou revogada'
      if (detalhe) motivoPausa = motivoPausa + ': ' + detalhe
    } else if (erros >= 3) {
      pausou = true
      motivoPausa = erros + ' erros seguidos' + (detalhe ? ': ' + detalhe : '')
    }

    if (pausou) {
      con.set('situacao', 'pausado')
      con.set('pausa_motivo', motivoPausa.substring(0, 200))
      con.set('pausa_em', agora)
    }

    // Teto de custo também pausa (RN-03)
    const teto = Number(con.get('teto_centavos') || 0)
    const custo = Number(con.get('custo_centavos') || 0)
    if (!pausou && teto > 0 && custo >= teto) {
      pausou = true
      motivoPausa = 'teto de custo atingido (' + custo + ' >= ' + teto + ' centavos)'
      con.set('situacao', 'pausado')
      con.set('pausa_motivo', motivoPausa)
      con.set('pausa_em', agora)
    }

    try {
      $app.save(con)
    } catch (err) {
      return e.internalServerError('Falha ao salvar: ' + String(err).substring(0, 140))
    }

    if (pausou) {
      $app.logger().warn('saude: conector pausado', 'slug', slug, 'motivo', motivoPausa)
    }

    return e.json(200, {
      slug: slug,
      resultado: resultado,
      erros_seguidos: erros,
      pausou: pausou,
      motivo_pausa: motivoPausa || null,
      situacao: con.getString('situacao'),
      custo_centavos: custo,
      teto_centavos: teto,
      proximo_passo: pausou
        ? 'nada é reenviado até o admin retomar em POST /backend/v1/conectores/pausar'
        : null,
    })
  },
  $apis.requireAuth(),
)

// ---------- AVALIAR TODOS ----------
// Varre os conectores e aplica o que dá para decidir pelo estado atual: teto estourado,
// credencial que sumiu do cofre. É o que fecha o buraco de "alguém revogou a chave no Skip
// e ninguém avisou o sistema".
routerAdd(
  'POST',
  '/backend/v1/saude/avaliar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin avalia')

    const body = e.requestInfo().body || {}
    const ambiente = String(body.ambiente || 'teste')

    let regs = []
    try {
      regs = $app.findRecordsByFilter('conectores', 'ambiente = {:a}', 'nome', 200, 0, {
        a: ambiente,
      })
    } catch (_) {}

    const acoes = []
    for (let i = 0; i < regs.length; i++) {
      const con = regs[i]
      const slug = String(con.getString('slug') || '')
      const situacao = String(con.getString('situacao') || '')
      const nomeChave = String(con.getString('segredo_chave') || '')

      let temChave = false
      try {
        temChave = nomeChave ? String($secrets.get(nomeChave) || '').length > 0 : false
      } catch (_) {}

      const teto = Number(con.get('teto_centavos') || 0)
      const custo = Number(con.get('custo_centavos') || 0)

      // credencial sumiu do cofre: não pode continuar ativo
      if (!temChave && situacao === 'ativo') {
        con.set('situacao', 'aguardando_chave')
        con.set('pausa_motivo', 'credencial ausente no cofre')
        con.set('pausa_em', new Date().toISOString())
        try {
          $app.save(con)
          acoes.push({
            slug: slug,
            de: situacao,
            para: 'aguardando_chave',
            motivo: 'credencial_ausente',
          })
        } catch (_) {}
        continue
      }

      // teto estourado
      if (teto > 0 && custo >= teto && situacao !== 'pausado') {
        con.set('situacao', 'pausado')
        con.set('pausa_motivo', 'teto de custo atingido (' + custo + ' >= ' + teto + ' centavos)')
        con.set('pausa_em', new Date().toISOString())
        try {
          $app.save(con)
          acoes.push({ slug: slug, de: situacao, para: 'pausado', motivo: 'teto_atingido' })
        } catch (_) {}
        continue
      }
    }

    return e.json(200, {
      ambiente: ambiente,
      analisados: regs.length,
      acoes: acoes,
      total_acoes: acoes.length,
    })
  },
  $apis.requireAuth(),
)

// ---------- PAINEL ----------
routerAdd(
  'GET',
  '/backend/v1/saude/painel',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin vê a saúde')

    const query = e.requestInfo().query || {}
    const ambiente = String(query.ambiente || 'teste')

    let regs = []
    try {
      regs = $app.findRecordsByFilter('conectores', 'ambiente = {:a}', 'nome', 200, 0, {
        a: ambiente,
      })
    } catch (_) {}

    const canais = []
    let pausados = 0
    let aguardando = 0
    let ativos = 0
    let custoTotal = 0
    let tetoTotal = 0

    for (let i = 0; i < regs.length; i++) {
      const con = regs[i]
      const situacao = String(con.getString('situacao') || '')
      if (situacao === 'pausado') pausados++
      else if (situacao === 'aguardando_chave') aguardando++
      else ativos++

      const custo = Number(con.get('custo_centavos') || 0)
      const teto = Number(con.get('teto_centavos') || 0)
      custoTotal += custo
      tetoTotal += teto

      canais.push({
        slug: con.getString('slug'),
        nome: con.getString('nome'),
        modo: con.getString('modo'),
        situacao: situacao,
        pausa_motivo: con.getString('pausa_motivo'),
        pausa_em: con.getString('pausa_em'),
        erros_seguidos: Number(con.get('erros_seguidos') || 0),
        ultimo_sucesso_em: con.getString('ultimo_sucesso_em'),
        ultimo_erro: String(con.getString('ultimo_erro') || '').substring(0, 120),
        ultimo_erro_em: con.getString('ultimo_erro_em'),
        custo_centavos: custo,
        teto_centavos: teto,
        // "pode enviar agora?" — a pergunta que o operador faz de verdade
        pode_enviar: situacao === 'ativo' && String(con.getString('modo')) === 'piloto',
      })
    }

    return e.json(200, {
      ambiente: ambiente,
      resumo: {
        total: regs.length,
        ativos: ativos,
        pausados: pausados,
        aguardando_chave: aguardando,
        custo_total_centavos: custoTotal,
        teto_total_centavos: tetoTotal,
        // mercado desligado é o estado correto da fase 3
        envio_real_liberado: canais.filter(function (c) {
          return c.pode_enviar
        }).length,
      },
      canais: canais,
    })
  },
  $apis.requireAuth(),
)
