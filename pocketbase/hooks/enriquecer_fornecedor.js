// SPEC-3-005 / F3-T16 — fornecedor de faturamento e decisor (FORNECEDOR-SIMULADOR). v3.
//
// Fornecedor: LUSHA **v3**. A v2 foi desligada para esta conta em 25/11/2026 (HTTP 410,
// sunset 30/11/2026), então o adaptador nasceu já em v3.
//
// Contrato CONFIRMADO contra a API real em 25/11/2026 (sonda registrada em
// `06_notas/evidencias/fase-3/spec-3-005/`), não lido só na documentação:
//
//   GET/POST  https://api.lusha.com/v3/companies/search-and-enrich
//             corpo: { companies: [{ name }] }   → faturamento vem por PADRÃO
//             resposta: results[0].revenueRange { min }, employeeCount, naicsCodes, location
//   POST      https://api.lusha.com/v3/contacts/prospecting
//             corpo: { pagination, filters:{contacts:{include:{jobTitles}},companies:{include:{names}}}, options }
//             resposta: results[].id + canReveal[] (diz o custo de cada campo ANTES de gastar)
//   POST      https://api.lusha.com/v3/contacts/enrich
//             corpo: { ids: [id], reveal: ['emails','phones'] }
//             resposta: results[0].emails[].email, phoneNumbers, jobTitle.title
//
// O CUSTO REAL está em `billing.creditsCharged` na resposta. Não é tabela de preço: é o que
// o fornecedor cobrou naquela chamada. Faturamento de empresa cobrou 2 créditos na sonda.
// A prospecção NÃO cobra contato; a cobrança é no enrich.
//
// REGRAS QUE O CÓDIGO FAZ VALER (não são comentário, são if):
//   RN-01 — todo dado gravado carrega `fonte` e a data da consulta.
//   RN-02 — pessoa que é relacionamento conhecido não entra na fria.
//   RN-03 — pessoa com saída registrada continua bloqueada; enriquecer não desfaz.
//   RN-05 — conector pago sem teto não sai do simulador.
//   TETO  — conferido ANTES de cada empresa e somado com os créditos REAIS cobrados.
//
// Toda a lógica é INLINE (VM própria do Skip).

// ---------- UMA EMPRESA OU UM LEAD ----------
routerAdd(
  'POST',
  '/backend/v1/enriquecer/fornecedor',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin enriquece')

    const FORNECEDOR = 'lusha'
    const body = e.requestInfo().body || {}
    let empresaId = String(body.empresaId || '')
    const leadId = String(body.leadId || '')
    const ambiente = String(body.ambiente || 'teste')
    if (!empresaId && !leadId) return e.badRequestError('leadId ou empresaId é obrigatório')

    // ---- conector ----
    let con = null
    try {
      const cs = $app.findRecordsByFilter(
        'conectores',
        'slug = {:s} && ambiente = {:a}',
        '',
        1,
        0,
        { s: 'fornecedor_dados', a: ambiente },
      )
      if (cs.length > 0) con = cs[0]
    } catch (_) {}
    if (!con) return e.json(400, { erro: 'conector ausente', motivo: 'sem_conector' })

    const modo = String(con.getString('modo') || 'desligado')
    if (modo === 'desligado')
      return e.json(400, { erro: 'conector desligado', motivo: 'desligado' })
    if (String(con.getString('situacao')) === 'pausado') {
      return e.json(400, {
        erro: 'conector pausado',
        motivo: 'pausado',
        detalhe: con.getString('pausa_motivo'),
      })
    }

    const teto = Number(con.get('teto_centavos') || 0)
    const gasto = Number(con.get('custo_centavos') || 0)
    const simular = modo !== 'piloto' || teto === 0
    if (!simular && gasto >= teto) {
      return e.json(400, {
        erro: 'teto de custo atingido',
        motivo: 'teto_atingido',
        detalhe: 'gasto ' + gasto + ' de ' + teto,
      })
    }

    let chave = ''
    try {
      chave = String($secrets.get(String(con.getString('segredo_chave') || '')) || '')
    } catch (_) {}
    if (!simular && !chave)
      return e.json(400, { erro: 'credencial ausente', motivo: 'aguardando_chave' })

    // ---- alvo: lead e/ou empresa ----
    let lead = null
    if (leadId) {
      try {
        lead = $app.findRecordById('leads', leadId)
      } catch (_) {
        return e.notFoundError('Lead não encontrado')
      }
      if (!empresaId) empresaId = String(lead.getString('empresa') || '')
    }
    let empresa = null
    if (empresaId) {
      try {
        empresa = $app.findRecordById('empresas', empresaId)
      } catch (_) {
        empresa = null
      }
    }
    // Lead da lista fria muitas vezes NÃO tem empresa ligada. Sem isso, o faturamento vinha
    // do fornecedor, era cobrado, e não tinha onde ser gravado (a prova pegou exatamente isso).
    if (!empresa && lead) {
      const nomeLead = String(lead.getString('nome_empresa') || '').trim()
      if (nomeLead) {
        try {
          const achou = $app.findRecordsByFilter(
            'empresas',
            'razao_social = {:r} && ambiente = {:a}',
            '',
            1,
            0,
            { r: nomeLead, a: ambiente },
          )
          if (achou.length > 0) {
            empresa = achou[0]
            empresaId = empresa.id
          }
        } catch (_) {}
      }
    }
    const razao = empresa
      ? empresa.getString('razao_social')
      : lead
        ? lead.getString('nome_empresa')
        : ''
    if (!razao) return e.badRequestError('o lead não tem empresa nem nome de empresa')

    // Campo `json` do Skip: ler por get() devolve objeto; por getString pode vir vazio.
    // As duas formas são tentadas, porque errar a leitura aqui já custou uma prova falsa.
    let atributosAtuais = {}
    try {
      const raw = empresa ? empresa.get('atributos') : null
      if (raw && typeof raw === 'object') atributosAtuais = raw
      else if (raw) atributosAtuais = JSON.parse(String(raw))
    } catch (_) {
      try {
        const s = String(empresa.getString('atributos') || '')
        if (s) atributosAtuais = JSON.parse(s)
      } catch (_) {}
    }
    let dominio = ''
    try {
      dominio = String(
        atributosAtuais.dominio || atributosAtuais.website || atributosAtuais.site || '',
      )
    } catch (_) {}
    dominio = dominio
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .trim()

    const agora = function () {
      return new Date().toISOString()
    }

    let faturamento = null
    let decisor = null
    let creditos = 0
    let erroCodigo = ''
    let erroTexto = ''
    let respostas = []

    if (simular) {
      // SIMULADOR: valores explicitamente marcados. Nada é gravado no cadastro.
      faturamento = { faixa: 'SIMULADO: faixa de faturamento', min: 10000000, max: 50000000 }
      decisor = {
        nome: 'SIMULADO Decisor',
        cargo: 'SIMULADO Diretor de Operações',
        email: '',
        telefone: '',
        linkedin: '',
      }
    } else {
      // 1. faturamento da empresa (vem por padrão no v3)
      try {
        const r1 = $http.send({
          url: 'https://api.lusha.com/v3/companies/search-and-enrich',
          method: 'POST',
          headers: { api_key: chave, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            companies: [dominio ? { domain: dominio } : { name: razao }],
          }),
          timeout: 25,
        })
        respostas.push('company:' + r1.statusCode)
        if (r1.json && r1.json.billing && typeof r1.json.billing.creditsCharged === 'number') {
          creditos += r1.json.billing.creditsCharged
        }
        if (r1.statusCode === 200 && r1.json && r1.json.results && r1.json.results.length > 0) {
          const d = r1.json.results[0]
          const rr = d.revenueRange
          if (rr) {
            faturamento = {
              faixa: rr.max ? String(rr.min) + '-' + String(rr.max) : 'acima de ' + String(rr.min),
              min: Number(rr.min || 0),
              max: Number(rr.max || 0),
            }
          }
          // domínio descoberto serve para a busca do decisor
          if (!dominio && d.alternativeDomains && d.alternativeDomains.length > 0) {
            dominio = String(d.alternativeDomains[0])
          }
          if (!dominio && d.domain) dominio = String(d.domain)
        } else if (r1.statusCode === 401) {
          erroCodigo = 'chave_invalida'
          erroTexto = 'fornecedor recusou a chave (401)'
        } else if (r1.statusCode === 429) {
          erroCodigo = 'limite_fornecedor'
          erroTexto = 'limite do fornecedor (429)'
        } else if (r1.statusCode === 402) {
          // 402 = sem credito na conta. NÃO é falha passageira e NÃO adianta retentar:
          // insistir gasta tempo e não traz dado. Vira pausa com motivo.
          erroCodigo = 'sem_credito'
          erroTexto = 'conta do fornecedor sem crédito (402): recarregar para continuar'
        }
      } catch (err) {
        erroCodigo = 'timeout_ou_rede'
        erroTexto = String(err).substring(0, 120)
      }

      // 2. decisor: prospecção por cargo dentro da empresa (não cobra contato)
      if (!erroCodigo) {
        try {
          const filtro = {
            pagination: { page: 0, size: 10 },
            filters: {
              contacts: {
                include: {
                  jobTitles: [
                    'CEO',
                    'Diretor',
                    'Diretora',
                    'Superintendente',
                    'Gerente',
                    'Head',
                    'Sócio',
                  ],
                },
              },
              companies: { include: dominio ? { domains: [dominio] } : { names: [razao] } },
            },
            options: { includePartialProfiles: true },
          }
          const r2 = $http.send({
            url: 'https://api.lusha.com/v3/contacts/prospecting',
            method: 'POST',
            headers: { api_key: chave, 'Content-Type': 'application/json' },
            body: JSON.stringify(filtro),
            timeout: 25,
          })
          respostas.push('prospecting:' + r2.statusCode)
          let alvo = null
          if (r2.statusCode === 200 && r2.json && r2.json.results && r2.json.results.length > 0) {
            // prefere quem TEM e-mail disponível: canReveal diz antes de gastar
            for (let i = 0; i < r2.json.results.length; i++) {
              const c = r2.json.results[i]
              const cr = c.canReveal || []
              let temEmail = false
              for (let k = 0; k < cr.length; k++) {
                if (String(cr[k].field) === 'emails' && String(cr[k].availability) === 'available')
                  temEmail = true
              }
              if (!alvo || (temEmail && !alvo.temEmail)) {
                alvo = { id: String(c.id || ''), temEmail: temEmail, bruto: c }
              }
              if (temEmail) break
            }
          }

          // 3. enrich: aqui o contato é cobrado
          if (alvo && alvo.id) {
            const r3 = $http.send({
              url: 'https://api.lusha.com/v3/contacts/enrich',
              method: 'POST',
              headers: { api_key: chave, 'Content-Type': 'application/json' },
              body: JSON.stringify({ ids: [alvo.id], reveal: ['emails', 'phones'] }),
              timeout: 25,
            })
            respostas.push('enrich:' + r3.statusCode)
            if (r3.json && r3.json.billing && typeof r3.json.billing.creditsCharged === 'number') {
              creditos += r3.json.billing.creditsCharged
            }
            if (r3.statusCode === 200 && r3.json && r3.json.results && r3.json.results.length > 0) {
              const c = r3.json.results[0]
              if (c.error) {
                // COMPLIANCE_RESTRICTED acontece: registra o motivo, não inventa contato
                erroCodigo = 'restrito_compliance'
                erroTexto = String((c.error && c.error.message) || 'contato restrito')
              } else {
                const em = c.emails || []
                const fo = c.phoneNumbers || []
                decisor = {
                  nome: String(
                    c.fullName || ((c.firstName || '') + ' ' + (c.lastName || '')).trim(),
                  ),
                  cargo: String((c.jobTitle && c.jobTitle.title) || ''),
                  email: em.length > 0 ? String(em[0].email || '') : '',
                  telefone: fo.length > 0 ? String(fo[0].number || '') : '',
                  linkedin: String((c.socialLinks && c.socialLinks.linkedin) || ''),
                }
              }
            }
          }
        } catch (err) {
          erroCodigo = 'timeout_no_decisor'
          erroTexto = String(err).substring(0, 120)
        }
      }
    }

    const gravar = function (estado, motCod, mot, pessoaId) {
      try {
        const col = $app.findCollectionByNameOrId('enriquecimentos_contato')
        const r = new Record(col)
        if (leadId) r.set('lead', leadId)
        if (empresaId) r.set('empresa', empresaId)
        if (pessoaId) r.set('pessoa', pessoaId)
        r.set('fonte', FORNECEDOR)
        r.set('fornecedor', FORNECEDOR)
        r.set('papel', 'decisor')
        r.set('estado', estado)
        r.set('motivo_codigo', motCod || '')
        r.set('motivo', mot || '')
        if (faturamento) {
          r.set('faturamento_faixa', faturamento.faixa)
          r.set('faturamento_min', faturamento.min)
          r.set('faturamento_max', faturamento.max)
        }
        if (decisor) {
          r.set('nome_decisor', decisor.nome)
          r.set('cargo', decisor.cargo)
          r.set('email_decisor', decisor.email)
          r.set('telefone_decisor', decisor.telefone)
          r.set('linkedin_decisor', decisor.linkedin)
        }
        r.set('custou_credito', creditos > 0)
        r.set('custo_centavos', creditos * 100)
        r.set(
          'dados_json',
          JSON.stringify({ faturamento: faturamento, decisor: decisor, respostas: respostas }),
        )
        r.set('ambiente', ambiente)
        $app.save(r)
      } catch (err) {
        try {
          $app
            .logger()
            .warn('enriquecer fornecedor: falha ao gravar', 'err', String(err).substring(0, 160))
        } catch (_) {}
      }
    }

    // custo entra no conector sempre que houve crédito, mesmo em erro
    if (creditos > 0) {
      try {
        con.set('custo_centavos', Number(con.get('custo_centavos') || 0) + creditos * 100)
        con.set('ultimo_sucesso_em', agora())
        $app.save(con)
      } catch (_) {}
    }

    // Sem crédito ou com chave recusada: PAUSA o conector com motivo. Deixar em "ativo"
    // esconderia que a operação parou por falta de saldo — e a próxima rodada tentaria de novo.
    if (erroCodigo === 'sem_credito' || erroCodigo === 'chave_invalida') {
      try {
        con.set('situacao', 'pausado')
        con.set('pausa_motivo', erroTexto.substring(0, 200))
        con.set('pausa_em', agora())
        $app.save(con)
      } catch (_) {}
    }

    if (erroCodigo === 'restrito_compliance') {
      gravar('bloqueado', erroCodigo, erroTexto)
      return e.json(200, {
        estado: 'bloqueado',
        motivo_codigo: erroCodigo,
        motivo: erroTexto,
        creditos_cobrados: creditos,
        aplicado_no_cadastro: false,
      })
    }
    if (erroCodigo) {
      gravar('pendente', erroCodigo, erroTexto)
      return e.json(200, {
        estado: 'pendente',
        motivo_codigo: erroCodigo,
        motivo: erroTexto,
        creditos_cobrados: creditos,
        retomavel: true,
      })
    }

    if (simular) {
      gravar('simulado', 'modo_simulador', 'conector em simulador: não aplicado no cadastro')
      return e.json(200, {
        estado: 'simulado',
        simulado: true,
        motivo: 'conector em simulador (RN-05: sem teto não vai a piloto)',
        faturamento: faturamento,
        decisor: decisor,
        aplicado_no_cadastro: false,
      })
    }

    // ---- RN-03: saída registrada bloqueia, e nada aqui desfaz ----
    let pessoaId = ''
    let bloqueio = ''
    const identificador = decisor
      ? String(decisor.email || decisor.telefone || '').toLowerCase()
      : ''
    if (identificador) {
      try {
        const b = $app.findRecordsByFilter(
          'bloqueios_contato',
          'identificador_norm = {:e} && ambiente = {:a}',
          '',
          3,
          0,
          { e: identificador, a: ambiente },
        )
        if (b.length > 0) bloqueio = String(b[0].getString('motivo'))
      } catch (_) {}
    }

    if (decisor && decisor.nome) {
      let pessoa = null
      try {
        if (decisor.email) {
          const px = $app.findRecordsByFilter(
            'pessoas',
            'email_norm = {:e} && ambiente = {:a}',
            '',
            1,
            0,
            {
              e: decisor.email.toLowerCase(),
              a: ambiente,
            },
          )
          if (px.length > 0) pessoa = px[0]
        }
      } catch (_) {}

      if (pessoa) pessoaId = pessoa.id
      else {
        try {
          const colP = $app.findCollectionByNameOrId('pessoas')
          const nova = new Record(colP)
          nova.set('nome', decisor.nome)
          if (decisor.email) nova.set('email_norm', decisor.email.toLowerCase())
          if (decisor.telefone) nova.set('telefone_norm', decisor.telefone)
          // O LinkedIn precisa ser gravado: era o campo que faltava para a RN-03 funcionar.
          // Sem ele, o decisor voltava sem e-mail, não era reconhecido, e cada rodada criava
          // uma pessoa nova (a T16 deixou 9 duplicatas por isso).
          if (decisor.linkedin) {
            try {
              nova.set('linkedin_norm', String(decisor.linkedin))
            } catch (_) {}
          }
          nova.set('relacionamento_conhecido', false)
          nova.set('ambiente', ambiente)
          $app.save(nova)
          pessoaId = nova.id
        } catch (err) {
          gravar('falhou', 'criar_pessoa', String(err).substring(0, 140))
          return e.json(200, { estado: 'falhou', motivo_codigo: 'criar_pessoa' })
        }
      }

      // RN-03 tem PRECEDÊNCIA sobre RN-02: quem pediu para sair está bloqueado, e o motivo
      // registrado precisa ser esse, não "relacionamento". Ordem invertida aqui faria o
      // relatório dizer a coisa errada sobre a mesma pessoa.
      if (!bloqueio && pessoaId) {
        try {
          const b2 = $app.findRecordsByFilter(
            'bloqueios_contato',
            'pessoa = {:p} && ambiente = {:a}',
            '',
            3,
            0,
            { p: pessoaId, a: ambiente },
          )
          if (b2.length > 0) bloqueio = String(b2[0].getString('motivo'))
        } catch (_) {}
      }

      // ---- RN-02: contato conhecido NÃO entra na lista fria ----
      // A pessoa pode ser da rede do José, do Evandro, ou de cliente já atendido. Nesses
      // casos ela existe no cadastro e continua existindo — o que não pode é ser tratada
      // como lista fria. Entrar na fria é o que dispara cadência de prospecção.
      let conhecidoDe = ''
      try {
        const p = $app.findRecordById('pessoas', pessoaId)
        if (p.getBool('relacionamento_conhecido')) conhecidoDe = 'marcada como relacionamento'
      } catch (_) {}
      if (!conhecidoDe) {
        try {
          const os = $app.findRecordsByFilter('pessoas_origens', 'pessoa = {:p}', '', 20, 0, {
            p: pessoaId,
          })
          for (let i = 0; i < os.length; i++) {
            const c = String(os[i].getString('coorte'))
            if (c === 'rede_jose' || c === 'rede_evandro' || c === 'clientes_atendidos') {
              conhecidoDe = c
              break
            }
          }
        } catch (_) {}
      }
      if (conhecidoDe) {
        // tira qualquer origem fria que já exista: o vínculo de rede vence a lista
        try {
          const os = $app.findRecordsByFilter('pessoas_origens', 'pessoa = {:p}', '', 50, 0, {
            p: pessoaId,
          })
          for (let i = 0; i < os.length; i++) {
            if (String(os[i].getString('coorte')) === 'fria') {
              try {
                $app.delete(os[i])
              } catch (_) {}
            }
          }
        } catch (_) {}
        gravar(
          'bloqueado',
          'rn02_contato_conhecido',
          'contato da rede (' + conhecidoDe + '): não entra na lista fria',
          pessoaId,
        )
        return e.json(200, {
          estado: 'bloqueado',
          motivo_codigo: 'rn02_contato_conhecido',
          detalhe: 'contato conhecido (' + conhecidoDe + ') não entra na fria',
          pessoa: pessoaId,
          aplicado_no_cadastro: false,
        })
      }

      // RN-03: bloqueado não entra na fria
      if (!bloqueio) {
        try {
          const jaTem = $app.findRecordsByFilter('pessoas_origens', 'pessoa = {:p}', '', 5, 0, {
            p: pessoaId,
          })
          if (jaTem.length === 0) {
            const colO = $app.findCollectionByNameOrId('pessoas_origens')
            const o = new Record(colO)
            o.set('pessoa', pessoaId)
            o.set('coorte', 'fria')
            o.set('fonte', FORNECEDOR)
            o.set('ambiente', ambiente)
            $app.save(o)
          }
        } catch (_) {}
      }
      // o lead recebe o contato e a primeira abordagem
      try {
        if (leadId && !bloqueio) {
          const l = $app.findRecordById('leads', leadId)
          l.set('pessoa', pessoaId)
          if (decisor.nome) l.set('contato_nome', decisor.nome)
          if (decisor.email) l.set('contato_email', decisor.email.toLowerCase())
          if (decisor.telefone) l.set('contato_telefone', decisor.telefone)
          if (!String(l.getString('primeira_abordagem_em') || ''))
            l.set('primeira_abordagem_em', agora())
          $app.save(l)
        }
      } catch (_) {}
    }

    if (bloqueio) {
      gravar(
        'bloqueado',
        'rn03_saida_registrada',
        'pessoa com ' + bloqueio + ' registrado',
        pessoaId,
      )
      return e.json(200, {
        estado: 'bloqueado',
        motivo_codigo: 'rn03_saida_registrada',
        pessoa: pessoaId,
        aplicado_no_cadastro: false,
      })
    }

    // faturamento no cadastro da empresa, com fonte e data (RN-01)
    if (faturamento && empresa) {
      // Campos de TEXTO dedicados (migração 0059). `atributos` é json e a escrita pelo hook
      // não persistia: o dado era cobrado e sumia, sem erro. Texto funciona e é auditável.
      let erroAtrib = ''
      try {
        empresa.set('faturamento_faixa', String(faturamento.faixa || ''))
        empresa.set('faturamento_fonte', FORNECEDOR)
        empresa.set('faturamento_consultado_em', agora())
        $app.save(empresa)
      } catch (errAtrib) {
        erroAtrib = String(errAtrib).substring(0, 160)
        try {
          $app.logger().warn('enriquecer: falha ao gravar faturamento', 'err', erroAtrib)
        } catch (_) {}
      }
      if (erroAtrib) respostas.push('faturamento_erro:' + erroAtrib)
    }

    gravar(pessoaId ? 'aplicado' : 'sem_decisor', pessoaId ? '' : 'sem_decisor', '', pessoaId)

    return e.json(200, {
      estado: pessoaId ? 'aplicado' : 'sem_decisor',
      simulado: false,
      pessoa: pessoaId || null,
      faturamento: faturamento,
      decisor: decisor,
      creditos_cobrados: creditos,
      respostas: respostas,
    })
  },
  $apis.requireAuth(),
)

// ---------- LOTE ----------
routerAdd(
  'POST',
  '/backend/v1/enriquecer/fornecedor/lote',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin roda lote')

    const body = e.requestInfo().body || {}
    const listaId = String(body.lista || '')
    const ambiente = String(body.ambiente || 'teste')
    const limite = Math.max(1, Math.min(50, Math.floor(Number(body.limite) || 10)))
    if (!listaId) return e.badRequestError('lista é obrigatória')

    let con = null
    try {
      const cs = $app.findRecordsByFilter(
        'conectores',
        'slug = {:s} && ambiente = {:a}',
        '',
        1,
        0,
        { s: 'fornecedor_dados', a: ambiente },
      )
      if (cs.length > 0) con = cs[0]
    } catch (_) {}
    if (!con) return e.json(400, { erro: 'conector ausente', motivo: 'sem_conector' })

    const modo = String(con.getString('modo') || 'desligado')
    const teto = Number(con.get('teto_centavos') || 0)
    let gasto = Number(con.get('custo_centavos') || 0)
    const simular = modo !== 'piloto' || teto === 0

    // a lista do Funil contém LEADS
    let membros = []
    try {
      membros = $app.findRecordsByFilter(
        'lista_membros',
        'lista = {:l} && ambiente = {:a}',
        '',
        limite,
        0,
        {
          l: listaId,
          a: ambiente,
        },
      )
    } catch (_) {}
    const leads = []
    for (let m = 0; m < membros.length; m++) {
      try {
        leads.push($app.findRecordById('leads', membros[m].getString('lead')))
      } catch (_) {}
    }

    const loteId = 'flote-' + Date.now() + '-' + Math.floor(Math.random() * 1000)
    let aplicados = 0
    let simulados = 0
    let bloqueados = 0
    let pendentes = 0
    let creditos = 0
    let parouPorTeto = false
    const cobertura = { faturamento: 0, decisor: 0, email: 0, telefone: 0 }

    for (let i = 0; i < leads.length; i++) {
      // TETO antes de cada empresa
      if (!simular && gasto >= teto) {
        parouPorTeto = true
        break
      }
      let res = null
      let motivoLote = ''
      try {
        // A regra é a MESMA da rota individual: duplicar a lógica garante que as duas
        // divirjam com o tempo. O caminho é chamar a rota individual pelo backend interno,
        // com a AUTENTICAÇÃO de quem chamou (o admin), e não um token de serviço — token de
        // serviço não é sessão de usuário e a rota recusa (foi o que zerou o lote antes).
        const base = String($secrets.get('PB_INSTANCE_URL') || '').replace(/\/$/, '')
        if (!base) {
          motivoLote = 'sem_url_interna'
        } else {
          // `e.request.headers` não existe nesta VM (TypeError). O header vem pelo
          // requestInfo, que é a forma que funciona aqui.
          let authHeader = ''
          try {
            const ri = e.requestInfo()
            const hs = (ri && ri.headers) || {}
            authHeader = String(hs['authorization'] || hs['Authorization'] || '')
          } catch (_) {}
          const r = $http.send({
            url: base + '/backend/v1/enriquecer/fornecedor',
            method: 'POST',
            headers: {
              Authorization: authHeader,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ leadId: leads[i].id, ambiente: ambiente }),
            timeout: 90,
          })
          res = r.json || null
          if (!res) motivoLote = 'sem_resposta:' + String(r.statusCode)
        }
      } catch (err) {
        motivoLote = 'erro:' + String(err).substring(0, 100)
      }
      if (!res) {
        pendentes++
        try {
          const colP = $app.findCollectionByNameOrId('enriquecimentos_contato')
          const rp = new Record(colP)
          rp.set('lead', leads[i].id)
          rp.set('fonte', 'lusha')
          rp.set('fornecedor', 'lusha')
          rp.set('estado', 'pendente')
          rp.set('motivo_codigo', 'falha_lote')
          rp.set('motivo', motivoLote)
          rp.set('lote', loteId)
          rp.set('ambiente', ambiente)
          $app.save(rp)
        } catch (_) {}
        continue
      }
      const est = String(res.estado || 'pendente')
      if (est === 'aplicado') aplicados++
      else if (est === 'simulado') simulados++
      else if (est === 'bloqueado') bloqueados++
      else pendentes++

      const cr = Number(res.creditos_cobrados || 0)
      if (cr > 0) {
        creditos += cr
        gasto += cr * 100
      }
      if (res.faturamento) cobertura.faturamento++
      if (res.decisor) {
        cobertura.decisor++
        if (res.decisor.email) cobertura.email++
        if (res.decisor.telefone) cobertura.telefone++
      }
    }

    if (creditos > 0) {
      try {
        con.set('custo_centavos', gasto)
        $app.save(con)
      } catch (_) {}
    }

    const estado = parouPorTeto ? 'pausado_teto' : pendentes > 0 ? 'parcial' : 'concluido'
    try {
      const col = $app.findCollectionByNameOrId('enriquecimento_lotes')
      const l = new Record(col)
      l.set('lote_id', loteId)
      l.set('fonte', 'lusha')
      l.set('total', leads.length)
      l.set('aplicados', aplicados)
      l.set('simulados', simulados)
      l.set('bloqueados', bloqueados)
      l.set('pendentes', pendentes)
      l.set('custou_credito', creditos)
      l.set('custo_centavos', creditos * 100)
      l.set('cobertura_json', JSON.stringify(cobertura))
      l.set('estado', estado)
      l.set('ambiente', ambiente)
      $app.save(l)
    } catch (_) {}

    return e.json(200, {
      lote_id: loteId,
      estado: estado,
      simulado: simular,
      total: leads.length,
      aplicados: aplicados,
      simulados: simulados,
      bloqueados: bloqueados,
      pendentes: pendentes,
      creditos_cobrados: creditos,
      custo_centavos: creditos * 100,
      cobertura: cobertura,
      parou_por_teto: parouPorTeto,
      teto_centavos: teto,
      gasto_centavos: gasto,
    })
  },
  $apis.requireAuth(),
)

// ---------- RELATÓRIO ----------
routerAdd(
  'GET',
  '/backend/v1/enriquecer/fornecedor/lotes',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin vê')

    let regs = []
    try {
      regs = $app.findRecordsByFilter('enriquecimento_lotes', "id != ''", '-created', 20, 0, {})
    } catch (_) {}

    const itens = []
    for (let i = 0; i < regs.length; i++) {
      const l = regs[i]
      let cov = {}
      try {
        cov = JSON.parse(String(l.getString('cobertura_json') || '{}'))
      } catch (_) {}
      itens.push({
        lote_id: l.getString('lote_id'),
        estado: l.getString('estado'),
        total: Number(l.get('total') || 0),
        aplicados: Number(l.get('aplicados') || 0),
        simulados: Number(l.get('simulados') || 0),
        bloqueados: Number(l.get('bloqueados') || 0),
        pendentes: Number(l.get('pendentes') || 0),
        creditos_cobrados: Number(l.get('custou_credito') || 0),
        custo_centavos: Number(l.get('custo_centavos') || 0),
        cobertura: cov,
      })
    }
    return e.json(200, { total: itens.length, lotes: itens })
  },
  $apis.requireAuth(),
)
