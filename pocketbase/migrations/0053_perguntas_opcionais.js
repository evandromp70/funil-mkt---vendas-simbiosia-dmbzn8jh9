// SPEC-3-004 — lista plana de perguntas opcionais.
//
// Campo JSON do Skip chega como map do Go, e ler um booleano dentro dele (`q.obrigatoria`)
// devolve undefined: o formulário passou a exigir pergunta opcional e recusou TODO envio.
// Array de STRINGS a VM lê sem tropeço. Guardar os ids opcionais separados, na forma mais
// simples que funciona, é melhor que insistir numa leitura que já falhou três vezes.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('formularios')
    if (col.fields.getByName && col.fields.getByName('perguntas_opcionais')) return
    const tem = (col.fields || []).some(function (f) {
      return f.name === 'perguntas_opcionais'
    })
    if (tem) return
    col.fields.add(new Field({ name: 'perguntas_opcionais', type: 'json' }))
    app.save(col)
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('formularios')
      const f = (col.fields || []).find(function (x) {
        return x.name === 'perguntas_opcionais'
      })
      if (f) col.fields.remove(f.id)
      app.save(col)
    } catch (_) {}
  },
)
