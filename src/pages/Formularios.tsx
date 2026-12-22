import { useCallback, useEffect, useState } from 'react'
import pb from '@/lib/pocketbase/client'
import { useAuth } from '@/hooks/use-auth'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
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
import { useToast } from '@/hooks/use-toast'
import {
  FileText,
  Plus,
  RefreshCw,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  CheckCircle2,
  Clock,
  Trash2,
} from 'lucide-react'

type Pergunta = {
  id?: string
  enunciado: string
  tipo: 'texto' | 'texto_longo' | 'escolha' | 'numero' | 'sim_nao'
  opcoes?: string[]
  obrigatoria?: boolean
}

type Formulario = {
  id: string
  nome: string
  slug: string
  produto: string
  publicado: boolean
  publicado_em: string
  aviso_versao: string
  aviso_e_teste: boolean
  total_perguntas: number
  respostas: number
  link: string
}

type Resposta = {
  id: string
  criada_em: string
  origem: string
  estado: string
  motivo_codigo: string
  aceite_versao: string
  nome: string
  email: string
  empresa: string
  pessoa: string
  lead: string
}

type Produto = { id: string; nome: string; degrau: string }

const TIPO_ROTULO: Record<string, string> = {
  texto: 'Texto curto',
  texto_longo: 'Texto longo',
  escolha: 'Escolha uma opção',
  numero: 'Número',
  sim_nao: 'Sim ou não',
}

const dataFmt = (iso: string) =>
  iso ? new Date(iso.replace(' ', 'T')).toLocaleString('pt-BR') : '—'

const linkCompleto = (caminho: string) => {
  const base = window.location.origin
  return base + caminho
}

export default function Formularios() {
  const { user } = useAuth()
  const { toast } = useToast()
  const [itens, setItens] = useState<Formulario[]>([])
  const [produtos, setProdutos] = useState<Produto[]>([])
  const [carregando, setCarregando] = useState(true)

  const [criando, setCriando] = useState(false)
  const [novoNome, setNovoNome] = useState('')
  const [novoProduto, setNovoProduto] = useState('')
  const [novasPerguntas, setNovasPerguntas] = useState<Pergunta[]>([
    { enunciado: '', tipo: 'texto_longo', opcoes: [], obrigatoria: true },
  ])

  const [editando, setEditando] = useState<Formulario | null>(null)
  const [editPerguntas, setEditPerguntas] = useState<Pergunta[]>([])
  const [editAviso, setEditAviso] = useState('')
  const [editAvisoVersao, setEditAvisoVersao] = useState('')
  const [editLimite, setEditLimite] = useState('')

  const [verRespostas, setVerRespostas] = useState<Formulario | null>(null)
  const [respostas, setRespostas] = useState<Resposta[]>([])

  const [salvando, setSalvando] = useState(false)
  const ehAdmin = user?.role === 'admin'

  const carregar = useCallback(async () => {
    setCarregando(true)
    try {
      const res = await pb.send<{ formularios: Formulario[] }>('/backend/v1/formularios', {
        method: 'GET',
      })
      setItens(res.formularios || [])
      const ps = await pb.collection('produtos').getFullList<Produto>({ sort: 'nome' })
      setProdutos(ps)
    } catch (err: unknown) {
      toast({
        title: 'Erro ao carregar formulários',
        description: err instanceof Error ? err.message : String(err),
        variant: 'destructive',
      })
    } finally {
      setCarregando(false)
    }
  }, [toast])

  useEffect(() => {
    carregar()
  }, [carregar])

  const abrirCriacao = () => {
    setCriando(true)
    setNovoNome('')
    setNovoProduto('')
    setNovasPerguntas([{ enunciado: '', tipo: 'texto_longo', opcoes: [], obrigatoria: true }])
  }

  const criar = async () => {
    if (!novoProduto) {
      toast({ title: 'Escolha o produto', variant: 'destructive' })
      return
    }
    const validas = novasPerguntas.filter((p) => p.enunciado.trim())
    if (validas.length === 0) {
      toast({ title: 'Adicione ao menos uma pergunta', variant: 'destructive' })
      return
    }
    setSalvando(true)
    try {
      await pb.send('/backend/v1/formularios/criar', {
        method: 'POST',
        body: JSON.stringify({
          produto: novoProduto,
          nome: novoNome.trim() || 'Formulário sem nome',
          perguntas: validas,
        }),
      })
      toast({ title: 'Formulário criado', description: 'Agora configure o aviso e publique.' })
      setCriando(false)
      carregar()
    } catch (err: unknown) {
      toast({
        title: 'Não foi possível criar',
        description: err instanceof Error ? err.message : String(err),
        variant: 'destructive',
      })
    } finally {
      setSalvando(false)
    }
  }

  const abrirEdicao = (f: Formulario) => {
    setEditando(f)
    setEditPerguntas([])
    setEditAviso('')
    setEditAvisoVersao('')
    setEditLimite('')
    // carrega as perguntas e o aviso do registro
    pb.collection('formularios')
      .getOne(f.id)
      .then((rec) => {
        const p = (rec as unknown as { perguntas?: Pergunta[] }).perguntas
        setEditPerguntas(Array.isArray(p) ? p : [])
        setEditAviso(String((rec as unknown as { aviso_texto?: string }).aviso_texto || ''))
        setEditAvisoVersao(String((rec as unknown as { aviso_versao?: string }).aviso_versao || ''))
        setEditLimite(
          String((rec as unknown as { limite_por_ip_minuto?: number }).limite_por_ip_minuto || 0),
        )
      })
      .catch(() => {})
  }

  const salvarEdicao = async () => {
    if (!editando) return
    setSalvando(true)
    try {
      const validas = editPerguntas.filter((p) => p.enunciado.trim())
      const corpo: Record<string, unknown> = { id: editando.id, perguntas: validas }
      if (editAviso.trim()) {
        corpo.aviso_texto = editAviso.trim()
        // versão nova só quando o texto muda: aceite antigo precisa continuar apontando para
        // o texto que a pessoa realmente leu
        const mudou = editAviso.trim() !== '' && editAvisoVersao.trim() !== ''
        if (mudou) corpo.aviso_versao = editAvisoVersao.trim()
      }
      if (editLimite !== '') corpo.limite_por_ip_minuto = Number(editLimite) || 0
      await pb.send('/backend/v1/formularios/atualizar', {
        method: 'POST',
        body: JSON.stringify(corpo),
      })
      toast({ title: 'Formulário atualizado' })
      setEditando(null)
      carregar()
    } catch (err: unknown) {
      toast({
        title: 'Não foi possível salvar',
        description: err instanceof Error ? err.message : String(err),
        variant: 'destructive',
      })
    } finally {
      setSalvando(false)
    }
  }

  const publicar = async (f: Formulario, acao: 'publicar' | 'despublicar') => {
    try {
      const res = await pb.send<{ acao: string; alerta_teste?: string }>(
        '/backend/v1/formularios/publicar',
        { method: 'POST', body: JSON.stringify({ id: f.id, acao }) },
      )
      toast({
        title: acao === 'publicar' ? 'Formulário publicado' : 'Formulário despublicado',
        description: res.alerta_teste || (acao === 'publicar' ? 'Já pode receber respostas.' : ''),
      })
      carregar()
    } catch (err: unknown) {
      toast({
        title: 'Não foi possível publicar',
        description: err instanceof Error ? err.message : String(err),
        variant: 'destructive',
      })
    }
  }

  const copiarLink = async (f: Formulario) => {
    const url = linkCompleto(f.link)
    try {
      await navigator.clipboard.writeText(url)
      toast({ title: 'Link copiado', description: url })
    } catch {
      toast({ title: 'Não deu para copiar', description: url, variant: 'destructive' })
    }
  }

  const abrirRespostas = async (f: Formulario) => {
    setVerRespostas(f)
    setRespostas([])
    try {
      const res = await pb.send<{ respostas: Resposta[] }>(
        `/backend/v1/formularios/respostas?formulario=${f.id}`,
        { method: 'GET' },
      )
      setRespostas(res.respostas || [])
    } catch (err: unknown) {
      toast({
        title: 'Erro ao carregar respostas',
        description: err instanceof Error ? err.message : String(err),
        variant: 'destructive',
      })
    }
  }

  const mudarPergunta = (
    lista: Pergunta[],
    setLista: (p: Pergunta[]) => void,
    i: number,
    campo: keyof Pergunta,
    valor: unknown,
  ) => {
    const copia = lista.map((p, idx) => (idx === i ? { ...p, [campo]: valor } : p))
    setLista(copia)
  }

  const BlocoPerguntas = ({
    lista,
    setLista,
  }: {
    lista: Pergunta[]
    setLista: (p: Pergunta[]) => void
  }) => (
    <div className="space-y-3">
      {lista.map((p, i) => (
        <div key={i} className="space-y-2 rounded-md border p-3">
          <div className="flex items-start gap-2">
            <Input
              value={p.enunciado}
              onChange={(e) => mudarPergunta(lista, setLista, i, 'enunciado', e.target.value)}
              placeholder={`Pergunta ${i + 1} — ex.: Qual processo você quer resolver primeiro?`}
            />
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setLista(lista.filter((_, idx) => idx !== i))}
              title="Remover"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Select
              value={p.tipo}
              onValueChange={(v) => mudarPergunta(lista, setLista, i, 'tipo', v)}
            >
              <SelectTrigger className="w-[180px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(TIPO_ROTULO).map(([v, r]) => (
                  <SelectItem key={v} value={v}>
                    {r}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={p.obrigatoria !== false}
                onChange={(e) => mudarPergunta(lista, setLista, i, 'obrigatoria', e.target.checked)}
              />
              Obrigatória
            </label>
          </div>
          {p.tipo === 'escolha' && (
            <Input
              value={(p.opcoes || []).join(' | ')}
              onChange={(e) =>
                mudarPergunta(
                  lista,
                  setLista,
                  i,
                  'opcoes',
                  e.target.value
                    .split('|')
                    .map((o) => o.trim())
                    .filter(Boolean),
                )
              }
              placeholder="Opções separadas por | — ex.: até R$1mi | R$1-10mi | acima de R$10mi"
            />
          )}
        </div>
      ))}
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          setLista([...lista, { enunciado: '', tipo: 'texto', opcoes: [], obrigatoria: true }])
        }
      >
        <Plus className="mr-2 h-4 w-4" /> Adicionar pergunta
      </Button>
    </div>
  )

  if (!ehAdmin) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            Formulários são visíveis apenas para administradores.
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <FileText className="h-6 w-6" /> Formulários
          </h1>
          <p className="text-sm text-muted-foreground">
            Um formulário por produto. A resposta entra no cadastro, vira lead inbound e o que a
            pessoa respondeu fica anexado ao lead.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={abrirCriacao}>
            <Plus className="mr-2 h-4 w-4" /> Novo formulário
          </Button>
          <Button variant="ghost" onClick={carregar} disabled={carregando}>
            <RefreshCw className={`h-4 w-4 ${carregando ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Formulários ({itens.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {carregando && itens.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Carregando…</p>
          ) : itens.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              Nenhum formulário ainda. Crie o primeiro com “Novo formulário”.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 pr-3">Formulário</th>
                    <th className="py-2 pr-3">Aviso</th>
                    <th className="py-2 pr-3">Perguntas</th>
                    <th className="py-2 pr-3">Respostas</th>
                    <th className="py-2 pr-3">Situação</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody>
                  {itens.map((f) => (
                    <tr key={f.id} className="border-b align-top last:border-0">
                      <td className="py-3 pr-3">
                        <div className="font-medium">{f.nome}</div>
                        <div className="text-xs text-muted-foreground">{f.slug}</div>
                      </td>
                      <td className="py-3 pr-3">
                        {f.aviso_versao ? (
                          <div className="text-xs">
                            <div>{f.aviso_versao}</div>
                            {f.aviso_e_teste ? (
                              <Badge variant="outline" className="mt-1">
                                texto de teste
                              </Badge>
                            ) : (
                              <span className="text-muted-foreground">real</span>
                            )}
                          </div>
                        ) : (
                          <Badge variant="destructive">sem aviso</Badge>
                        )}
                      </td>
                      <td className="py-3 pr-3">{f.total_perguntas}</td>
                      <td className="py-3 pr-3">
                        <Button
                          variant="link"
                          className="h-auto p-0"
                          onClick={() => abrirRespostas(f)}
                        >
                          {f.respostas}
                        </Button>
                      </td>
                      <td className="py-3 pr-3">
                        {f.publicado ? (
                          <Badge className="gap-1">
                            <CheckCircle2 className="h-3 w-3" /> no ar
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="gap-1">
                            <Clock className="h-3 w-3" /> rascunho
                          </Badge>
                        )}
                      </td>
                      <td className="space-y-1 py-3 text-right whitespace-nowrap">
                        <Button variant="ghost" size="sm" onClick={() => abrirEdicao(f)}>
                          Editar
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => publicar(f, f.publicado ? 'despublicar' : 'publicar')}
                        >
                          {f.publicado ? (
                            <>
                              <EyeOff className="mr-1 h-4 w-4" /> Despublicar
                            </>
                          ) : (
                            <>
                              <Eye className="mr-1 h-4 w-4" /> Publicar
                            </>
                          )}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => copiarLink(f)}
                          disabled={!f.publicado}
                        >
                          <Copy className="mr-1 h-4 w-4" /> Link
                        </Button>
                        {f.publicado && (
                          <Button variant="ghost" size="sm" asChild>
                            <a href={f.link} target="_blank" rel="noreferrer">
                              <ExternalLink className="h-4 w-4" />
                            </a>
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <p className="text-xs text-muted-foreground">
        Só formulário <strong>publicado</strong> abre para o cliente. Publicar exige texto de aviso
        e versão: o que a pessoa aceita precisa poder ser provado depois, mesmo que o texto mude.
      </p>

      {/* ---------- NOVO ---------- */}
      <Dialog open={criando} onOpenChange={(a) => !a && setCriando(false)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Novo formulário</DialogTitle>
            <DialogDescription>
              Um por produto. As perguntas nascem do que o consultor precisa saber antes de falar
              com o cliente.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Produto</Label>
              <Select value={novoProduto} onValueChange={setNovoProduto}>
                <SelectTrigger>
                  <SelectValue placeholder="Escolha o produto" />
                </SelectTrigger>
                <SelectContent>
                  {produtos.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.nome}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="nome-form">Nome do formulário</Label>
              <Input
                id="nome-form"
                value={novoNome}
                onChange={(e) => setNovoNome(e.target.value)}
                placeholder="ex.: FAROL 2027 — diagnóstico"
              />
            </div>
            <div>
              <Label>Perguntas do produto</Label>
              <div className="mt-2">
                <BlocoPerguntas lista={novasPerguntas} setLista={setNovasPerguntas} />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCriando(false)}>
              Cancelar
            </Button>
            <Button onClick={criar} disabled={salvando}>
              {salvando ? 'Criando…' : 'Criar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ---------- EDITAR ---------- */}
      <Dialog open={!!editando} onOpenChange={(a) => !a && setEditando(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editando?.nome}</DialogTitle>
            <DialogDescription>
              Perguntas, aviso de privacidade e limite de envios por origem.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Perguntas</Label>
              <div className="mt-2">
                <BlocoPerguntas lista={editPerguntas} setLista={setEditPerguntas} />
              </div>
            </div>
            <div>
              <Label htmlFor="aviso">Aviso de privacidade</Label>
              <Textarea
                id="aviso"
                rows={5}
                value={editAviso}
                onChange={(e) => setEditAviso(e.target.value)}
                placeholder="Texto que a pessoa lê e aceita antes de enviar"
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Mudar o texto exige versão nova: o aceite antigo continua apontando para o texto que
                a pessoa leu.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="versao">Versão do aviso</Label>
                <Input
                  id="versao"
                  value={editAvisoVersao}
                  onChange={(e) => setEditAvisoVersao(e.target.value)}
                  placeholder="ex.: real-v1"
                />
              </div>
              <div>
                <Label htmlFor="limite">Envios por minuto (mesma origem)</Label>
                <Input
                  id="limite"
                  value={editLimite}
                  onChange={(e) => setEditLimite(e.target.value)}
                  inputMode="numeric"
                  placeholder="0 = padrão (20)"
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditando(null)}>
              Cancelar
            </Button>
            <Button onClick={salvarEdicao} disabled={salvando}>
              {salvando ? 'Salvando…' : 'Salvar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ---------- RESPOSTAS ---------- */}
      <Dialog open={!!verRespostas} onOpenChange={(a) => !a && setVerRespostas(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Respostas — {verRespostas?.nome}</DialogTitle>
            <DialogDescription>
              Cada resposta cria (ou encontra) a pessoa no cadastro e o lead inbound.
            </DialogDescription>
          </DialogHeader>
          {respostas.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Nenhuma resposta ainda.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 pr-3">Quando</th>
                    <th className="py-2 pr-3">Quem</th>
                    <th className="py-2 pr-3">Empresa</th>
                    <th className="py-2 pr-3">Aceite</th>
                    <th className="py-2">Lead</th>
                  </tr>
                </thead>
                <tbody>
                  {respostas.map((r) => (
                    <tr key={r.id} className="border-b last:border-0">
                      <td className="py-2 pr-3 text-xs">{dataFmt(r.criada_em)}</td>
                      <td className="py-2 pr-3">
                        <div>{r.nome || '—'}</div>
                        <div className="text-xs text-muted-foreground">{r.email}</div>
                      </td>
                      <td className="py-2 pr-3 text-xs">{r.empresa || '—'}</td>
                      <td className="py-2 pr-3 text-xs">{r.aceite_versao || '—'}</td>
                      <td className="py-2 text-xs">
                        {r.lead ? (
                          <a className="underline" href={`/leads/${r.lead}`}>
                            abrir
                          </a>
                        ) : (
                          <span className="text-muted-foreground">{r.motivo_codigo || '—'}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
