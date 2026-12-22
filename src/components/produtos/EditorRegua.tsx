// Editor de régua (versão 3): critérios com barra de distribuição, regras que eliminam,
// faixas visuais, simulador ao lado e confirmação antes de aprovar. Tudo em português.
// O contrato com o backend (regras_produto) não mudou.
import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import pb from '@/lib/pocketbase/client'
import { toast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  validarRegua,
  type Criterio,
  type Faixa,
  type Grupo,
  type Regua,
  type Termo,
} from '@/services/regua'
import type { Produto } from '@/services/produtos'
import {
  MODELO_FAROL_2027,
  OPERADORES_PT,
  ORDEM_OPERADORES,
  erroLimites,
  faixasDeLimites,
  limitesDeFaixas,
  LIMITES_PADRAO,
  textoDoValor,
  valorDoTexto,
  type LimitesFaixa,
} from '@/services/camposRegua'
import { descreverCond, rotuloCampo } from '@/services/simuladorRegua'
import { SeletorCampo, OpcoesDoCampo } from '@/components/produtos/CamposRegua'
import SimuladorRegua from '@/components/produtos/SimuladorRegua'
import { BarraFaixas, CORES_CRITERIO } from '@/components/produtos/visual'

type Registro = Record<string, unknown>

const jsonTolerante = (v: unknown, fallback: unknown = []): unknown => {
  if (typeof v === 'string') {
    try {
      return JSON.parse(v)
    } catch (_) {
      return fallback
    }
  }
  return v ?? fallback
}

const ROTULO_VERSAO: Record<string, string> = {
  rascunho: 'Rascunho',
  aprovada: 'Aprovada',
  arquivada: 'Arquivada',
}

const ROTULO_JOB: Record<string, string> = {
  pendente: 'Aguardando',
  executando: 'Rodando',
  concluido: 'Concluído',
  obsoleto: 'Substituído por versão nova',
  erro: 'Com erro',
}

const avisar = (titulo: string, descricao?: string) =>
  toast({ title: titulo, description: descricao })
const falhar = (descricao: string) =>
  toast({ title: 'Não deu certo', description: descricao, variant: 'destructive' })

function LinhaCondicao({
  regra,
  cor,
  comPeso,
  percentual,
  aoMudar,
  aoRemover,
}: {
  regra: Termo
  cor?: string
  comPeso: boolean
  percentual?: number
  aoMudar: (parcial: Partial<Termo>) => void
  aoRemover: () => void
}) {
  const [texto, setTexto] = useState(textoDoValor(regra.valor))
  useEffect(() => {
    setTexto(textoDoValor(regra.valor))
  }, [regra.valor, regra.operador])

  const confirmar = () => aoMudar({ valor: valorDoTexto(texto, regra.operador) })

  const trocarOperador = (v: string) => {
    const novo = v as Termo['operador']
    let valor = regra.valor
    if (novo === 'in' && !Array.isArray(valor))
      valor = valor === '' || valor === undefined || valor === null ? [] : [valor]
    if (novo !== 'in' && Array.isArray(valor)) valor = valor.length > 0 ? valor[0] : ''
    aoMudar({ operador: novo, valor })
  }

  const dica =
    regra.operador === 'in'
      ? 'valores separados por vírgula'
      : regra.operador === 'gt' ||
          regra.operador === 'gte' ||
          regra.operador === 'lt' ||
          regra.operador === 'lte'
        ? 'um número'
        : 'o valor'

  return (
    <div className="rounded-xl border bg-card p-3 shadow-sm">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {cor && <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${cor}`} />}
          <p className="truncate text-sm font-medium">
            {regra.campo ? descreverCond(regra) : 'Novo critério: escolha o campo'}
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={aoRemover}>
          Remover
        </Button>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
        <div className="sm:col-span-4">
          <Label className="text-xs text-muted-foreground">Campo</Label>
          <SeletorCampo valor={regra.campo ?? ''} aoMudar={(v) => aoMudar({ campo: v })} />
        </div>
        <div className="sm:col-span-3">
          <Label className="text-xs text-muted-foreground">Condição</Label>
          <Select value={regra.operador} onValueChange={trocarOperador}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ORDEM_OPERADORES.map((o) => (
                <SelectItem key={o} value={o}>
                  {OPERADORES_PT[o]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className={comPeso ? 'sm:col-span-3' : 'sm:col-span-5'}>
          {regra.operador !== 'exists' && (
            <>
              <Label className="text-xs text-muted-foreground">Valor</Label>
              <Input
                value={texto}
                onChange={(e) => setTexto(e.target.value)}
                onBlur={confirmar}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') confirmar()
                }}
                placeholder={dica}
              />
            </>
          )}
        </div>
        {comPeso && (
          <div className="sm:col-span-2">
            <Label className="text-xs text-muted-foreground">Peso</Label>
            <Input
              type="number"
              min={0}
              value={regra.peso}
              onChange={(e) => aoMudar({ peso: Number(e.target.value) })}
            />
            {percentual !== undefined && (
              <p className="mt-1 text-xs font-medium text-muted-foreground">
                {percentual}% da nota
              </p>
            )}
          </div>
        )}
      </div>
      {regra.operador !== 'exists' && (
        <OpcoesDoCampo
          campo={regra.campo ?? ''}
          operador={regra.operador}
          valor={regra.valor}
          aoMudar={(v) => aoMudar({ valor: v })}
        />
      )}
    </div>
  )
}

// Grupo E/OU vindo de régua antiga: só mostra e deixa mudar o peso ou remover.
function LinhaGrupo({
  grupo,
  cor,
  percentual,
  aoMudar,
  aoRemover,
}: {
  grupo: Grupo
  cor?: string
  percentual: number
  aoMudar: (parcial: Partial<Grupo>) => void
  aoRemover: () => void
}) {
  const descricao = (grupo.filhos ?? [])
    .map((f) => descreverCond(f))
    .join(grupo.combinacao === 'AND' ? ' E ' : ' OU ')
  return (
    <div className="rounded-xl border bg-muted/40 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          {cor && <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${cor}`} />}
          <div>
            <p className="text-xs text-muted-foreground">
              Critério antigo ({grupo.combinacao === 'AND' ? 'todas as condições' : 'qualquer uma'})
            </p>
            <p className="text-sm">{descricao || 'Grupo sem condições'}</p>
          </div>
        </div>
        <div className="flex items-end gap-2">
          <div className="w-20">
            <Label className="text-xs text-muted-foreground">Peso</Label>
            <Input
              type="number"
              min={0}
              value={grupo.peso}
              onChange={(e) => aoMudar({ peso: Number(e.target.value) })}
            />
            <p className="mt-1 text-xs font-medium text-muted-foreground">{percentual}% da nota</p>
          </div>
          <Button variant="ghost" size="sm" onClick={aoRemover}>
            Remover
          </Button>
        </div>
      </div>
    </div>
  )
}

export default function EditorRegua({
  produto,
  aoMudou,
}: {
  produto: Produto
  aoMudou?: () => void
}) {
  const [versoes, setVersoes] = useState<Registro[]>([])
  const [jobs, setJobs] = useState<Registro[]>([])
  const [editandoId, setEditandoId] = useState('')
  const [antigaPontos, setAntigaPontos] = useState(false)
  const [criterios, setCriterios] = useState<Criterio[]>([])
  const [eliminatorias, setEliminatorias] = useState<Criterio[]>([])
  const [limites, setLimites] = useState<LimitesFaixa>(LIMITES_PADRAO)
  const [base, setBase] = useState('')
  const [erros, setErros] = useState<string[]>([])
  const [processando, setProcessando] = useState(false)
  const [jobAtivo, setJobAtivo] = useState('')
  const [confirmando, setConfirmando] = useState(false)

  const instantaneo = JSON.stringify({ criterios, eliminatorias, limites })
  const sujo = base !== '' && instantaneo !== base

  const carregar = async () => {
    try {
      const lista = await pb.collection('regras_produto').getFullList({
        filter: pb.filter('produto = {:p}', { p: produto.id }),
        sort: '-versao',
      })
      setVersoes(lista as unknown as Registro[])
      try {
        const j = await pb.collection('jobs_pontuacao').getFullList({
          filter: pb.filter('produto = {:p}', { p: produto.id }),
          sort: '-versao',
        })
        setJobs(j as unknown as Registro[])
      } catch (_) {
        setJobs([])
      }
      const rascunho = lista.find((v) => v.status === 'rascunho')
      const aprovada = lista.find((v) => v.status === 'aprovada')
      const origem = rascunho ?? aprovada
      let c: Criterio[] = []
      let e: Criterio[] = []
      let l: LimitesFaixa = LIMITES_PADRAO
      if (origem) {
        c = jsonTolerante(origem.criterios) as Criterio[]
        e = jsonTolerante(origem.regras_eliminatorias) as Criterio[]
        l = limitesDeFaixas(jsonTolerante(origem.faixas) as Faixa[])
        setEditandoId(origem.id)
        setAntigaPontos(origem.metodo === 'pontos')
      } else {
        setEditandoId('')
        setAntigaPontos(false)
      }
      setCriterios(c)
      setEliminatorias(e)
      setLimites(l)
      setBase(JSON.stringify({ criterios: c, eliminatorias: e, limites: l }))
      setErros([])
    } catch (err) {
      falhar('Não consegui carregar a régua: ' + String((err as Error).message ?? err))
    }
  }

  useEffect(() => {
    void carregar()
  }, [produto.id])

  const atualizarCriterio = (idx: number, parcial: Partial<Criterio>) =>
    setCriterios(criterios.map((c, i) => (i === idx ? ({ ...c, ...parcial } as Criterio) : c)))
  const removerCriterio = (idx: number) => setCriterios(criterios.filter((_, i) => i !== idx))
  const adicionarCriterio = () =>
    setCriterios([
      ...criterios,
      { id: 't' + Date.now(), tipo: 'termo', campo: '', operador: 'in', valor: [], peso: 10 },
    ])

  const atualizarEliminatoria = (idx: number, parcial: Partial<Criterio>) =>
    setEliminatorias(
      eliminatorias.map((c, i) => (i === idx ? ({ ...c, ...parcial } as Criterio) : c)),
    )
  const removerEliminatoria = (idx: number) =>
    setEliminatorias(eliminatorias.filter((_, i) => i !== idx))
  const adicionarEliminatoria = () =>
    setEliminatorias([
      ...eliminatorias,
      { id: 'e' + Date.now(), tipo: 'termo', campo: '', operador: 'eq', valor: '', peso: 0 },
    ])

  // Modelo do FAROL 2027: carrega como RASCUNHO. Nunca salva nem aprova sozinho.
  const usarModelo = () => {
    const t = Date.now()
    setCriterios(MODELO_FAROL_2027.criterios.map((c, i) => ({ ...c, id: 'm' + t + i })))
    setEliminatorias(
      MODELO_FAROL_2027.regras_eliminatorias.map((c, i) => ({ ...c, id: 'me' + t + i })),
    )
    setLimites(MODELO_FAROL_2027.limites)
    setErros([])
    avisar(
      'Modelo do FAROL 2027 carregado',
      'É um rascunho. Revise os pesos, a regra que elimina e as faixas, depois salve ou aprove.',
    )
  }

  const soma = criterios.reduce((acc, c) => acc + (Number(c.peso) || 0), 0)
  const percentualDe = (peso: number) => (soma > 0 ? Math.round((peso * 100) / soma) : 0)

  // Valida e monta o corpo; devolve null se houver problema (que já fica na tela).
  const prepararCorpo = (): Record<string, unknown> | null => {
    const msgLimites = erroLimites(limites)
    if (msgLimites) {
      setErros([msgLimites])
      return null
    }
    const faixas = faixasDeLimites(limites)
    const regua: Regua = {
      metodo: 'ponderado',
      criterios,
      regras_eliminatorias: eliminatorias,
      faixas,
    }
    const problemas = Object.values(validarRegua(regua))
    if (problemas.length > 0) {
      setErros(problemas)
      return null
    }
    setErros([])
    return {
      produto: produto.id,
      metodo: 'ponderado',
      criterios: JSON.stringify(criterios),
      regras_eliminatorias: JSON.stringify(eliminatorias),
      faixas: JSON.stringify(faixas),
      status: 'rascunho',
      ambiente: 'teste',
      owner: pb.authStore.record?.id,
    }
  }

  const salvar = async (aprovar: boolean) => {
    const corpo = prepararCorpo()
    if (!corpo) return
    setProcessando(true)
    try {
      // Régua nova SEMPRE nasce rascunho (contrato do backend); aprovar é um update
      // explícito em seguida, que registra autor e data no histórico.
      const msgAprovada = 'Régua aprovada'
      const detalheAprovada = 'Agora use "Recalcular" para atualizar os leads que já existem.'
      const atual = editandoId ? versoes.find((v) => v.id === editandoId) : undefined
      if (editandoId && atual && atual.status !== 'aprovada') {
        await pb
          .collection('regras_produto')
          .update(editandoId, aprovar ? { ...corpo, status: 'aprovada' } : corpo)
      } else {
        // sem régua ainda, ou editando uma aprovada: cria rascunho novo (a anterior fica intacta)
        const criada = await pb.collection('regras_produto').create(corpo)
        if (aprovar) await pb.collection('regras_produto').update(criada.id, { status: 'aprovada' })
      }
      if (aprovar) avisar(msgAprovada, detalheAprovada)
      else avisar('Rascunho salvo')
      await carregar()
      aoMudou?.()
    } catch (err) {
      falhar('Não consegui salvar a régua: ' + String((err as Error).message ?? err))
    } finally {
      setProcessando(false)
    }
  }

  const pedirAprovacao = () => {
    if (!prepararCorpo()) return
    setConfirmando(true)
  }

  const operarJob = async (jobId: string, acao: 'executar' | 'reverter') => {
    setJobAtivo(jobId + acao)
    try {
      const r = (await pb.send('/backend/v1/scoring/repontuar', {
        method: 'POST',
        body: JSON.stringify({ jobId, acao, maxLotes: 20 }),
      })) as Record<string, unknown>
      if (acao === 'executar')
        avisar(
          'Recálculo feito',
          `${String(r.processados)} lead(s) recalculado(s), ${String(r.ignorados)} ignorado(s), ${String(r.erros)} erro(s).`,
        )
      else
        avisar(
          'Recálculo desfeito',
          `${String(r.restaurados)} nota(s) voltaram ao que eram. O histórico fica guardado.`,
        )
      await carregar()
      aoMudou?.()
    } catch (err) {
      falhar('Falha no recálculo: ' + String((err as Error).message ?? err))
    } finally {
      setJobAtivo('')
    }
  }

  const arquivar = async (id: string) => {
    try {
      await pb.collection('regras_produto').update(id, { status: 'arquivada' })
      avisar('Versão arquivada', 'O histórico continua guardado.')
      await carregar()
      aoMudou?.()
    } catch (err) {
      falhar('Não consegui arquivar: ' + String((err as Error).message ?? err))
    }
  }

  const vigente = versoes.find((v) => v.status === 'aprovada')
  const rascunhoAberto = versoes.find((v) => v.status === 'rascunho')

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_21rem]">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {vigente ? (
            <Badge className="bg-emerald-100 text-emerald-800">
              Vigente: v{String(vigente.versao)}
            </Badge>
          ) : (
            <Badge variant="secondary">Nenhuma régua aprovada ainda</Badge>
          )}
          {rascunhoAberto && (
            <Badge variant="secondary">Rascunho v{String(rascunhoAberto.versao)} em edição</Badge>
          )}
          {sujo && <Badge className="bg-amber-100 text-amber-800">Alterações não salvas</Badge>}
          <div className="ml-auto">
            <Button variant="outline" size="sm" onClick={usarModelo}>
              Usar o modelo do FAROL 2027
            </Button>
          </div>
        </div>

        <p className="rounded-xl bg-muted/60 p-3 text-sm text-muted-foreground">
          <span className="font-medium text-foreground">Como a nota funciona:</span> cada critério
          que o lead cumpre soma o seu peso. A nota é a soma dos pesos cumpridos dividida pela soma
          de todos os pesos, vezes 100. Se o lead cair numa regra que elimina, ele fica sem nota.
        </p>

        {antigaPontos && (
          <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-800">
            Esta régua antiga usava pontos. Ao salvar, ela passa a usar pesos (nota de 0 a 100).
          </p>
        )}

        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <CardTitle className="text-base">1. O que dá nota</CardTitle>
                <CardDescription>
                  Quanto maior o peso, mais o critério pesa na nota.
                </CardDescription>
              </div>
              <Button size="sm" onClick={adicionarCriterio}>
                <Plus className="h-4 w-4" /> Critério
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {criterios.length > 0 && soma > 0 && (
              <div>
                <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted">
                  {criterios.map((c, i) => (
                    <div
                      key={c.id}
                      className={CORES_CRITERIO[i % CORES_CRITERIO.length]}
                      style={{ width: `${(Number(c.peso) || 0) * (100 / soma)}%` }}
                      title={`${percentualDe(Number(c.peso) || 0)}%`}
                    />
                  ))}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Distribuição dos pesos: soma {soma}. Só a proporção importa, não precisa dar 100.
                </p>
              </div>
            )}
            {criterios.map((c, i) =>
              c.tipo === 'grupo' ? (
                <LinhaGrupo
                  key={c.id}
                  grupo={c as Grupo}
                  cor={CORES_CRITERIO[i % CORES_CRITERIO.length]}
                  percentual={percentualDe(Number(c.peso) || 0)}
                  aoMudar={(p) => atualizarCriterio(i, p)}
                  aoRemover={() => removerCriterio(i)}
                />
              ) : (
                <LinhaCondicao
                  key={c.id}
                  regra={c as Termo}
                  cor={CORES_CRITERIO[i % CORES_CRITERIO.length]}
                  comPeso
                  percentual={percentualDe(Number(c.peso) || 0)}
                  aoMudar={(p) => atualizarCriterio(i, p)}
                  aoRemover={() => removerCriterio(i)}
                />
              ),
            )}
            {criterios.length === 0 && (
              <div className="rounded-xl border border-dashed p-6 text-center">
                <p className="text-sm font-medium">Ainda não há critérios</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Comece pelo modelo do FAROL 2027 ou adicione o primeiro critério.
                </p>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="border-red-100">
          <CardHeader className="pb-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <CardTitle className="text-base">2. O que elimina o lead</CardTitle>
                <CardDescription>
                  Se alguma destas for verdadeira, o lead fica sem nota. É opcional.
                </CardDescription>
              </div>
              <Button size="sm" variant="outline" onClick={adicionarEliminatoria}>
                <Plus className="h-4 w-4" /> Regra que elimina
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {eliminatorias.map((c, i) => (
              <LinhaCondicao
                key={c.id}
                regra={c as Termo}
                cor="bg-red-500"
                comPeso={false}
                aoMudar={(p) => atualizarEliminatoria(i, p)}
                aoRemover={() => removerEliminatoria(i)}
              />
            ))}
            {eliminatorias.length === 0 && (
              <p className="text-sm text-muted-foreground">Nenhuma regra que elimina.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">3. Faixas da nota</CardTitle>
            <CardDescription>
              Diga a partir de quanto cada faixa começa. A é a melhor; D é tudo que ficar abaixo de
              C.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <BarraFaixas limites={limites} />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {(['A', 'B', 'C'] as const).map((letra) => (
                <div key={letra} className="space-y-1">
                  <Label className="text-xs text-muted-foreground">
                    Faixa {letra}: a partir de
                  </Label>
                  <Input
                    type="number"
                    min={1}
                    max={100}
                    value={limites[letra]}
                    onChange={(e) => setLimites({ ...limites, [letra]: Number(e.target.value) })}
                  />
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              A de {limites.A} a 100 · B de {limites.B} a menos de {limites.A} · C de {limites.C} a
              menos de {limites.B} · D abaixo de {limites.C}.
            </p>
          </CardContent>
        </Card>

        {erros.length > 0 && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3">
            <p className="text-sm font-medium text-red-800">Antes de salvar, ajuste:</p>
            <ul className="mt-1 list-inside list-disc text-xs text-red-700">
              {erros.map((m, i) => (
                <li key={i}>{m}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3 shadow-sm">
          <Button variant="outline" disabled={processando} onClick={() => void salvar(false)}>
            {processando ? 'Salvando…' : 'Salvar rascunho'}
          </Button>
          <Button disabled={processando} onClick={pedirAprovacao}>
            Aprovar régua
          </Button>
          <span className="text-xs text-muted-foreground">
            Aprovar torna esta versão a vigente do produto.
          </span>
        </div>

        {jobs.length > 0 && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Recalcular os leads que já existem</CardTitle>
              <CardDescription>
                Ao aprovar uma régua, os leads antigos só mudam de nota quando você roda o
                recálculo. Dá para desfazer.
              </CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="py-1 pr-2">Versão</th>
                    <th className="py-1 pr-2">Situação</th>
                    <th className="py-1 pr-2">Recalculados</th>
                    <th className="py-1 pr-2">Erros</th>
                    <th className="py-1 pr-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((j) => (
                    <tr key={String(j.id)} className="border-b last:border-0">
                      <td className="py-1.5 pr-2 font-medium">v{String(j.versao)}</td>
                      <td className="py-1.5 pr-2">
                        {ROTULO_JOB[String(j.status)] ?? String(j.status)}
                      </td>
                      <td className="py-1.5 pr-2">{String(j.processados ?? 0)}</td>
                      <td className="py-1.5 pr-2">{String(j.erros ?? 0)}</td>
                      <td className="py-1.5 pr-2 text-right">
                        {(j.status === 'pendente' || j.status === 'executando') && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={jobAtivo !== ''}
                            onClick={() => void operarJob(String(j.id), 'executar')}
                          >
                            {jobAtivo === String(j.id) + 'executar'
                              ? 'Recalculando…'
                              : 'Recalcular'}
                          </Button>
                        )}
                        {j.status === 'concluido' && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={jobAtivo !== ''}
                            onClick={() => void operarJob(String(j.id), 'reverter')}
                          >
                            {jobAtivo === String(j.id) + 'reverter' ? 'Desfazendo…' : 'Desfazer'}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        )}

        {versoes.length > 0 && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Versões</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="py-1 pr-2">Versão</th>
                    <th className="py-1 pr-2">Situação</th>
                    <th className="py-1 pr-2">Aprovada em</th>
                    <th className="py-1 pr-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {versoes.map((v) => (
                    <tr key={String(v.id)} className="border-b last:border-0">
                      <td className="py-1.5 pr-2 font-medium">v{String(v.versao)}</td>
                      <td className="py-1.5 pr-2">
                        <Badge variant={v.status === 'aprovada' ? 'default' : 'secondary'}>
                          {ROTULO_VERSAO[String(v.status)] ?? String(v.status)}
                        </Badge>
                      </td>
                      <td className="py-1.5 pr-2">{String(v.aprovado_em ?? '—')}</td>
                      <td className="py-1.5 pr-2 text-right">
                        {v.status === 'rascunho' && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void arquivar(String(v.id))}
                          >
                            Arquivar
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        )}
      </div>

      <aside className="xl:sticky xl:top-4 xl:self-start">
        <SimuladorRegua criterios={criterios} eliminatorias={eliminatorias} limites={limites} />
      </aside>

      <Dialog open={confirmando} onOpenChange={setConfirmando}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Aprovar a régua de {produto.nome}?</DialogTitle>
            <DialogDescription>
              Esta versão passa a ser a vigente do produto e fica registrada com data e autor. Leads
              que já existem só mudam de nota quando você rodar o recálculo.
            </DialogDescription>
          </DialogHeader>
          <ul className="space-y-1 text-sm">
            <li>
              {criterios.length} critério(s), {eliminatorias.length} regra(s) que elimina(m)
            </li>
            <li>
              Faixas: A a partir de {limites.A}, B a partir de {limites.B}, C a partir de{' '}
              {limites.C}
            </li>
            {criterios.slice(0, 4).map((c) => (
              <li key={c.id} className="text-xs text-muted-foreground">
                {c.tipo === 'grupo' ? 'Critério antigo' : rotuloCampo((c as Termo).campo)}:{' '}
                {percentualDe(Number(c.peso) || 0)}% da nota
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmando(false)}>
              Cancelar
            </Button>
            <Button
              disabled={processando}
              onClick={() => {
                setConfirmando(false)
                void salvar(true)
              }}
            >
              Aprovar régua
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
