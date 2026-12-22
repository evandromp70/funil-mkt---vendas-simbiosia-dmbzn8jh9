// Aponta cada conector para a chave que REALMENTE existe no cofre.
//
// O que eu tinha dito errado antes: `segredo_chave` não estava vazia — ela tem o nome
// esperado (`FORNECEDOR_API_KEY`, `WHATSAPP_API_KEY`...). O problema é que o cofre guarda
// esses segredos com OUTROS nomes (`LUSHA_API_KEY`, `WHATSAPP_API_KEY_978318811`), então
// `$secrets.get(nome_esperado)` devolve vazio e o conector reporta "aguardando chave" com a
// credencial presente.
//
// Corrigir o NOME no banco é mais barato e menos arriscado que recriar o segredo: o valor
// nunca é tocado, só o ponteiro.
//
// Só troco quando o nome atual está vazio no cofre E o alternativo está preenchido.
// Nome que já funciona não é mexido: mudar ponteiro que funciona é trocar defeito por defeito.
migrate(
  (app) => {
    // alternativa: nome que existe no cofre hoje
    const MAPA = {
      fornecedor_dados: 'LUSHA_API_KEY',
      whatsapp: 'WHATSAPP_API_KEY_978318811',
    }

    const lerSegredo = function (nome) {
      if (!nome) return ''
      try {
        return String($secrets.get(nome) || '')
      } catch (_) {
        return ''
      }
    }

    const slugs = Object.keys(MAPA)
    for (let i = 0; i < slugs.length; i++) {
      const slug = slugs[i]
      const alternativa = MAPA[slug]
      let regs = []
      try {
        regs = app.findRecordsByFilter('conectores', 'slug = {:s}', '', 10, 0, { s: slug })
      } catch (_) {}
      for (let k = 0; k < regs.length; k++) {
        const r = regs[k]
        const atual = String(r.getString('segredo_chave') || '')
        const valorAtual = lerSegredo(atual)
        if (valorAtual) continue // já funciona: não mexe
        if (!lerSegredo(alternativa)) continue // alternativa também vazia: nada a fazer
        r.set('segredo_chave', alternativa)
        // situação é consequência: sem chave, aguardando; com chave, ativo (se não pausado)
        if (String(r.getString('situacao') || '') === 'aguardando_chave') {
          r.set('situacao', 'ativo')
        }
        try {
          app.save(r)
          try {
            app
              .logger()
              .info(
                '0055: conector apontado para chave existente',
                'slug',
                slug,
                'chave',
                alternativa,
              )
          } catch (_) {}
        } catch (_) {}
      }
    }
  },
  (app) => {
    // Reverte para os nomes originais do desenho.
    const ORIGINAL = {
      fornecedor_dados: 'FORNECEDOR_API_KEY',
      whatsapp: 'WHATSAPP_API_KEY',
    }
    const slugs = Object.keys(ORIGINAL)
    for (let i = 0; i < slugs.length; i++) {
      const slug = slugs[i]
      let regs = []
      try {
        regs = app.findRecordsByFilter('conectores', 'slug = {:s}', '', 10, 0, { s: slug })
      } catch (_) {}
      for (let k = 0; k < regs.length; k++) {
        regs[k].set('segredo_chave', ORIGINAL[slug])
        try {
          app.save(regs[k])
        } catch (_) {}
      }
    }
  },
)
