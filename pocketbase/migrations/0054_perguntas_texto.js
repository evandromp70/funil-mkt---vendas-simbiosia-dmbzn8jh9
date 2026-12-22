// SPEC-3-004 · emenda de 25/11/2026 (decisão do José: o cadastro de pessoa vive no Funil).
//
// Duas coisas nesta migração:
//
// 1. `perguntas_json` (TEXTO) — a correção do defeito da F3-T14.
//    Campo `json` do Skip chega no hook como map do Go: ler um booleano dentro dele devolve
//    `undefined`. Foi assim que a pergunta OPCIONAL passou a ser exigida e o formulário
//    recusou todo envio. Tentei três contornos no hook e todos falharam.
//    Texto a VM lê sem tropeço: grava-se JSON serializado e o hook faz JSON.parse, que
//    devolve objeto JS comum, onde `q.obrigatoria` é confiável.
//    O campo `json` antigo fica: serve para a leitura via e.json (que serializa certo) e
//    para a tela. Quem DECIDE a validação é `perguntas_json`.
//
// 2. Remove `perguntas_opcionais` — campo que a migração 0053 criou na versão errada
//    (tipo `json`, mesmo problema) e que nenhum código usa. Lixo de schema, sai.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('formularios')

    // ---- 1. campo de texto para as perguntas ----
    const temTexto = (col.fields || []).some(function (f) {
      return f.name === 'perguntas_json'
    })
    if (!temTexto) {
      col.fields.add(new Field({ name: 'perguntas_json', type: 'text' }))
      app.save(col)
    }

    // ---- 2. remove o campo criado na versão errada da 0053 ----
    try {
      const col2 = app.findCollectionByNameOrId('formularios')
      const lixo = (col2.fields || []).find(function (f) {
        return f.name === 'perguntas_opcionais'
      })
      if (lixo) {
        col2.fields.remove(lixo.id)
        app.save(col2)
      }
    } catch (_) {}

    // ---- 3. preenche perguntas_json nos formulários que já existem ----
    // Sem este passo, formulário criado antes da correção fica sem perguntas para validar.
    try {
      const regs = app.findRecordsByFilter('formularios', "id != ''", '', 500, 0, {})
      for (let i = 0; i < regs.length; i++) {
        const r = regs[i]
        if (String(r.getString('perguntas_json') || '')) continue
        const p = r.get('perguntas')
        // o valor bruto pode vir como array de maps: monta o texto item a item
        let arr = []
        if (p && typeof p.length === 'number') {
          for (let k = 0; k < p.length; k++) {
            const item = p[k]
            const o = {}
            if (item && typeof item === 'object') {
              const ks = Object.keys(item)
              for (let j = 0; j < ks.length; j++) o[ks[j]] = item[ks[j]]
            }
            arr.push(o)
          }
        }
        r.set('perguntas_json', JSON.stringify(arr))
        app.save(r)
      }
    } catch (err) {
      // não derruba a migração: o hook cai para o campo json quando o texto está vazio
      try {
        app.logger().warn('0054: falha ao preencher perguntas_json', 'err', String(err))
      } catch (_) {}
    }
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('formularios')
      const f = (col.fields || []).find(function (x) {
        return x.name === 'perguntas_json'
      })
      if (f) col.fields.remove(f.id)
      app.save(col)
    } catch (_) {}
  },
)
