// SPEC-3-004 — `campos_padrao` também em TEXTO.
//
// Terceira vez que a mesma armadilha aparece nesta spec: campo `json` do Skip não é objeto JS
// no hook. Consequência concreta aqui: o admin marcou CNPJ, cargo e WhatsApp, e a página
// pública devolveu só nome, e-mail e empresa — os três campos pedidos simplesmente não
// existiam para o cliente.
//
// `campos_json` (texto) passa a ser a fonte que DECIDE o que a página mostra. O campo `json`
// fica como está, para leitura pela API nativa e pela tela.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('formularios')
    const tem = (col.fields || []).some(function (f) {
      return f.name === 'campos_json'
    })
    if (!tem) {
      col.fields.add(new Field({ name: 'campos_json', type: 'text' }))
      app.save(col)
    }

    // preenche os formulários que já existem, com o padrão que o desenho usa
    try {
      const regs = app.findRecordsByFilter('formularios', "id != ''", '', 500, 0, {})
      for (let i = 0; i < regs.length; i++) {
        const r = regs[i]
        if (String(r.getString('campos_json') || '')) continue
        const padrao = {
          nome: true,
          email: true,
          empresa: true,
          cnpj: false,
          cargo: false,
          whatsapp: false,
          linkedin: false,
        }
        r.set('campos_json', JSON.stringify(padrao))
        app.save(r)
      }
    } catch (_) {}
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('formularios')
      const f = (col.fields || []).find(function (x) {
        return x.name === 'campos_json'
      })
      if (f) col.fields.remove(f.id)
      app.save(col)
    } catch (_) {}
  },
)
