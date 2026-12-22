// SPEC-3-005 / F3-T16 — onde o faturamento do fornecedor é gravado.
//
// O defeito que esta migração corrige: o faturamento vinha do fornecedor (cobrando crédito)
// e era escrito em `empresas.atributos`, campo `json`. O save passava sem erro, mas o valor
// NÃO ficava gravado — a prova leu `atributos: None` logo depois. Escrita em campo json pelo
// hook desta VM é o mesmo terreno que já deu problema no `perguntas_json` (F3-T14) e no
// `resposta_json` do cache (F3-T15).
//
// Correção: campos de TEXTO dedicados. Texto funciona, é auditável e não esconde falha.
// A fonte e a data ficam junto do valor, como a RN-01 exige.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('empresas')
    const existentes = (col.fields || []).map(function (f) {
      return f.name
    })

    const adicionar = function (nome, tipo, extra) {
      if (existentes.indexOf(nome) !== -1) return
      const def = { name: nome, type: tipo }
      if (extra) {
        const chaves = Object.keys(extra)
        for (let i = 0; i < chaves.length; i++) def[chaves[i]] = extra[chaves[i]]
      }
      col.fields.add(new Field(def))
    }

    adicionar('faturamento_faixa', 'text')
    adicionar('faturamento_fonte', 'text')
    adicionar('faturamento_consultado_em', 'text')
    adicionar('receita_situacao', 'text')

    app.save(col)
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('empresas')
      for (const nome of [
        'faturamento_faixa',
        'faturamento_fonte',
        'faturamento_consultado_em',
        'receita_situacao',
      ]) {
        const f = (col.fields || []).find(function (x) {
          return x.name === nome
        })
        if (f) col.fields.remove(f.id)
      }
      app.save(col)
    } catch (_) {}
  },
)
