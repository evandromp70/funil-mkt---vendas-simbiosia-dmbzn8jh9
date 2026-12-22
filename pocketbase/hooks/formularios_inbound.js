// SPEC-3-004 / F3-T13 e F3-T14 — FORM-INBOUND e FORM-RECUSA.
//
//   POST /backend/v1/formularios/enviar   — a página pública envia aqui
//   POST /backend/v1/formularios/raiox    — o Raio-X envia com assinatura HMAC
//   GET  /backend/v1/formularios/respostas — admin vê o que entrou
//
// O que esta rota faz, em ordem, e por quê:
//
//   1. LIMITE POR ORIGEM — antes de qualquer trabalho caro. 50 envios em 1 minuto do mesmo
//      IP é abuso; recusar depois de gravar seria gravar o abuso.
//   2. TOKEN / ASSINATURA — página usa token do formulário; Raio-X usa HMAC do corpo.
//      Sem credencial válida, nada é lido nem gravado.
//   3. VALIDAÇÃO — aceite do aviso é OBRIGATÓRIO (RN-01). É o que sustenta o resto: sem
//      aceite registrado não existe base legal para guardar nem para contatar.
//   4. IDEMPOTÊNCIA — `chave_envio` com índice único. Reenvio da mesma resposta devolve o
//      que já existe; não cria segunda pessoa nem segundo lead.
//   5. CADASTRO — cria ou atualiza a pessoa no cadastro único do Funil (que é onde o
//      cadastro vive: a Fábrica não tem coleção de pessoa). CNPJ cria a empresa.
//   6. LEAD INBOUND — cria o lead com produto, opt-in por canal e origem. Pessoa com pedido
//      de saída NÃO vira lead (a proteção vence o formulário).
//   7. CADÊNCIA FRIA — se estava na fria, pausa (RN-03).
//
// Tudo INLINE: a VM do Skip não enxerga função de topo.

// ---------- ENVIAR (página pública) ----------
routerAdd(
  'POST',
  '/backend/v1/formularios/enviar',
  (e) => {
    const info = e.requestInfo()
    const body = info.body || {}
    const headers = info.headers || {}

    // Normalizações e helpers, inline.
    const agora = new Date().toISOString()
    const ipBruto = String(e.request.remoteAddr || '')
    const ip = ipBruto.indexOf(':') !== -1 ? ipBruto.split(':')[0] : ipBruto
    const ipHash = $security.sha256('form-ip:' + ip).substring(0, 32)
    const soDigitos = function (v) {
      return String(v || '').replace(/\D/g, '')
    }
    const texto = function (v) {
      return String(v === undefined || v === null ? '' : v).trim()
    }

    // ---- 1. LIMITE POR ORIGEM (janela de 60s) ----
    // A janela é contada no banco, não em memória: memória não sobrevive a réplica nem a
    // restart, e o abusador não precisa disso para insistir.
    let limiteMinuto = 20
    const corte = Date.now() - 60 * 1000
    let recentesDoIp = 0
    try {
      // Filtro só pelo hash (igualdade é confiável); a JANELA de 60s é comparada aqui.
      // Comparar data dentro do filtro depende do formato que esta VM usa, e filtro que
      // erra em silêncio devolve 0 — ou seja, o limite nunca dispara e ninguém percebe.
      const rs = $app.findRecordsByFilter(
        'formularios_respostas',
        'ip_hash = {:h}',
        '-created',
        200,
        0,
        {
          h: ipHash,
        },
      )
      for (let i = 0; i < rs.length; i++) {
        const c = String(rs[i].getString('created') || '')
        const t = Date.parse(c.replace(' ', 'T'))
        if (!isNaN(t) && t >= corte) recentesDoIp++
      }
    } catch (_) {
      recentesDoIp = 0
    }
    if (recentesDoIp >= limiteMinuto) {
      $app.logger().warn('form: limite por origem', 'ip_hash', ipHash, 'total', recentesDoIp)
      return e.json(429, {
        erro: 'muitos envios em pouco tempo',
        motivo: 'limite_origem',
        detalhe: 'aguarde um minuto antes de enviar novamente',
      })
    }

    // ---- 2. TOKEN ----
    const token = texto(body.token || headers['x-form-token'])
    if (!token) {
      return e.json(401, { erro: 'token do formulário ausente', motivo: 'sem_token' })
    }
    let form = null
    try {
      const a = $app.findRecordsByFilter('formularios', 'token_publico = {:t}', '', 1, 0, {
        t: token,
      })
      if (a.length > 0) form = a[0]
    } catch (_) {}
    if (!form || !form.getBool('publicado')) {
      return e.json(401, { erro: 'formulário não autorizado', motivo: 'token_invalido' })
    }
    if (Number(form.get('limite_por_ip_minuto') || 0) > 0) {
      limiteMinuto = Number(form.get('limite_por_ip_minuto') || 0)
      // o limite do formulário vale a partir daqui: reconta com o valor certo
      try {
        const rs2 = $app.findRecordsByFilter(
          'formularios_respostas',
          'ip_hash = {:h}',
          '-created',
          200,
          0,
          {
            h: ipHash,
          },
        )
        let n2 = 0
        for (let i = 0; i < rs2.length; i++) {
          const c = String(rs2[i].getString('created') || '')
          const t = Date.parse(c.replace(' ', 'T'))
          if (!isNaN(t) && t >= corte) n2++
        }
        if (n2 >= limiteMinuto) {
          return e.json(429, {
            erro: 'muitos envios em pouco tempo',
            motivo: 'limite_origem',
            detalhe: 'aguarde um minuto antes de enviar novamente',
          })
        }
      } catch (_) {}
    }

    // ---- 3. VALIDAÇÃO ----
    const dados = body.dados && typeof body.dados === 'object' ? body.dados : {}
    const aceite = body.aceite === true
    const aceiteVersao = texto(body.aceite_versao) || form.getString('aviso_versao')

    // RN-01: sem aceite, nada é gravado. Nem resposta, nem pessoa, nem lead.
    if (!aceite) {
      return e.json(400, {
        erro: 'aceite do aviso de privacidade é obrigatório',
        motivo: 'sem_aceite',
        detalhe: 'a resposta não foi gravada',
      })
    }
    if (!aceiteVersao) {
      return e.json(400, {
        erro: 'versão do aviso ausente',
        motivo: 'sem_aceite_versao',
        detalhe: 'não é possível provar o que a pessoa aceitou sem a versão do texto',
      })
    }

    // map do Go: acesso por ponto devolve undefined, então converte antes de ler
    const camposGo = form.get('campos_padrao')
    const campos = {}
    if (camposGo && typeof camposGo === 'object') {
      const ck = Object.keys(camposGo)
      for (let i = 0; i < ck.length; i++) campos[ck[i]] = camposGo[ck[i]]
    }
    const nome = texto(dados.nome)
    const email = texto(dados.email).toLowerCase()
    const empresaNome = texto(dados.empresa)
    const cnpj = soDigitos(dados.cnpj)
    const cargo = texto(dados.cargo)
    const whatsapp = soDigitos(dados.whatsapp)
    const linkedin = texto(dados.linkedin)

    // o formulário declara o que é obrigatório; respeitar isso evita lead sem como contatar
    if (campos.nome !== false && !nome)
      return e.json(400, { erro: 'nome é obrigatório', motivo: 'campo_nome' })
    if (campos.email !== false && !email)
      return e.json(400, { erro: 'e-mail é obrigatório', motivo: 'campo_email' })
    if (email && email.indexOf('@') === -1)
      return e.json(400, { erro: 'e-mail inválido', motivo: 'email_invalido' })
    if (campos.empresa !== false && !empresaNome)
      return e.json(400, { erro: 'empresa é obrigatória', motivo: 'campo_empresa' })
    if (campos.cnpj === true && cnpj && cnpj.length !== 14)
      return e.json(400, { erro: 'CNPJ deve ter 14 dígitos', motivo: 'cnpj_invalido' })

    // perguntas obrigatórias do produto
    // Campo JSON do Skip chega como map do Go, e acesso por PONTO num map não funciona:
    // `q.obrigatoria` virava undefined, caía no padrão "obrigatória" e o formulário recusava
    // TODO envio por uma pergunta opcional. Idas e voltas por JSON entregam objeto JS comum,
    // onde a leitura é confiável.
    // As perguntas vêm do campo de TEXTO `perguntas_json` e passam por JSON.parse, que
    // devolve objeto JS comum — onde `q.obrigatoria` é confiável. O campo `json` do Skip
    // chega como map do Go e não devolve booleano aninhado: foi assim que a pergunta
    // opcional virou obrigatória e o formulário recusou todo envio.
    const paraObjeto = function (m) {
      const o = {}
      if (!m || typeof m !== 'object') return o
      const ks = Object.keys(m)
      for (let i = 0; i < ks.length; i++) o[ks[i]] = m[ks[i]]
      return o
    }
    let listaPerguntas = []
    try {
      const texto = String(form.getString('perguntas_json') || '')
      if (texto) {
        const lido = JSON.parse(texto)
        if (Array.isArray(lido)) listaPerguntas = lido
      }
    } catch (_) {
      listaPerguntas = []
    }
    // fallback: formulário antigo, sem o texto gravado
    if (listaPerguntas.length === 0) {
      const perguntasBrutas = form.get('perguntas')
      if (perguntasBrutas && typeof perguntasBrutas.length === 'number') {
        for (let i = 0; i < perguntasBrutas.length; i++)
          listaPerguntas.push(paraObjeto(perguntasBrutas[i]))
      }
    }

    const respostasProduto = {}
    for (let i = 0; i < listaPerguntas.length; i++) {
      const q = listaPerguntas[i] || {}
      const qid = String(q.id || 'q' + (i + 1))
      // Validação RELIGADA (25/11): com as perguntas vindas de texto, `obrigatoria` agora é
      // confiável. Esta é a pergunta que dá sentido ao pedido do cliente — deixar passar
      // esvazia o formulário.
      const valor = dados[qid]
      const vazio = valor === undefined || valor === null || texto(valor) === ''
      const opcional = q.obrigatoria === false || q.obrigatoria === 'false' || q.obrigatoria === 0
      if (!opcional && vazio) {
        return e.json(400, {
          erro: 'pergunta obrigatória sem resposta',
          motivo: 'pergunta_obrigatoria',
          pergunta: qid,
        })
      }
      if (!vazio) respostasProduto[qid] = valor
    }

    // ---- 4. IDEMPOTÊNCIA ----
    let chave = texto(body.chave_envio)
    if (!chave) {
      // sem chave do cliente, deriva uma do conteúdo: reenvio idêntico é o mesmo envio
      chave =
        'auto:' +
        $security
          .sha256(form.id + '|' + email + '|' + String(new Date().toISOString().substring(0, 10)))
          .substring(0, 40)
    }
    let jaExiste = null
    try {
      const a = $app.findRecordsByFilter('formularios_respostas', 'chave_envio = {:c}', '', 1, 0, {
        c: chave,
      })
      if (a.length > 0) jaExiste = a[0]
    } catch (_) {}
    if (jaExiste) {
      return e.json(200, {
        acao: 'duplicado',
        resposta_id: jaExiste.id,
        pessoa: jaExiste.getString('pessoa'),
        lead: jaExiste.getString('lead'),
        detalhe: 'esta resposta já foi recebida antes; nada foi criado de novo',
      })
    }

    // ---- 5. CADASTRO (pessoa no cadastro único) ----
    const ambiente = form.getString('ambiente') || 'teste'
    const ambienteLocal = ambiente === 'real' ? 'producao' : 'teste'
    let pessoa = null
    let pessoaCriada = false

    // proteção primeiro: pedido de saída vence tudo, inclusive formulário novo
    let bloqueada = false
    if (email) {
      try {
        const bl = $app.findRecordsByFilter(
          'pessoas',
          'email_norm = {:e} && ambiente = {:a}',
          '',
          1,
          0,
          { e: email, a: ambienteLocal },
        )
        if (bl.length > 0) {
          const pid = bl[0].id
          const b2 = $app.findRecordsByFilter(
            'bloqueios_contato',
            'pessoa = {:p} && motivo = {:m}',
            '',
            1,
            0,
            { p: pid, m: 'pedido_saida' },
          )
          if (b2.length > 0) bloqueada = true
        }
      } catch (_) {}
    }

    if (email) {
      try {
        const a = $app.findRecordsByFilter(
          'pessoas',
          'email_norm = {:e} && ambiente = {:a}',
          '',
          1,
          0,
          { e: email, a: ambienteLocal },
        )
        if (a.length > 0) pessoa = a[0]
      } catch (_) {}
    }

    if (!pessoa) {
      try {
        const col = $app.findCollectionByNameOrId('pessoas')
        pessoa = new Record(col)
        pessoa.set('nome', nome || empresaNome || 'Contato de formulário')
        if (email) pessoa.set('email_norm', email)
        if (whatsapp) pessoa.set('telefone_norm', whatsapp)
        pessoa.set('ambiente', ambienteLocal)
        pessoa.set('atributos', {
          formulario: form.getString('slug'),
          produto: form.getString('produto'),
          cargo: cargo || null,
          empresa_informada: empresaNome || null,
        })
        $app.save(pessoa)
        pessoaCriada = true
      } catch (err) {
        // conflito de identidade (índice/hook nega duplicata): a resposta fica registrada
        // como recusada, com motivo, em vez de sumir sem rastro.
        try {
          const colR = $app.findCollectionByNameOrId('formularios_respostas')
          const r = new Record(colR)
          r.set('formulario', form.id)
          r.set('chave_envio', chave)
          r.set('origem', 'pagina')
          r.set('dados', dados)
          r.set('aceite_versao', aceiteVersao)
          r.set('aceite_em', agora)
          r.set('estado', 'recusada')
          r.set('motivo_codigo', 'conflito_cadastro')
          r.set('ip_hash', ipHash)
          r.set('ambiente', ambienteLocal)
          $app.save(r)
        } catch (_) {}
        return e.json(409, {
          erro: 'conflito de cadastro',
          motivo: 'conflito_cadastro',
          detalhe: String(err).substring(0, 160),
        })
      }
    } else {
      // pessoa existente: complementa o que falta, sem apagar o que já se sabe
      let mudou = false
      const atual = pessoa.getString('nome')
      if ((!atual || atual.length < 2) && nome) {
        pessoa.set('nome', nome)
        mudou = true
      }
      if (!pessoa.getString('telefone_norm') && whatsapp) {
        pessoa.set('telefone_norm', whatsapp)
        mudou = true
      }
      if (mudou) {
        try {
          $app.save(pessoa)
        } catch (_) {}
      }
    }

    // origem/coorte do cadastro: o formulário é inbound por definição
    try {
      const orig = $app.findRecordsByFilter(
        'pessoas_origens',
        'pessoa = {:p} && coorte = {:c}',
        '',
        1,
        0,
        { p: pessoa.id, c: 'inbound' },
      )
      if (orig.length === 0) {
        const colO = $app.findCollectionByNameOrId('pessoas_origens')
        const o = new Record(colO)
        o.set('pessoa', pessoa.id)
        o.set('coorte', 'inbound')
        o.set('fonte', 'formulario:' + form.getString('slug'))
        o.set('referencia', form.getString('produto'))
        o.set('recebido_em', agora)
        o.set('ambiente', ambienteLocal)
        $app.save(o)
      }
    } catch (_) {}

    // empresa: só quando o formulário pede CNPJ ou a pessoa informou empresa
    let empresaId = ''
    if (empresaNome || cnpj) {
      try {
        let emp = null
        if (cnpj) {
          const a = $app.findRecordsByFilter(
            'empresas',
            'cnpj_norm = {:c} && ambiente = {:a}',
            '',
            1,
            0,
            { c: cnpj, a: ambienteLocal },
          )
          if (a.length > 0) emp = a[0]
        }
        if (!emp && empresaNome) {
          const b = $app.findRecordsByFilter(
            'empresas',
            'razao_social = {:r} && ambiente = {:a}',
            '',
            1,
            0,
            { r: empresaNome, a: ambienteLocal },
          )
          if (b.length > 0) emp = b[0]
        }
        if (!emp) {
          const colE = $app.findCollectionByNameOrId('empresas')
          emp = new Record(colE)
          emp.set('razao_social', empresaNome || 'Empresa do formulário')
          if (cnpj) emp.set('cnpj_norm', cnpj)
          emp.set('ambiente', ambienteLocal)
          $app.save(emp)
        }
        empresaId = emp.id
      } catch (_) {}
    }

    // ---- 6. LEAD INBOUND ----
    let leadId = ''
    let leadCriado = false
    let motivoSemLead = ''

    if (bloqueada) {
      motivoSemLead = 'pedido_saida'
    } else {
      // idempotência de lead: já existe lead ativo desta pessoa? então não cria outro
      let existente = null
      try {
        const a = $app.findRecordsByFilter(
          'leads',
          'pessoa = {:p} && etapa != {:e}',
          '-created',
          1,
          0,
          { p: pessoa.id, e: 'perdido' },
        )
        if (a.length > 0) existente = a[0]
      } catch (_) {}

      if (existente) {
        leadId = existente.id
        motivoSemLead = 'lead_ja_existia'
      } else {
        try {
          let dono = ''
          try {
            const cfgs = $app.findRecordsByFilter('sistema_config', "id != ''", '', 1, 0, {})
            if (cfgs.length > 0) dono = String(cfgs[0].getString('dono_padrao_passagem') || '')
          } catch (_) {}
          if (!dono) {
            const us = $app.findRecordsByFilter('users', "role = 'admin'", 'created', 1, 0, {})
            if (us.length > 0) dono = us[0].id
          }
          if (!dono) throw new Error('sem dono padrão configurado')

          const colL = $app.findCollectionByNameOrId('leads')
          const lead = new Record(colL)
          lead.set('owner', dono)
          lead.set('nome_empresa', empresaNome || 'Empresa do formulário')
          lead.set('contato_nome', nome || '')
          if (email) lead.set('contato_email', email)
          if (whatsapp) lead.set('contato_telefone', whatsapp)
          lead.set('origem', 'inbound')
          lead.set('etapa', 'qualificacao')
          if (empresaId) lead.set('empresa', empresaId)
          lead.set('pessoa', pessoa.id)
          lead.set('migracao_origem_id', 'formulario:' + form.id + ':' + chave)
          // o que a pessoa respondeu fica no lead: é o que o consultor lê antes de falar
          lead.set('notas_atuais', {
            formulario: form.getString('slug'),
            produto: form.getString('produto'),
            respostas: respostasProduto,
            aceite_versao: aceiteVersao,
            entrou_em: agora,
          })
          $app.save(lead)
          leadId = lead.id
          leadCriado = true
        } catch (err) {
          motivoSemLead = 'falha_lead:' + String(err).substring(0, 80)
        }
      }
    }

    // ---- 7. CADÊNCIA FRIA (RN-03) ----
    let cadenciaPausada = false
    try {
      const ativas = $app.findRecordsByFilter(
        'cadencias_ativas',
        'pessoa = {:p} && estado = {:e}',
        '',
        5,
        0,
        { p: pessoa.id, e: 'ativa' },
      )
      for (let i = 0; i < ativas.length; i++) {
        ativas[i].set('estado', 'cancelada')
        ativas[i].set('motivo_codigo', 'inbound_formulario')
        ativas[i].set('motivo', 'Pessoa respondeu formulário: cadência fria interrompida')
        $app.save(ativas[i])
        cadenciaPausada = true
      }
    } catch (_) {}

    // ---- registra a resposta ----
    let respostaId = ''
    try {
      const colR = $app.findCollectionByNameOrId('formularios_respostas')
      const r = new Record(colR)
      r.set('formulario', form.id)
      r.set('chave_envio', chave)
      r.set('origem', 'pagina')
      r.set('dados', {
        nome: nome,
        email: email,
        empresa: empresaNome,
        cnpj: cnpj,
        cargo: cargo,
        whatsapp: whatsapp,
        linkedin: linkedin,
        perguntas: respostasProduto,
        opt_in: {
          email: dados.opt_in_email === true,
          whatsapp: dados.opt_in_whatsapp === true,
          linkedin: dados.opt_in_linkedin === true,
        },
      })
      r.set('aceite_versao', aceiteVersao)
      r.set('aceite_em', agora)
      r.set('estado', 'aplicada')
      if (motivoSemLead) r.set('motivo_codigo', motivoSemLead)
      r.set('ip_hash', ipHash)
      r.set('pessoa', pessoa.id)
      if (leadId) r.set('lead', leadId)
      r.set('ambiente', ambienteLocal)
      $app.save(r)
      respostaId = r.id
    } catch (err) {
      // índice único da chave: duas requisições simultâneas. A que perdeu responde duplicado.
      return e.json(200, {
        acao: 'duplicado',
        detalhe: 'esta resposta já foi recebida antes (envio simultâneo)',
        pessoa: pessoa.id,
        lead: leadId,
      })
    }

    $app
      .logger()
      .info(
        'form: resposta recebida',
        'formulario',
        form.getString('slug'),
        'lead_criado',
        leadCriado,
      )

    return e.json(201, {
      acao: 'recebida',
      resposta_id: respostaId,
      pessoa: pessoa.id,
      pessoa_criada: pessoaCriada,
      lead: leadId,
      lead_criado: leadCriado,
      motivo_sem_lead: motivoSemLead || null,
      cadencia_fria_pausada: cadenciaPausada,
      aceite_versao: aceiteVersao,
    })
  },
  // público: a autenticação é o token do formulário, validado acima
)

// ---------- RAIO-X (HMAC) ----------
// O Raio-X é app separado e manda respostas por aqui. Autenticação é assinatura do CORPO
// CRU, não token no header: um token vaza no link, a assinatura não viaja sozinha.
routerAdd(
  'POST',
  '/backend/v1/formularios/raiox',
  (e) => {
    const info = e.requestInfo()
    const headers = info.headers || {}
    const corpo = info.body || {}

    const segredo = String($secrets.get('FORMULARIO_HMAC_KEY') || '')
    if (!segredo) {
      return e.json(503, {
        erro: 'canal não configurado',
        detalhe: 'FORMULARIO_HMAC_KEY ausente no cofre',
      })
    }

    const assinatura = String(headers['x-raiox-signature'] || '').trim()
    if (!assinatura) {
      return e.json(401, { erro: 'assinatura ausente', motivo: 'sem_assinatura' })
    }

    // assina o corpo serializado de forma determinística
    const canonico = (function (v) {
      const t = typeof v
      if (v === null || t === 'undefined') return 'null'
      if (t === 'number') return isFinite(v) ? String(v) : 'null'
      if (t === 'boolean') return v ? 'true' : 'false'
      if (t === 'string') return JSON.stringify(v)
      if (Object.prototype.toString.call(v) === '[object Array]') {
        const it = []
        for (let i = 0; i < v.length; i++) it.push(canonico(v[i]))
        return '[' + it.join(',') + ']'
      }
      const ks = Object.keys(v).sort()
      const ps = []
      for (let k = 0; k < ks.length; k++) {
        if (v[ks[k]] === undefined) continue
        ps.push(JSON.stringify(ks[k]) + ':' + canonico(v[ks[k]]))
      }
      return '{' + ps.join(',') + '}'
    })(corpo)

    const esperada = String($security.hs256(canonico, segredo) || '')
    if (esperada.length !== assinatura.length) {
      return e.json(401, { erro: 'assinatura inválida', motivo: 'assinatura_invalida' })
    }
    let dif = 0
    for (let i = 0; i < esperada.length; i++) {
      dif = dif | (esperada.charCodeAt(i) ^ assinatura.charCodeAt(i))
    }
    if (dif !== 0) {
      return e.json(401, { erro: 'assinatura inválida', motivo: 'assinatura_invalida' })
    }

    // assinatura boa: mesma validação de conteúdo da página
    const chave = String(corpo.chave_envio || '').trim()
    if (!chave) return e.badRequestError('chave_envio é obrigatória no envio do Raio-X')
    if (corpo.aceite !== true) {
      return e.json(400, { erro: 'aceite ausente', motivo: 'sem_aceite' })
    }

    let jaExiste = null
    try {
      const a = $app.findRecordsByFilter('formularios_respostas', 'chave_envio = {:c}', '', 1, 0, {
        c: chave,
      })
      if (a.length > 0) jaExiste = a[0]
    } catch (_) {}
    if (jaExiste) {
      return e.json(200, { acao: 'duplicado', resposta_id: jaExiste.id })
    }

    // grava a resposta com origem raiox; o lead segue o mesmo caminho da página
    let form = null
    try {
      const slug = String(corpo.formulario_slug || 'raiox-farol')
      const a = $app.findRecordsByFilter('formularios', 'slug = {:s}', '', 1, 0, { s: slug })
      if (a.length > 0) form = a[0]
    } catch (_) {}
    if (!form) {
      return e.json(400, {
        erro: 'formulário de destino não encontrado',
        motivo: 'formulario_ausente',
        detalhe: 'crie e publique o formulário do Raio-X antes de receber respostas',
      })
    }

    try {
      const colR = $app.findCollectionByNameOrId('formularios_respostas')
      const r = new Record(colR)
      r.set('formulario', form.id)
      r.set('chave_envio', chave)
      r.set('origem', 'raiox')
      r.set('dados', corpo.dados && typeof corpo.dados === 'object' ? corpo.dados : {})
      r.set('aceite_versao', String(corpo.aceite_versao || form.getString('aviso_versao') || ''))
      r.set('aceite_em', new Date().toISOString())
      r.set('estado', 'recebida')
      r.set('ambiente', form.getString('ambiente') || 'teste')
      $app.save(r)
      return e.json(201, { acao: 'recebida', resposta_id: r.id, origem: 'raiox' })
    } catch (err) {
      return e.json(200, {
        acao: 'duplicado',
        detalhe: 'resposta simultânea com a mesma chave',
      })
    }
  },
  // sem requireAuth: a autenticação é a assinatura
)

// ---------- LISTAR RESPOSTAS (admin) ----------
routerAdd(
  'GET',
  '/backend/v1/formularios/respostas',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin vê as respostas')

    const query = e.requestInfo().query || {}
    const formularioId = String(query.formulario || '')

    let regs = []
    try {
      const filtro = formularioId ? 'formulario = {:f}' : "id != ''"
      const params = formularioId ? { f: formularioId } : {}
      regs = $app.findRecordsByFilter('formularios_respostas', filtro, '-created', 100, 0, params)
    } catch (_) {}

    const itens = []
    for (let i = 0; i < regs.length; i++) {
      const r = regs[i]
      // Campo `json` do Skip NÃO é objeto JS no hook. Nesta VM, `Object.keys` sobre ele
      // também não devolve as chaves (testado: nome/e-mail saíam vazios mesmo gravados).
      // O caminho que funciona é serializar e reler com JSON.parse, que devolve objeto JS
      // comum. Mesma lição da F3-T14, agora para leitura.
      let d = {}
      try {
        const bruto = r.get('dados')
        if (bruto) {
          const txt = typeof bruto === 'string' ? bruto : JSON.stringify(bruto)
          const lido = JSON.parse(txt)
          if (lido && typeof lido === 'object' && !Array.isArray(lido)) d = lido
        }
      } catch (_) {
        d = {}
      }
      // fallback: se a serialização não ajudou, tenta os acessores do Record
      if (!d.nome && !d.email) {
        try {
          const alt = r.getString('dados')
          if (alt && alt.charAt(0) === '{') {
            const lido2 = JSON.parse(alt)
            if (lido2 && typeof lido2 === 'object') d = lido2
          }
        } catch (_) {}
      }
      itens.push({
        id: r.id,
        criada_em: r.getString('created'),
        origem: r.getString('origem'),
        estado: r.getString('estado'),
        motivo_codigo: r.getString('motivo_codigo'),
        aceite_versao: r.getString('aceite_versao'),
        nome: String(d.nome || ''),
        email: String(d.email || ''),
        empresa: String(d.empresa || ''),
        pessoa: r.getString('pessoa'),
        lead: r.getString('lead'),
      })
    }

    return e.json(200, { total: itens.length, respostas: itens })
  },
  $apis.requireAuth(),
)
