// SPEC-3-003 / F3-T09 — rotas de conectores e cofre (COFRE-SEM-VAZAMENTO).
//
// A regra que este arquivo existe para garantir:
//
//   NENHUMA CREDENCIAL APARECE em resposta de API, tela, log, Git ou evidência.
//
// Como isso é garantido, e não só prometido:
//   1. A credencial mora no armazenamento de segredos do Skip (`$secrets`). O banco guarda
//      apenas o NOME da chave (`segredo_chave`).
//   2. Toda resposta passa por uma função de máscara que devolve `configurada: true/false`
//      e, quando configurada, os 4 ÚLTIMOS caracteres. Nada mais. O valor completo nunca
//      entra no objeto de resposta — não é filtro de tela, é ausência no payload.
//   3. Nenhum log recebe o valor. O log recebe o slug do conector e o status.
//   4. A rota de "testar credencial" faz a chamada no backend e devolve OK/ERRO, nunca o
//      corpo da resposta do fornecedor.
//
// Toda a lógica é INLINE no callback (VM própria do Skip: declaração de topo não é visível).

// ---------- LISTAR CONECTORES ----------
// Somente admin. Vendedor não vê conector (SPEC: "vendedor não vê conectores").
routerAdd(
  'GET',
  '/backend/v1/conectores',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin vê conectores')

    const query = e.requestInfo().query || {}
    const ambiente = String(query.ambiente || 'teste')

    let regs = []
    try {
      regs = $app.findRecordsByFilter('conectores', 'ambiente = {:a}', 'nome', 200, 0, {
        a: ambiente,
      })
    } catch (err) {
      return e.internalServerError('Falha ao ler conectores: ' + String(err).substring(0, 160))
    }

    const itens = []
    for (let i = 0; i < regs.length; i++) {
      const r = regs[i]
      const nomeChave = String(r.getString('segredo_chave') || '')
      // AQUI é o coração da regra: o valor completo nunca é lido para a resposta.
      // Leio apenas para saber se existe e para pegar os 4 últimos caracteres.
      let configurada = false
      let sufixo = ''
      try {
        const valor = nomeChave ? String($secrets.get(nomeChave) || '') : ''
        configurada = valor.length > 0
        if (configurada && valor.length >= 4) sufixo = valor.substring(valor.length - 4)
      } catch (_) {}

      const teto = Number(r.get('teto_centavos') || 0)
      const custo = Number(r.get('custo_centavos') || 0)

      itens.push({
        id: r.id,
        nome: r.getString('nome'),
        slug: r.getString('slug'),
        fornecedor: r.getString('fornecedor'),
        categoria: r.getString('categoria'),
        modo: r.getString('modo'),
        situacao: r.getString('situacao'),
        pausa_motivo: r.getString('pausa_motivo'),
        pausa_em: r.getString('pausa_em'),
        credencial: {
          // nome da variável do cofre: isso pode aparecer, é o rótulo não o valor
          variavel: nomeChave,
          configurada: configurada,
          sufixo: sufixo,
          // fonte pública gratuita: não há credencial para faltar, e a tela precisa dizer
          // isso em vez de deixar alguém procurando uma chave inexistente
          sem_custo: r.getBool('sem_custo') === true,
        },
        teto_centavos: teto,
        custo_centavos: custo,
        custo_mes: r.getString('custo_mes'),
        teto_atingido: teto > 0 && custo >= teto,
        teto_ausente: teto === 0,
        erros_seguidos: Number(r.get('erros_seguidos') || 0),
        ultimo_sucesso_em: r.getString('ultimo_sucesso_em'),
        ultimo_erro: r.getString('ultimo_erro'),
        ultimo_erro_em: r.getString('ultimo_erro_em'),
        observacoes: r.getString('observacoes'),
      })
    }

    return e.json(200, {
      total: itens.length,
      ambiente: ambiente,
      conectores: itens,
      // Trilha de auditoria leve: quem viu conectores agora.
      lido_por: e.auth.id,
    })
  },
  $apis.requireAuth(),
)

// ---------- ALTERAR MODO / TETO ----------
// Admin muda o que é decisão: modo (desligado/simulador/piloto) e teto de custo.
// O que é consequência de uso (situação, custo, erros) NÃO se digita.
routerAdd(
  'POST',
  '/backend/v1/conectores/configurar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin configura')

    const body = e.requestInfo().body || {}
    const id = String(body.id || '')
    if (!id) return e.badRequestError('id é obrigatório')

    let con
    try {
      con = $app.findRecordById('conectores', id)
    } catch (_) {
      return e.notFoundError('Conector não encontrado')
    }

    const nomeChave = String(con.getString('segredo_chave') || '')
    let temChave = false
    try {
      temChave = nomeChave ? String($secrets.get(nomeChave) || '').length > 0 : false
    } catch (_) {}

    // ---- modo ----
    if (body.modo !== undefined) {
      const modo = String(body.modo)
      if (['desligado', 'simulador', 'piloto'].indexOf(modo) === -1)
        return e.badRequestError('modo inválido: ' + modo)

      // RN-02: sem credencial, o conector NÃO passa do simulador.
      // Exceção legítima: fonte pública gratuita não tem credencial para faltar.
      if (modo === 'piloto' && !temChave && con.getBool('sem_custo') !== true) {
        return e.json(400, {
          erro: 'credencial ausente',
          motivo: 'aguardando_chave',
          detalhe:
            'o modo piloto exige credencial no cofre. A tela mostra a variável esperada (' +
            nomeChave +
            ').',
        })
      }

      // RN-05: conector PAGO sem teto não sai do simulador.
      // Fonte pública e gratuita (BrasilAPI) não entra aqui: sem_custo = true significa que
      // não há gasto para limitar, e exigir teto de quem não cobra só travava a operação.
      // A distinção vive no dado (campo `sem_custo`), não no nome da categoria.
      const ehSemCusto = con.getBool('sem_custo') === true
      const categoriasPagas = ehSemCusto ? [] : ['dados', 'email', 'whatsapp', 'linkedin']
      const teto = Number(con.get('teto_centavos') || 0)
      let tetoNovo = teto
      if (body.teto_centavos !== undefined) {
        tetoNovo = Math.max(0, Math.floor(Number(body.teto_centavos) || 0))
      }
      if (
        modo === 'piloto' &&
        categoriasPagas.indexOf(String(con.getString('categoria'))) !== -1 &&
        tetoNovo === 0
      ) {
        return e.json(400, {
          erro: 'teto de custo ausente',
          motivo: 'teto_ausente',
          detalhe:
            'conector pago não sai do simulador sem teto de custo definido (RN-05). Defina o teto mensal.',
        })
      }

      con.set('modo', modo)
      // sair do piloto/desligado limpa pausa de falha; entrar em piloto exige estar ativo
      if (modo === 'desligado') {
        con.set('situacao', 'aguardando_chave')
      } else if (modo === 'piloto') {
        con.set('situacao', 'ativo')
        con.set('pausa_motivo', '')
        con.set('pausa_em', '')
      } else {
        con.set('situacao', temChave ? 'ativo' : 'aguardando_chave')
      }
    }

    // ---- teto ----
    if (body.teto_centavos !== undefined) {
      const teto = Math.max(0, Math.floor(Number(body.teto_centavos) || 0))
      con.set('teto_centavos', teto)
    }

    if (body.observacoes !== undefined) con.set('observacoes', String(body.observacoes || ''))

    try {
      $app.save(con)
    } catch (err) {
      return e.internalServerError('Falha ao salvar: ' + String(err).substring(0, 160))
    }

    $app
      .logger()
      .info(
        'conectores: configuração alterada',
        'slug',
        String(con.getString('slug')),
        'modo',
        String(con.getString('modo')),
        'por',
        e.auth.id,
      )

    // Resposta sem credencial — mesma máscara da listagem.
    let sufixo = ''
    try {
      const valor = nomeChave ? String($secrets.get(nomeChave) || '') : ''
      if (valor.length >= 4) sufixo = valor.substring(valor.length - 4)
    } catch (_) {}

    return e.json(200, {
      id: con.id,
      slug: con.getString('slug'),
      modo: con.getString('modo'),
      situacao: con.getString('situacao'),
      teto_centavos: Number(con.get('teto_centavos') || 0),
      credencial: { variavel: nomeChave, configurada: temChave, sufixo: sufixo },
    })
  },
  $apis.requireAuth(),
)

// ---------- PAUSAR / RETOMAR ----------
// Pausa manual do admin e retomada. A pausa automática é da F3-T11.
routerAdd(
  'POST',
  '/backend/v1/conectores/pausar',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin pausa')

    const body = e.requestInfo().body || {}
    const id = String(body.id || '')
    const acao = String(body.acao || 'pausar')
    const motivo = String(body.motivo || 'pausa manual do admin')
    if (!id) return e.badRequestError('id é obrigatório')

    let con
    try {
      con = $app.findRecordById('conectores', id)
    } catch (_) {
      return e.notFoundError('Conector não encontrado')
    }

    if (acao === 'retomar') {
      con.set('situacao', 'ativo')
      con.set('pausa_motivo', '')
      con.set('pausa_em', '')
      con.set('erros_seguidos', 0)
    } else {
      con.set('situacao', 'pausado')
      con.set('pausa_motivo', motivo.substring(0, 200))
      con.set('pausa_em', new Date().toISOString())
    }

    try {
      $app.save(con)
    } catch (err) {
      return e.internalServerError('Falha ao salvar: ' + String(err).substring(0, 160))
    }

    $app
      .logger()
      .info('conectores: ' + acao, 'slug', String(con.getString('slug')), 'por', e.auth.id)

    return e.json(200, {
      id: con.id,
      slug: con.getString('slug'),
      situacao: con.getString('situacao'),
      pausa_motivo: con.getString('pausa_motivo'),
    })
  },
  $apis.requireAuth(),
)

// ---------- VERIFICAR CREDENCIAL (sem vazar) ----------
// Diz se a credencial existe e, opcionalmente, se o fornecedor a aceita. NUNCA devolve o valor
// nem o corpo da resposta do fornecedor: só ok/erro e o status HTTP.
routerAdd(
  'POST',
  '/backend/v1/conectores/verificar-credencial',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin verifica')

    const body = e.requestInfo().body || {}
    const id = String(body.id || '')
    if (!id) return e.badRequestError('id é obrigatório')

    let con
    try {
      con = $app.findRecordById('conectores', id)
    } catch (_) {
      return e.notFoundError('Conector não encontrado')
    }

    const nomeChave = String(con.getString('segredo_chave') || '')
    let valor = ''
    try {
      valor = nomeChave ? String($secrets.get(nomeChave) || '') : ''
    } catch (_) {}

    if (!valor) {
      return e.json(200, {
        slug: con.getString('slug'),
        variavel: nomeChave,
        configurada: false,
        valida: false,
        detalhe: 'credencial ausente no cofre: o conector fica no simulador (RN-02)',
      })
    }

    // Existe. Não testamos contra o fornecedor sem URL configurada: dizer "válida" sem testar
    // seria mentira útil, que é pior que ausência de informação.
    return e.json(200, {
      slug: con.getString('slug'),
      variavel: nomeChave,
      configurada: true,
      sufixo: valor.length >= 4 ? valor.substring(valor.length - 4) : '',
      valida: null,
      detalhe:
        'credencial presente no cofre. A validação contra o fornecedor acontece no primeiro uso real (F3-T11 registra o resultado).',
    })
  },
  $apis.requireAuth(),
)

// ---------- RECONCILIAR SITUAÇÃO COM O COFRE ----------
// Quando alguém coloca a chave direto no Skip, o banco não fica sabendo. Sem esta rota, a tela
// continuaria dizendo "aguardando chave" com a credencial já presente — estado mentiroso.
// Recalcula `situacao` a partir do que o cofre realmente tem. Idempotente.
routerAdd(
  'POST',
  '/backend/v1/conectores/reconciliar-situacao',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin reconcilia')

    const query = e.requestInfo().query || {}
    const body = e.requestInfo().body || {}
    const ambiente = String(body.ambiente || query.ambiente || 'teste')

    let regs = []
    try {
      regs = $app.findRecordsByFilter('conectores', 'ambiente = {:a}', 'nome', 200, 0, {
        a: ambiente,
      })
    } catch (_) {}

    let ajustados = 0
    const detalhe = []
    for (let i = 0; i < regs.length; i++) {
      const r = regs[i]
      const nomeChave = String(r.getString('segredo_chave') || '')
      let temChave = false
      try {
        temChave = nomeChave ? String($secrets.get(nomeChave) || '').length > 0 : false
      } catch (_) {}

      const situacaoAtual = String(r.getString('situacao') || '')
      const modoAtual = String(r.getString('modo') || '')
      const semCusto = r.getBool('sem_custo') === true
      let situacaoNova = situacaoAtual

      // Fonte pública gratuita: a situação correta é `ativo`, porque não há credencial para
      // faltar. Antes esta rota rebaixava a Receita para `aguardando_chave` a cada chamada,
      // e a tela passava a pedir uma chave que não existe.
      if (semCusto && situacaoAtual === 'aguardando_chave') {
        situacaoNova = 'ativo'
      }

      // Pausa por falha NÃO é desfeita por esta rota: quem pausa é o monitor, quem retoma é
      // o admin. Aqui só ajusto o que é puramente "tem ou não tem chave".
      if (situacaoAtual === 'aguardando_chave' && temChave) {
        situacaoNova = 'ativo'
      } else if (situacaoAtual === 'ativo' && !temChave && modoAtual !== 'desligado' && !semCusto) {
        situacaoNova = 'aguardando_chave'
      }

      if (situacaoNova !== situacaoAtual) {
        r.set('situacao', situacaoNova)
        try {
          $app.save(r)
          ajustados++
          detalhe.push({
            slug: r.getString('slug'),
            de: situacaoAtual,
            para: situacaoNova,
            credencial_configurada: temChave,
          })
        } catch (_) {}
      }
    }

    return e.json(200, {
      ambiente: ambiente,
      analisados: regs.length,
      ajustados: ajustados,
      detalhe: detalhe,
    })
  },
  $apis.requireAuth(),
)

// ---------- AUDITORIA ----------
// Quem mexeu em conector, quando e o quê. Sem credencial, sem payload.
routerAdd(
  'GET',
  '/backend/v1/conectores/auditoria',
  (e) => {
    if (!e.auth) return e.unauthorizedError('Autenticação necessária')
    if (e.auth.getString('role') !== 'admin') return e.forbiddenError('Só admin vê auditoria')

    // Auditoria mora no log do backend (logger), que é o registro durável do Skip.
    // Aqui devolvemos o que dá para afirmar pelo estado atual, sem inventar trilha.
    const query = e.requestInfo().query || {}
    const ambiente = String(query.ambiente || 'teste')

    let regs = []
    try {
      regs = $app.findRecordsByFilter('conectores', 'ambiente = {:a}', 'nome', 200, 0, {
        a: ambiente,
      })
    } catch (_) {}

    const resumo = []
    for (let i = 0; i < regs.length; i++) {
      const r = regs[i]
      resumo.push({
        slug: r.getString('slug'),
        modo: r.getString('modo'),
        situacao: r.getString('situacao'),
        pausa_motivo: r.getString('pausa_motivo'),
        pausa_em: r.getString('pausa_em'),
        ultimo_sucesso_em: r.getString('ultimo_sucesso_em'),
        ultimo_erro_em: r.getString('ultimo_erro_em'),
        ultimo_erro: String(r.getString('ultimo_erro') || '').substring(0, 120),
        atualizado_em: r.getString('updated'),
      })
    }

    return e.json(200, {
      ambiente: ambiente,
      total: resumo.length,
      estado_atual: resumo,
      onde_esta_a_trilha:
        'o histórico completo de cada alteração está no log do backend (logger). Esta rota mostra o estado atual, que é o que o admin precisa para decidir.',
    })
  },
  $apis.requireAuth(),
)
