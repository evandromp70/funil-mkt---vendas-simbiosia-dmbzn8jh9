// SPEC-3-004 / F3-T12 — FORM-CONFIG: montar formulários por produto.
//
//   GET  /backend/v1/formularios              — lista (admin)
//   POST /backend/v1/formularios/criar        — cria para um produto (admin)
//   POST /backend/v1/formularios/atualizar    — perguntas, campos, aviso (admin)
//   POST /backend/v1/formularios/publicar     — publica/despublica (admin, checa o aviso)
//   GET  /backend/v1/formularios/publico      — o que a PÁGINA precisa (sem auth, por token)
//
// Regras que o código faz valer:
//   - só admin cria; vendedor recebe 403 (CA-3-004-01)
//   - publicar sem texto de aviso configurado é RECUSADO: formulário que coleta dado pessoal
//     sem aviso não vira página no ar. Enquanto o texto real não chega, o TESTE é marcado
//     com `aviso_e_teste: true` e a página mostra o selo.
//   - a página pública recebe só o necessário: nunca lista formulário, nunca mostra rascunho,
//     nunca devolve outro campo que não os do próprio formulário.
//
// Toda a lógica é INLINE (VM própria do Skip: declaração de topo não é visível no callback).

// ---------- LISTAR ----------
routerAdd(
  'GET',
  '/backend/v1/formularios',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin vê os formulários')

    const query = e.requestInfo().query || {}
    const ambiente = String(query.ambiente || 'teste')

    let regs = []
    try {
      regs = $app.findRecordsByFilter('formularios', 'ambiente = {:a}', '-created', 200, 0, {
        a: ambiente,
      })
    } catch (_) {}

    const itens = []
    for (let i = 0; i < regs.length; i++) {
      const f = regs[i]
      let respostas = 0
      try {
        // countRecords não funciona nesta VM (lição da F3-T04): contar por busca.
        const rs = $app.findRecordsByFilter(
          'formularios_respostas',
          'formulario = {:f}',
          '',
          5000,
          0,
          {
            f: f.id,
          },
        )
        respostas = rs.length
      } catch (_) {}
      itens.push({
        id: f.id,
        nome: f.getString('nome'),
        slug: f.getString('slug'),
        produto: f.getString('produto'),
        publicado: f.getBool('publicado'),
        publicado_em: f.getString('publicado_em'),
        aviso_versao: f.getString('aviso_versao'),
        aviso_e_teste: f.getBool('aviso_e_teste'),
        // `f.get('perguntas').length` sobre campo json devolve o número de BYTES, não de
        // perguntas: a tela mostrava "390 perguntas" para um formulário de 3. Conta pelo
        // texto serializado, que é legível.
        total_perguntas: (function () {
          try {
            const t = String(f.getString('perguntas_json') || '')
            if (t) {
              const a = JSON.parse(t)
              if (Array.isArray(a)) return a.length
            }
          } catch (_) {}
          try {
            const b = f.get('perguntas')
            if (Array.isArray(b)) return b.length
          } catch (_) {}
          return 0
        })(),
        respostas: respostas,
        link: '/f/' + f.getString('token_publico'),
      })
    }

    return e.json(200, { ambiente: ambiente, total: itens.length, formularios: itens })
  },
  $apis.requireAuth(),
)

// ---------- CRIAR ----------
routerAdd(
  'POST',
  '/backend/v1/formularios/criar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin cria formulário')

    const body = e.requestInfo().body || {}
    const produtoId = String(body.produto || '')
    const nome = String(body.nome || '').trim()
    const ambiente = String(body.ambiente || 'teste')
    if (!produtoId) return e.badRequestError('produto é obrigatório')
    if (!nome) return e.badRequestError('nome é obrigatório')

    let produto
    try {
      produto = $app.findRecordById('produtos', produtoId)
    } catch (_) {
      return e.notFoundError('Produto não encontrado')
    }

    // slug a partir do nome, sem acento, único por ambiente
    const semAcento = function (s) {
      return String(s)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .substring(0, 60)
    }
    let slug = String(body.slug || '').trim() || semAcento(nome)
    if (!slug) return e.badRequestError('não foi possível gerar o slug')

    let existente = null
    try {
      const a = $app.findRecordsByFilter(
        'formularios',
        'slug = {:s} && ambiente = {:a}',
        '',
        1,
        0,
        { s: slug, a: ambiente },
      )
      if (a.length > 0) existente = a[0]
    } catch (_) {}
    if (existente)
      return e.json(409, {
        erro: 'slug já existe',
        formulario_id: existente.id,
        detalhe: 'já existe um formulário com este slug neste ambiente',
      })

    // campos-padrão: o que o formulário SEMPRE oferece, ligável/desligável.
    // O corpo chega como map do Go: acesso por ponto devolve undefined e `=== true` falha.
    // Foi assim que CNPJ, cargo e WhatsApp foram pedidos e simplesmente desapareceram.
    let padraoRecebido = {}
    try {
      const bruto = body.campos_padrao
      if (bruto) {
        const txt = typeof bruto === 'string' ? bruto : JSON.stringify(bruto)
        const lido = JSON.parse(txt)
        if (lido && typeof lido === 'object' && !Array.isArray(lido)) padraoRecebido = lido
      }
    } catch (_) {
      padraoRecebido = {}
    }
    const ligado = function (v) {
      return v === true || v === 'true' || v === 1 || v === '1'
    }
    const campos = {
      nome: padraoRecebido.nome !== false,
      email: padraoRecebido.email !== false,
      empresa: padraoRecebido.empresa !== false,
      cnpj: ligado(padraoRecebido.cnpj),
      cargo: ligado(padraoRecebido.cargo),
      whatsapp: ligado(padraoRecebido.whatsapp),
      linkedin: ligado(padraoRecebido.linkedin),
    }

    // perguntas próprias do produto: lista de {id, enunciado, tipo, opcoes, obrigatoria}
    const perguntasEntrada = Array.isArray(body.perguntas) ? body.perguntas : []
    const perguntas = []
    const tipos = ['texto', 'texto_longo', 'escolha', 'numero', 'sim_nao']
    for (let i = 0; i < perguntasEntrada.length; i++) {
      const q = perguntasEntrada[i] || {}
      const enunciado = String(q.enunciado || '').trim()
      if (!enunciado) return e.badRequestError('pergunta ' + (i + 1) + ' sem enunciado')
      const tipo = String(q.tipo || 'texto')
      if (tipos.indexOf(tipo) === -1)
        return e.badRequestError('pergunta ' + (i + 1) + ': tipo inválido (' + tipo + ')')
      const opcoes = Array.isArray(q.opcoes)
        ? q.opcoes.map(function (o) {
            return String(o)
          })
        : []
      if (tipo === 'escolha' && opcoes.length < 2)
        return e.badRequestError('pergunta ' + (i + 1) + ': escolha exige ao menos 2 opções')
      perguntas.push({
        id: 'q' + (i + 1),
        enunciado: enunciado,
        tipo: tipo,
        opcoes: opcoes,
        obrigatoria: q.obrigatoria !== false,
      })
    }

    let token = ''
    if (body.token_publico) {
      token = String(body.token_publico).trim()
    } else {
      token = $security.randomStringWithAlphabet(28, 'abcdefghijkmnopqrstuvwxyz23456789')
    }

    try {
      const col = $app.findCollectionByNameOrId('formularios')
      const f = new Record(col)
      f.set('produto', produtoId)
      f.set('nome', nome)
      f.set('slug', slug)
      f.set('token_publico', token)
      f.set('campos_padrao', campos)
      f.set('campos_json', JSON.stringify(campos))
      f.set('perguntas', perguntas)
      f.set('perguntas_json', JSON.stringify(perguntas))
      f.set('publicado', false)
      f.set('coorte', 'inbound')
      f.set('ambiente', ambiente)
      $app.save(f)
      $app.logger().info('formulario criado', 'id', f.id, 'produto', produtoId)
      return e.json(201, {
        acao: 'criado',
        id: f.id,
        slug: slug,
        produto: produto.getString('nome'),
        link: '/f/' + token,
        publicado: false,
        proximo_passo: 'configurar o aviso de privacidade e publicar',
      })
    } catch (err) {
      return e.internalServerError('Falha ao criar formulário: ' + String(err).substring(0, 160))
    }
  },
  $apis.requireAuth(),
)

// ---------- ATUALIZAR ----------
routerAdd(
  'POST',
  '/backend/v1/formularios/atualizar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin altera')

    const body = e.requestInfo().body || {}
    const id = String(body.id || '')
    if (!id) return e.badRequestError('id é obrigatório')

    let f
    try {
      f = $app.findRecordById('formularios', id)
    } catch (_) {
      return e.notFoundError('Formulário não encontrado')
    }

    if (body.nome !== undefined) {
      const nome = String(body.nome).trim()
      if (!nome) return e.badRequestError('nome não pode ficar vazio')
      f.set('nome', nome)
    }

    if (body.campos_padrao !== undefined) {
      // mesma armadilha do criar: map do Go não responde `=== true`
      let cp = {}
      try {
        const bruto = body.campos_padrao
        if (bruto) {
          const txt = typeof bruto === 'string' ? bruto : JSON.stringify(bruto)
          const lido = JSON.parse(txt)
          if (lido && typeof lido === 'object' && !Array.isArray(lido)) cp = lido
        }
      } catch (_) {
        cp = {}
      }
      const ligado = function (v) {
        return v === true || v === 'true' || v === 1 || v === '1'
      }
      const novos = {
        nome: cp.nome !== false,
        email: cp.email !== false,
        empresa: cp.empresa !== false,
        cnpj: ligado(cp.cnpj),
        cargo: ligado(cp.cargo),
        whatsapp: ligado(cp.whatsapp),
        linkedin: ligado(cp.linkedin),
      }
      f.set('campos_padrao', novos)
      f.set('campos_json', JSON.stringify(novos))
    }

    if (body.perguntas !== undefined) {
      const entrada = Array.isArray(body.perguntas) ? body.perguntas : []
      const tipos = ['texto', 'texto_longo', 'escolha', 'numero', 'sim_nao']
      const saida = []
      for (let i = 0; i < entrada.length; i++) {
        const q = entrada[i] || {}
        const enunciado = String(q.enunciado || '').trim()
        if (!enunciado) return e.badRequestError('pergunta ' + (i + 1) + ' sem enunciado')
        const tipo = String(q.tipo || 'texto')
        if (tipos.indexOf(tipo) === -1)
          return e.badRequestError('pergunta ' + (i + 1) + ': tipo inválido')
        const opcoes = Array.isArray(q.opcoes)
          ? q.opcoes.map(function (o) {
              return String(o)
            })
          : []
        if (tipo === 'escolha' && opcoes.length < 2)
          return e.badRequestError('pergunta ' + (i + 1) + ': escolha exige 2+ opções')
        saida.push({
          id: 'q' + (i + 1),
          enunciado: enunciado,
          tipo: tipo,
          opcoes: opcoes,
          obrigatoria: q.obrigatoria !== false,
        })
      }
      f.set('perguntas', saida)
      // TEXTO também: é daqui que a validação de obrigatória lê (campo json chega como map
      // do Go no hook e não devolve o booleano de forma confiável).
      f.set('perguntas_json', JSON.stringify(saida))
    }

    // aviso de privacidade: versão + texto. Mudar o texto exige nova versão — senão o
    // aceite antigo passaria a apontar para um texto que a pessoa nunca leu.
    if (body.aviso_texto !== undefined) {
      const texto = String(body.aviso_texto || '').trim()
      const versao = String(body.aviso_versao || '').trim()
      if (texto && !versao)
        return e.badRequestError('aviso_versao é obrigatória quando o texto é enviado')
      f.set('aviso_texto', texto)
      if (versao) f.set('aviso_versao', versao)
      f.set('aviso_e_teste', body.aviso_e_teste === true)
    }

    if (body.limite_por_ip_minuto !== undefined) {
      const n = Math.max(0, Math.floor(Number(body.limite_por_ip_minuto) || 0))
      f.set('limite_por_ip_minuto', n)
    }

    try {
      $app.save(f)
    } catch (err) {
      return e.internalServerError('Falha ao atualizar: ' + String(err).substring(0, 160))
    }

    return e.json(200, {
      acao: 'atualizado',
      id: f.id,
      aviso_versao: f.getString('aviso_versao'),
      publicado: f.getBool('publicado'),
    })
  },
  $apis.requireAuth(),
)

// ---------- PUBLICAR ----------
routerAdd(
  'POST',
  '/backend/v1/formularios/publicar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin publica')

    const body = e.requestInfo().body || {}
    const id = String(body.id || '')
    const acao = String(body.acao || 'publicar')
    if (!id) return e.badRequestError('id é obrigatório')

    let f
    try {
      f = $app.findRecordById('formularios', id)
    } catch (_) {
      return e.notFoundError('Formulário não encontrado')
    }

    if (acao === 'despublicar') {
      f.set('publicado', false)
      f.set('publicado_em', '')
      try {
        $app.save(f)
      } catch (err) {
        return e.internalServerError('Falha ao despublicar: ' + String(err).substring(0, 140))
      }
      return e.json(200, { acao: 'despublicado', id: f.id })
    }

    // Publicar exige aviso: é o que a pessoa aceita ao enviar. Sem texto, não sobe.
    const texto = String(f.getString('aviso_texto') || '').trim()
    const versao = String(f.getString('aviso_versao') || '').trim()
    if (!texto || !versao) {
      return e.json(400, {
        erro: 'aviso de privacidade ausente',
        motivo: 'sem_aviso',
        detalhe:
          'formulário que coleta dado pessoal não é publicado sem texto de aviso e versão. ' +
          'Configure o texto (o real, ou um de TESTE marcado como teste) antes de publicar.',
      })
    }

    const perguntas = f.get('perguntas')
    const totalPerguntas = Array.isArray(perguntas) ? perguntas.length : 0
    if (totalPerguntas === 0 && body.permitir_sem_perguntas !== true) {
      return e.json(400, {
        erro: 'formulário sem perguntas',
        motivo: 'sem_perguntas',
        detalhe:
          'formulário só com campos-padrão não coleta a dor do produto; exige ao menos 1 pergunta',
      })
    }

    f.set('publicado', true)
    f.set('publicado_em', new Date().toISOString())
    try {
      $app.save(f)
    } catch (err) {
      return e.internalServerError('Falha ao publicar: ' + String(err).substring(0, 140))
    }

    return e.json(200, {
      acao: 'publicado',
      id: f.id,
      link: '/f/' + f.getString('token_publico'),
      aviso_versao: versao,
      aviso_e_teste: f.getBool('aviso_e_teste'),
      alerta_teste: f.getBool('aviso_e_teste')
        ? 'o aviso em uso é de TESTE e a página mostra o selo; trocar pelo real antes de divulgar'
        : null,
    })
  },
  $apis.requireAuth(),
)

// ---------- PÚBLICO (a página lê aqui) ----------
// Sem auth. Não recebe id: recebe o token. Não lista, não vaza rascunho, não mostra outro
// campo além dos que o formulário declara.
routerAdd(
  'GET',
  '/backend/v1/formularios/publico',
  (e) => {
    const query = e.requestInfo().query || {}
    const token = String(query.token || '').trim()
    if (!token) return e.badRequestError('token é obrigatório')

    let f = null
    try {
      const a = $app.findRecordsByFilter('formularios', 'token_publico = {:t}', '', 1, 0, {
        t: token,
      })
      if (a.length > 0) f = a[0]
    } catch (_) {}

    // Token inválido e formulário despublicado respondem IGUAL: não dá para descobrir
    // por tentativa quais formulários existem.
    if (!f || !f.getBool('publicado')) {
      return e.json(404, { erro: 'formulário indisponível', motivo: 'nao_encontrado' })
    }

    let nomeProduto = ''
    try {
      nomeProduto = $app.findRecordById('produtos', f.getString('produto')).getString('nome')
    } catch (_) {}

    // Lê do TEXTO serializado: é o único caminho confiável nesta VM para estrutura vinda de
    // campo json. Sem isso a página renderizaria bytes em vez das perguntas.
    let perguntas = []
    try {
      const t = String(f.getString('perguntas_json') || '')
      if (t) {
        const a = JSON.parse(t)
        if (Array.isArray(a)) perguntas = a
      }
    } catch (_) {
      perguntas = []
    }
    if (perguntas.length === 0) {
      try {
        const b = f.get('perguntas')
        if (Array.isArray(b)) perguntas = b
      } catch (_) {}
    }
    // campos_padrao: lê do TEXTO (campos_json). O `json` não devolve booleano confiável no
    // hook, e o efeito era o cliente não ver CNPJ, cargo e WhatsApp que o admin marcou.
    let campos = {}
    try {
      const t = String(f.getString('campos_json') || '')
      if (t) {
        const lido = JSON.parse(t)
        if (lido && typeof lido === 'object' && !Array.isArray(lido)) campos = lido
      }
    } catch (_) {
      campos = {}
    }
    if (Object.keys(campos).length === 0) {
      try {
        const bruto = f.get('campos_padrao')
        if (bruto) {
          const txt = typeof bruto === 'string' ? bruto : JSON.stringify(bruto)
          const lido = JSON.parse(txt)
          if (lido && typeof lido === 'object') campos = lido
        }
      } catch (_) {}
    }

    // devolve SÓ o que a página precisa desenhar
    return e.json(200, {
      nome: f.getString('nome'),
      slug: f.getString('slug'),
      produto: nomeProduto,
      campos_padrao: {
        nome: campos.nome !== false,
        email: campos.email !== false,
        empresa: campos.empresa !== false,
        cnpj: campos.cnpj === true,
        cargo: campos.cargo === true,
        whatsapp: campos.whatsapp === true,
        linkedin: campos.linkedin === true,
      },
      perguntas: perguntas,
      aviso_texto: f.getString('aviso_texto'),
      aviso_versao: f.getString('aviso_versao'),
      aviso_e_teste: f.getBool('aviso_e_teste'),
    })
  },
  // público: sem requireAuth
)
