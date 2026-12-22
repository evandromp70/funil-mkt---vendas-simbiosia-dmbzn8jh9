// CORREÇÃO (02/12/2026) — ativar produto estava impossível para o admin.
//
// O sintoma que o José viu: "Não deu certo. Only superusers can perform this action" ao clicar
// em "Ativar produto".
//
// Causa: a coleção `produtos` ficou com `updateRule: null`. Em PocketBase, regra nula não
// significa "aberta para admin": significa "só superuser". Então nenhuma atualização passava
// pela API, nem a do próprio administrador do app. Ativar produto é um update (`ativo: true`),
// logo era impossível por construção.
//
// Origem provável: a migração de ACL dos produtos fechou a escrita para proteger do operador
// (PRODUTO-ACL: operador só lê). Fechou demais, e a funcionalidade de ativação morreu junto.
// Regra dura que isso reforça: fechar escrita tem que deixar o admin dentro, senão a tela
// oferece um botão que o backend recusa sempre.
//
// A tela continua mostrando o erro do servidor, e é isso que se quer: falha de permissão não
// se disfarça de sucesso.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('produtos')

    // Admin escreve; operador continua só lendo (o requisito original é preservado).
    col.updateRule = "@request.auth.id != '' && @request.auth.role = 'admin'"

    // A leitura permanece como está (qualquer autenticado), porque a régua e a pontuação
    // consultam produtos sem serem admin.
    app.save(col)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('produtos')
    col.updateRule = null
    app.save(col)
  },
)
