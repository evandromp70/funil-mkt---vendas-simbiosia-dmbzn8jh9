// Produtos e réguas (versão 3, 23/11/2026): lista de produtos com progresso à esquerda e, à direita,
// o passo a passo do produto escolhido: Dados → Entrevista → Régua → Ativação.
// Admin cadastra/edita/ativa; operador só lê (escrita negada no backend — PRODUTO-ACL).
// Produto novo nasce rascunho/inativo; a ativação é manual do admin e exige régua aprovada.
import { useEffect, useState } from 'react'
import { Check, Plus } from 'lucide-react'
import pb from '@/lib/pocketbase/client'
import { toast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'
import {
  getProdutos,
  alternarAtivo,
  ROTULO_DEGRAU,
  ROTULO_ATENDIMENTO,
  type Produto,
} from '@/services/produtos'
import EditorRegua from '@/components/produtos/EditorRegua'
import EntrevistaProduto from '@/components/produtos/EntrevistaProduto'
import ProdutoForm from '@/components/produtos/ProdutoForm'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

type Registro = Record<string, unknown> & { id: string }
type Aba = 'dados' | 'entrevista' | 'regua'

function Passo({
  n,
  rotulo,
  feito,
  atual,
  aoClicar,
}: {
  n: number
  rotulo: string
  feito: boolean
  atual?: boolean
  aoClicar?: () => void
}) {
  return (
    <button
      type="button"
      onClick={aoClicar}
      disabled={!aoClicar}
      className={cn(
        'flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors',
        atual ? 'border-primary bg-accent font-medium' : 'bg-card',
        aoClicar ? 'hover:bg-muted/60' : 'cursor-default',
      )}
    >
      <span
        className={cn(
          'flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold',
          feito ? 'bg-emerald-500 text-white' : 'bg-muted text-muted-foreground',
        )}
      >
        {feito ? <Check className="h-3 w-3" /> : n}
      </span>
      {rotulo}
    </button>
  )
}

function Mini({ ok, rotulo }: { ok: boolean; rotulo: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]',
        ok ? 'bg-emerald-100 text-emerald-800' : 'bg-muted text-muted-foreground',
      )}
    >
      {ok && <Check className="h-3 w-3" />}
      {rotulo}
    </span>
  )
}

export default function Produtos() {
  const [produtos, setProdutos] = useState<Produto[]>([])
  const [entrevistas, setEntrevistas] = useState<Record<string, Registro>>({})
  const [reguas, setReguas] = useState<Record<string, Registro[]>>({})
  const [carregando, setCarregando] = useState(true)
  const [selecionadoId, setSelecionadoId] = useState('')
  const [aba, setAba] = useState<Aba>('dados')
  const [novoAberto, setNovoAberto] = useState(false)
  const [alternando, setAlternando] = useState(false)

  const carregar = async (selecionar?: string) => {
    try {
      const [lista, ents, regs] = await Promise.all([
        getProdutos(),
        pb
          .collection('entrevista_produtos')
          .getFullList()
          .catch(() => []),
        pb
          .collection('regras_produto')
          .getFullList({ sort: '-versao' })
          .catch(() => []),
      ])
      setProdutos(lista)
      const me: Record<string, Registro> = {}
      for (const e of ents as unknown as Registro[]) {
        const k = String(e.produto)
        if (!me[k]) me[k] = e
      }
      const mr: Record<string, Registro[]> = {}
      for (const r of regs as unknown as Registro[]) {
        const k = String(r.produto)
        mr[k] = [...(mr[k] ?? []), r]
      }
      setEntrevistas(me)
      setReguas(mr)
      setSelecionadoId(
        (anterior) =>
          selecionar ?? (lista.some((p) => p.id === anterior) ? anterior : (lista[0]?.id ?? '')),
      )
    } catch (e) {
      toast({
        title: 'Não deu certo',
        description: 'Não consegui carregar os produtos: ' + String((e as Error).message ?? e),
        variant: 'destructive',
      })
    } finally {
      setCarregando(false)
    }
  }

  useEffect(() => {
    void carregar()
  }, [])

  const situacaoDe = (p: Produto) => {
    const lista = reguas[p.id] ?? []
    return {
      entrevista: String(entrevistas[p.id]?.status ?? ''),
      vigente: lista.find((v) => v.status === 'aprovada'),
      rascunho: lista.find((v) => v.status === 'rascunho'),
    }
  }

  const selecionado = produtos.find((p) => p.id === selecionadoId)
  const sit = selecionado ? situacaoDe(selecionado) : null

  const proximoPasso = (): string => {
    if (!selecionado || !sit) return ''
    if (sit.entrevista !== 'confirmada') return 'Próximo passo: responder e confirmar a entrevista.'
    if (!sit.vigente) return 'Próximo passo: configurar e aprovar a régua.'
    if (!selecionado.ativo) return 'Próximo passo: ativar o produto.'
    return 'Produto ativo e pontuando os leads que chegam.'
  }

  const alternar = async () => {
    if (!selecionado || !sit) return
    if (!selecionado.ativo && !sit.vigente) {
      toast({
        title: 'Falta a régua',
        description: 'Aprove a régua do produto antes de ativá-lo.',
        variant: 'destructive',
      })
      return
    }
    setAlternando(true)
    try {
      await alternarAtivo(selecionado.id, !selecionado.ativo)
      toast({ title: selecionado.ativo ? 'Produto inativado' : 'Produto ativado' })
      await carregar()
    } catch (e) {
      toast({
        title: 'Não deu certo',
        description: String((e as Error).message ?? e),
        variant: 'destructive',
      })
    } finally {
      setAlternando(false)
    }
  }

  const aoCadastrar = async (idCriado?: string) => {
    setNovoAberto(false)
    await carregar(idCriado)
    if (idCriado) setAba('entrevista')
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Produtos e réguas</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Cada produto passa por quatro passos: dados, entrevista, régua e ativação. A régua dá
            uma nota de 0 a 100 aos leads e os separa em faixas de A a D.
          </p>
        </div>
        <Button onClick={() => setNovoAberto(true)}>
          <Plus className="h-4 w-4" /> Novo produto
        </Button>
      </div>

      {carregando && <p className="text-sm text-muted-foreground">Carregando…</p>}

      {!carregando && produtos.length === 0 && (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <p className="text-lg font-medium">Nenhum produto cadastrado ainda</p>
            <p className="max-w-md text-sm text-muted-foreground">
              Comece pelo FAROL 2027: o modelo já traz os dados, as respostas da entrevista e uma
              régua para você ajustar.
            </p>
            <Button onClick={() => setNovoAberto(true)}>
              <Plus className="h-4 w-4" /> Cadastrar o primeiro produto
            </Button>
          </CardContent>
        </Card>
      )}

      {produtos.length > 0 && (
        <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <aside className="space-y-2">
            {produtos.map((p) => {
              const s = situacaoDe(p)
              const sel = p.id === selecionadoId
              return (
                <button
                  type="button"
                  key={p.id}
                  onClick={() => setSelecionadoId(p.id)}
                  className={cn(
                    'w-full rounded-xl border p-3 text-left shadow-sm transition-colors',
                    sel ? 'border-primary bg-accent' : 'bg-card hover:bg-muted/50',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{p.nome}</span>
                    {p.ativo ? (
                      <Badge className="bg-emerald-100 text-emerald-800">Ativo</Badge>
                    ) : (
                      <Badge variant="secondary">Rascunho</Badge>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {ROTULO_DEGRAU[p.degrau]}
                    {p.tipo_atendimento ? ` · ${ROTULO_ATENDIMENTO[p.tipo_atendimento]}` : ''}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1">
                    <Mini ok={s.entrevista === 'confirmada'} rotulo="Entrevista" />
                    <Mini
                      ok={!!s.vigente}
                      rotulo={s.vigente ? `Régua v${String(s.vigente.versao)}` : 'Régua'}
                    />
                  </div>
                </button>
              )
            })}
          </aside>

          {selecionado && sit && (
            <section className="min-w-0 space-y-4">
              <Card>
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <CardTitle className="text-xl">{selecionado.nome}</CardTitle>
                      <CardDescription>
                        {[selecionado.area, selecionado.dor].filter(Boolean).join(' · ') ||
                          'Sem área nem dor cadastradas'}
                      </CardDescription>
                    </div>
                    <Button
                      variant={selecionado.ativo ? 'outline' : 'default'}
                      disabled={alternando || (!selecionado.ativo && !sit.vigente)}
                      title={
                        !selecionado.ativo && !sit.vigente
                          ? 'Aprove a régua para poder ativar'
                          : undefined
                      }
                      onClick={() => void alternar()}
                    >
                      {selecionado.ativo ? 'Inativar produto' : 'Ativar produto'}
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex flex-wrap gap-2">
                    <Passo
                      n={1}
                      rotulo="Dados"
                      feito
                      atual={aba === 'dados'}
                      aoClicar={() => setAba('dados')}
                    />
                    <Passo
                      n={2}
                      rotulo="Entrevista"
                      feito={sit.entrevista === 'confirmada'}
                      atual={aba === 'entrevista'}
                      aoClicar={() => setAba('entrevista')}
                    />
                    <Passo
                      n={3}
                      rotulo="Régua"
                      feito={!!sit.vigente}
                      atual={aba === 'regua'}
                      aoClicar={() => setAba('regua')}
                    />
                    <Passo n={4} rotulo="Ativação" feito={selecionado.ativo} />
                  </div>
                  <p className="text-sm text-muted-foreground">{proximoPasso()}</p>
                </CardContent>
              </Card>

              {aba === 'dados' && (
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">Dados do produto</CardTitle>
                  </CardHeader>
                  <CardContent>
                    {selecionado.sync_global_id ? (
                      <p className="text-sm text-muted-foreground">
                        Este produto veio da Fábrica, que foi arquivada. Aqui ele é somente leitura.
                      </p>
                    ) : (
                      <ProdutoForm inicial={selecionado} aoSalvar={() => void carregar()} />
                    )}
                  </CardContent>
                </Card>
              )}

              {aba === 'entrevista' && (
                <EntrevistaProduto
                  produto={selecionado}
                  registro={entrevistas[selecionado.id]}
                  aoMudar={() => void carregar()}
                />
              )}

              {aba === 'regua' && (
                <EditorRegua
                  key={selecionado.id}
                  produto={selecionado}
                  aoMudou={() => void carregar()}
                />
              )}
            </section>
          )}
        </div>
      )}

      <Dialog open={novoAberto} onOpenChange={setNovoAberto}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Novo produto</DialogTitle>
            <DialogDescription>
              O produto nasce inativo. Depois você responde a entrevista, configura a régua e ativa.
            </DialogDescription>
          </DialogHeader>
          <ProdutoForm
            aoSalvar={(id) => void aoCadastrar(id)}
            aoCancelar={() => setNovoAberto(false)}
          />
        </DialogContent>
      </Dialog>
    </div>
  )
}
