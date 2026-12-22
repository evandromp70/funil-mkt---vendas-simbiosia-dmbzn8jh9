// SPEC-3-005 / F3-T16 — o âncora do enriquecimento por fornecedor é o LEAD, não a empresa.
//
// Por quê: no Funil a lista contém LEADS (`lista_membros`), e o lead é que liga empresa e
// pessoa. Um lead pode ainda não ter empresa cadastrada, e nesse caso exigir `empresa` na
// coleção de enriquecimento travaria justamente o caso mais comum da lista fria.
//
// Correção: `empresa` deixa de ser obrigatória e entra `lead`, que é o que o lote conhece.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('enriquecimentos_contato')

    const temLead = (col.fields || []).some(function (f) {
      return f.name === 'lead'
    })
    if (!temLead) {
      col.fields.add(
        new Field({
          name: 'lead',
          type: 'relation',
          collectionId: app.findCollectionByNameOrId('leads').id,
          maxSelect: 1,
        }),
      )
    }

    // empresa passa a opcional
    for (const f of col.fields || []) {
      if (f.name === 'empresa') f.required = false
    }

    col.indexes = [
      'CREATE INDEX idx_enriq_contato_empresa ON enriquecimentos_contato (empresa)',
      'CREATE INDEX idx_enriq_contato_lead ON enriquecimentos_contato (lead)',
      'CREATE INDEX idx_enriq_contato_estado ON enriquecimentos_contato (estado)',
    ]
    app.save(col)
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('enriquecimentos_contato')
      for (const f of col.fields || []) {
        if (f.name === 'empresa') f.required = true
      }
      app.save(col)
    } catch (_) {}
  },
)
