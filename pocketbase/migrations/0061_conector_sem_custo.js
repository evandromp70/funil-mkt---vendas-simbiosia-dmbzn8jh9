// SPEC-3-003 / correção de declaração — fonte gratuita não é fonte paga.
//
// O problema que esta migração corrige, medido em 25/11/2026:
//
//   O conector `receita` aparecia na tela como `aguardando_chave`, esperando `RECEITA_API_KEY`.
//   Mas a consulta de CNPJ usa a BrasilAPI, que **não tem chave** e já funciona: 3 pendências
//   gravadas, chamadas reais feitas. A tela mentia, e quem olhasse ia procurar uma credencial
//   que nunca vai existir.
//
// Causa: a RN-05 trata toda categoria `dados` como paga, então exige teto de custo e, sem
// chave, marca `aguardando_chave`. Isso está certo para fornecedor pago (Lusha) e errado para
// fonte pública (BrasilAPI). São coisas diferentes e precisam ser distinguíveis no dado.
//
// Correção: campo `sem_custo`. Quando verdadeiro, o conector não exige credencial nem teto,
// porque não há gasto para limitar. Quem paga continua exigindo os dois.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('conectores')

    const tem = (col.fields || []).some(function (f) {
      return f.name === 'sem_custo'
    })
    if (!tem) {
      col.fields.add(new Field({ name: 'sem_custo', type: 'bool' }))
    }
    app.save(col)

    // Marca a Receita como fonte pública gratuita e corrige a declaração que mentia.
    try {
      const rs = app.findRecordsByFilter('conectores', 'slug = {:s}', '', 5, 0, { s: 'receita' })
      for (let i = 0; i < rs.length; i++) {
        const r = rs[i]
        r.set('sem_custo', true)
        r.set('segredo_chave', '') // não existe chave: a fonte é aberta
        r.set('situacao', 'ativo')
        r.set('modo', 'piloto') // roda de verdade, na Fábrica
        r.set('teto_centavos', 0) // nada a limitar
        r.set('custo_centavos', 0)
        r.set('custo_mes', 'gratuito (BrasilAPI)')
        r.set(
          'observacoes',
          'Fonte publica e gratuita (BrasilAPI/Receita): nao exige credencial. ' +
            'O adaptador roda na Fabrica (enriquecer_receita.js), nao neste app. ' +
            'Este registro existe para a operacao ver o estado real da fonte.',
        )
        app.save(r)
      }
    } catch (_) {}

    // O WhatsApp tem chave no cofre mas segue em simulador: declara por que, para a tela
    // não sugerir que só falta a chave.
    try {
      const ws = app.findRecordsByFilter('conectores', 'slug = {:s}', '', 5, 0, { s: 'whatsapp' })
      for (let i = 0; i < ws.length; i++) {
        const w = ws[i]
        if (
          String(w.getString('situacao')) === 'ativo' &&
          String(w.getString('modo')) === 'simulador'
        ) {
          w.set(
            'observacoes',
            'Chave presente no cofre, mas o canal segue em simulador: falta verificacao do ' +
              'negocio na Meta e modelos de mensagem aprovados. Chave de API nao e canal funcionando.',
          )
          app.save(w)
        }
      }
    } catch (_) {}
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('conectores')
      const f = (col.fields || []).find(function (x) {
        return x.name === 'sem_custo'
      })
      if (f) col.fields.remove(f.id)
      app.save(col)
    } catch (_) {}
  },
)
