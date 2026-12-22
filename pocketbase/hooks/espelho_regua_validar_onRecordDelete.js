// espelho de consulta — FONTE EXECUTÁVEL É O SKIP (projeto 50182).
// Limpeza pós-SPEC-1-007 (22/10/2026): guarda da régua liberada em ambiente teste.
// Em produção a regra original permanece: só rascunho pode ser apagado.
//
// Renomeado em 25/11/2026: o arquivo se chamava `_espelho_regua_validar_onRecordDelete.js` e
// o Skip recusa nome de hook que começa com `_` ("filenames must start with a letter"), o que
// derrubava TODO apply do projeto com `integrations.ok: false`. O conteúdo é o mesmo.
onRecordDelete((e) => {
  const rec = e.record
  // limpeza pós-SPEC-1-007: em ambiente teste, fixtures podem ser apagadas
  if (rec.getString('ambiente') === 'teste') return e.next()
  if (rec.getString('status') !== 'rascunho')
    throw new BadRequestError(
      'Só rascunho pode ser apagado — versões aprovadas/arquivadas permanecem no histórico.',
    )
  return e.next()
}, 'regras_produto')
