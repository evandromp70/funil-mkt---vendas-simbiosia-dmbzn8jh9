import { useCallback, useEffect, useState } from 'react'
import pb from '@/lib/pocketbase/client'
import { useAuth } from '@/hooks/use-auth'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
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
import { Plug, RefreshCw, Play, Pause, KeyRound, CheckCircle2, AlertTriangle } from 'lucide-react'

type Credencial = {
  variavel: string
  configurada: boolean
  sufixo: string
}

type Conector = {
  id: string
  nome: string
  slug: string
  fornecedor: string
  categoria: 'sincronizacao' | 'dados' | 'email' | 'whatsapp' | 'linkedin'
  modo: 'desligado' | 'simulador' | 'piloto'
  situacao: 'ativo' | 'pausado' | 'aguardando_chave'
  pausa_motivo: string
  pausa_em: string
  credencial: Credencial
  teto_centavos: number
  custo_centavos: number
  teto_atingido: boolean
  teto_ausente: boolean
  erros_seguidos: number
  ultimo_sucesso_em: string
  ultimo_erro: string
  ultimo_erro_em: string
}

const CATEGORIA_ROTULO: Record<string, string> = {
  sincronizacao: 'Sincronização',
  dados: 'Dados',
  email: 'E-mail',
  whatsapp: 'WhatsApp',
  linkedin: 'LinkedIn',
}

const MODO_ROTULO: Record<string, string> = {
  desligado: 'Desligado',
  simulador: 'Simulador',
  piloto: 'Piloto',
}

const brl = (centavos: number) =>
  (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

const dataFmt = (iso: string) =>
  iso ? new Date(iso.replace(' ', 'T')).toLocaleString('pt-BR') : '—'

export default function Conectores() {
  const { user } = useAuth()
  const { toast } = useToast()
  const [itens, setItens] = useState<Conector[]>([])
  const [carregando, setCarregando] = useState(true)
  const [editando, setEditando] = useState<Conector | null>(null)
  const [modo, setModo] = useState<'desligado' | 'simulador' | 'piloto'>('simulador')
  const [tetoReais, setTetoReais] = useState('')
  const [salvando, setSalvando] = useState(false)

  const ehAdmin = user?.role === 'admin'

  const carregar = useCallback(async () => {
    setCarregando(true)
    try {
      const res = await pb.send<{ total: number; conectores: Conector[] }>(
        '/backend/v1/conectores',
        {
          method: 'GET',
        },
      )
      setItens(res.conectores || [])
    } catch (err: unknown) {
      toast({
        title: 'Erro ao carregar conectores',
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

  const abrirEdicao = (c: Conector) => {
    setEditando(c)
    setModo(c.modo)
    setTetoReais(c.teto_centavos ? String(c.teto_centavos / 100) : '')
  }

  const salvar = async () => {
    if (!editando) return
    setSalvando(true)
    try {
      const tetoCentavos = tetoReais.trim()
        ? Math.round(Number(tetoReais.replace(',', '.')) * 100)
        : 0
      const res = await pb.send<{ modo: string; situacao: string }>(
        '/backend/v1/conectores/configurar',
        {
          method: 'POST',
          body: JSON.stringify({ id: editando.id, modo, teto_centavos: tetoCentavos }),
        },
      )
      toast({
        title: 'Conector atualizado',
        description: `${editando.nome}: ${MODO_ROTULO[res.modo]}`,
      })
      setEditando(null)
      carregar()
    } catch (err: unknown) {
      // O backend recusa com motivo claro (credencial ausente / teto ausente). Mostro o motivo.
      const msg = err instanceof Error ? err.message : String(err)
      toast({ title: 'Não foi possível mudar', description: msg, variant: 'destructive' })
    } finally {
      setSalvando(false)
    }
  }

  const pausarRetomar = async (c: Conector) => {
    const acao = c.situacao === 'pausado' ? 'retomar' : 'pausar'
    try {
      await pb.send('/backend/v1/conectores/pausar', {
        method: 'POST',
        body: JSON.stringify({
          id: c.id,
          acao,
          motivo: acao === 'pausar' ? 'pausa manual pela tela' : '',
        }),
      })
      toast({
        title: acao === 'pausar' ? 'Conector pausado' : 'Conector retomado',
        description: c.nome,
      })
      carregar()
    } catch (err: unknown) {
      toast({
        title: 'Erro',
        description: err instanceof Error ? err.message : String(err),
        variant: 'destructive',
      })
    }
  }

  const reconciliar = async () => {
    try {
      const res = await pb.send<{ ajustados: number }>(
        '/backend/v1/conectores/reconciliar-situacao',
        { method: 'POST', body: '{}' },
      )
      toast({
        title: 'Situação reconciliada com o cofre',
        description: `${res.ajustados} conector(es) ajustado(s)`,
      })
      carregar()
    } catch (err: unknown) {
      toast({
        title: 'Erro ao reconciliar',
        description: err instanceof Error ? err.message : String(err),
        variant: 'destructive',
      })
    }
  }

  const badgeSituacao = (c: Conector) => {
    if (c.situacao === 'pausado')
      return (
        <Badge variant="destructive" className="gap-1">
          <AlertTriangle className="h-3 w-3" /> Pausado
        </Badge>
      )
    if (c.situacao === 'aguardando_chave')
      return (
        <Badge variant="outline" className="gap-1">
          <KeyRound className="h-3 w-3" /> Aguardando chave
        </Badge>
      )
    return (
      <Badge variant="default" className="gap-1">
        <CheckCircle2 className="h-3 w-3" /> Ativo
      </Badge>
    )
  }

  if (!ehAdmin) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            Conectores são visíveis apenas para administradores.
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
            <Plug className="h-6 w-6" /> Conectores
          </h1>
          <p className="text-sm text-muted-foreground">
            Cada canal com seu estado, custo e credencial. A chave fica no cofre do backend: aqui
            aparece só se está configurada, nunca o valor.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={reconciliar}
            title="Recalcular situação a partir do cofre"
          >
            <RefreshCw className="mr-2 h-4 w-4" /> Sincronizar cofre
          </Button>
          <Button variant="ghost" onClick={carregar} disabled={carregando}>
            <RefreshCw className={`h-4 w-4 ${carregando ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Canais ({itens.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {carregando && itens.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Carregando…</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 pr-3">Conector</th>
                    <th className="py-2 pr-3">Modo</th>
                    <th className="py-2 pr-3">Situação</th>
                    <th className="py-2 pr-3">Credencial</th>
                    <th className="py-2 pr-3">Custo / Teto</th>
                    <th className="py-2 pr-3">Último</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody>
                  {itens.map((c) => (
                    <tr key={c.id} className="border-b align-top last:border-0">
                      <td className="py-3 pr-3">
                        <div className="font-medium">{c.nome}</div>
                        <div className="text-xs text-muted-foreground">
                          {CATEGORIA_ROTULO[c.categoria] || c.categoria}
                          {c.fornecedor ? ` · ${c.fornecedor}` : ''}
                        </div>
                      </td>
                      <td className="py-3 pr-3">
                        <Badge variant={c.modo === 'piloto' ? 'default' : 'secondary'}>
                          {MODO_ROTULO[c.modo] || c.modo}
                        </Badge>
                      </td>
                      <td className="py-3 pr-3">
                        {badgeSituacao(c)}
                        {c.pausa_motivo && (
                          <div className="mt-1 max-w-[180px] text-xs text-destructive">
                            {c.pausa_motivo}
                          </div>
                        )}
                      </td>
                      <td className="py-3 pr-3">
                        {c.credencial.configurada ? (
                          <span className="font-mono text-xs">••••{c.credencial.sufixo}</span>
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            aguardando <code>{c.credencial.variavel}</code>
                          </span>
                        )}
                      </td>
                      <td className="py-3 pr-3 text-xs">
                        <div>
                          {brl(c.custo_centavos)} /{' '}
                          {c.teto_centavos ? brl(c.teto_centavos) : 'sem teto'}
                        </div>
                        {c.teto_atingido && <div className="text-destructive">teto atingido</div>}
                        {c.teto_ausente && c.categoria !== 'sincronizacao' && (
                          <div className="text-muted-foreground">teto obrigatório no piloto</div>
                        )}
                      </td>
                      <td className="py-3 pr-3 text-xs">
                        {c.ultimo_erro ? (
                          <div className="max-w-[160px] text-destructive">{c.ultimo_erro}</div>
                        ) : (
                          <div className="text-muted-foreground">
                            {c.ultimo_sucesso_em ? dataFmt(c.ultimo_sucesso_em) : 'sem uso'}
                          </div>
                        )}
                        {c.erros_seguidos > 0 && (
                          <div className="text-muted-foreground">{c.erros_seguidos} erro(s)</div>
                        )}
                      </td>
                      <td className="py-3 text-right whitespace-nowrap">
                        <Button variant="ghost" size="sm" onClick={() => abrirEdicao(c)}>
                          Configurar
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => pausarRetomar(c)}>
                          {c.situacao === 'pausado' ? (
                            <Play className="h-4 w-4" />
                          ) : (
                            <Pause className="h-4 w-4" />
                          )}
                        </Button>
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
        A credencial é guardada no armazenamento de segredos do backend, nunca no banco, na tela, no
        repositório ou em log. Para trocar uma chave, o admin atualiza o segredo no Skip e clica em
        <strong> Sincronizar cofre</strong>.
      </p>

      <Dialog open={!!editando} onOpenChange={(abrir) => !abrir && setEditando(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editando?.nome}</DialogTitle>
            <DialogDescription>
              Modo de operação e teto de custo mensal. Conector pago não entra em piloto sem teto.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Modo</Label>
              <Select value={modo} onValueChange={(v) => setModo(v as typeof modo)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="desligado">Desligado — não opera</SelectItem>
                  <SelectItem value="simulador">Simulador — não sai do backend</SelectItem>
                  <SelectItem value="piloto">Piloto — sai só para a lista autorizada</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="teto">Teto de custo mensal (R$)</Label>
              <Input
                id="teto"
                value={tetoReais}
                onChange={(e) => setTetoReais(e.target.value)}
                placeholder="ex.: 50,00 — vazio significa sem teto"
                inputMode="decimal"
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Sem teto, conector pago fica no simulador (RN-05).
              </p>
            </div>
            <div className="rounded-md bg-muted p-3 text-xs">
              <div className="flex items-center gap-2">
                <KeyRound className="h-3 w-3" />
                Credencial:{' '}
                {editando?.credencial.configurada ? (
                  <span className="font-mono">••••{editando.credencial.sufixo}</span>
                ) : (
                  <span>ausente</span>
                )}
              </div>
              <div className="mt-1 text-muted-foreground">
                Variável no cofre: <code>{editando?.credencial.variavel}</code>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditando(null)}>
              Cancelar
            </Button>
            <Button onClick={salvar} disabled={salvando}>
              {salvando ? 'Salvando…' : 'Salvar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
