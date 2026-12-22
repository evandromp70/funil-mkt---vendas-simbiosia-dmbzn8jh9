import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CheckCircle2, AlertTriangle, Loader2, Send } from 'lucide-react'

type Pergunta = {
  id: string
  enunciado: string
  tipo: 'texto' | 'texto_longo' | 'escolha' | 'numero' | 'sim_nao'
  opcoes: string[]
  obrigatoria: boolean
}

type Publico = {
  nome: string
  slug: string
  produto: string
  campos_padrao: Record<string, boolean>
  perguntas: Pergunta[]
  aviso_texto: string
  aviso_versao: string
  aviso_e_teste: boolean
}

const CAMPO_ROTULO: Record<string, string> = {
  nome: 'Seu nome',
  email: 'E-mail',
  empresa: 'Empresa',
  cnpj: 'CNPJ',
  cargo: 'Cargo',
  whatsapp: 'WhatsApp',
  linkedin: 'LinkedIn',
}

// chave de envio: gerada no navegador. Reenviar o MESMO formulário (duas abas, duplo clique,
// rede instável) carrega a mesma chave e o servidor devolve a resposta que já existe em vez de
// criar dois cadastros e dois leads.
const gerarChave = () => {
  const rnd = Math.random().toString(36).slice(2, 10)
  return 'web-' + Date.now().toString(36) + '-' + rnd
}

export default function FormularioPublico() {
  const { token } = useParams<{ token: string }>()
  const [form, setForm] = useState<Publico | null>(null)
  const [erro, setErro] = useState('')
  const [carregando, setCarregando] = useState(true)
  const [enviando, setEnviando] = useState(false)
  const [enviado, setEnviado] = useState(false)

  const [valores, setValores] = useState<Record<string, string>>({})
  const [aceite, setAceite] = useState(false)
  const [optIn, setOptIn] = useState({ email: true, whatsapp: false, linkedin: false })

  const chave = useMemo(() => gerarChave(), [])

  const carregar = useCallback(async () => {
    setCarregando(true)
    try {
      const res = await pb.send<Publico>(
        '/backend/v1/formularios/publico?token=' + encodeURIComponent(token || ''),
        { method: 'GET' },
      )
      setForm(res)
    } catch (err: unknown) {
      setErro(
        err instanceof Error
          ? 'Este formulário não está disponível. Confira o link com quem enviou.'
          : String(err),
      )
    } finally {
      setCarregando(false)
    }
  }, [token])

  useEffect(() => {
    carregar()
  }, [carregar])

  const definir = (campo: string, valor: string) => setValores((v) => ({ ...v, [campo]: valor }))

  const enviar = async () => {
    if (!form) return
    setErro('')

    // Validação local: recusar aqui é mais gentil que deixar o servidor recusar depois de
    // a pessoa preencher tudo. O servidor também valida — a tela não é a garantia.
    const faltando: string[] = []
    if (form.campos_padrao.nome !== false && !valores.nome?.trim()) faltando.push('nome')
    if (form.campos_padrao.email !== false && !valores.email?.trim()) faltando.push('e-mail')
    if (form.campos_padrao.empresa !== false && !valores.empresa?.trim()) faltando.push('empresa')
    if (faltando.length > 0) {
      setErro('Preencha: ' + faltando.join(', '))
      return
    }
    if (!aceite) {
      setErro('É preciso aceitar o aviso de privacidade para enviar.')
      return
    }
    for (const q of form.perguntas) {
      if (q.obrigatoria && !valores[q.id]?.trim()) {
        setErro('Responda: ' + q.enunciado)
        return
      }
    }

    setEnviando(true)
    try {
      await pb.send('/backend/v1/formularios/enviar', {
        method: 'POST',
        body: JSON.stringify({
          token,
          chave_envio: chave,
          aceite: true,
          aceite_versao: form.aviso_versao,
          dados: {
            ...valores,
            opt_in_email: optIn.email,
            opt_in_whatsapp: optIn.whatsapp,
            opt_in_linkedin: optIn.linkedin,
          },
        }),
      })
      setEnviado(true)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setErro('Não foi possível enviar: ' + msg)
    } finally {
      setEnviando(false)
    }
  }

  if (carregando) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (erro && !form) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <Card className="w-full max-w-md">
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <AlertTriangle className="h-8 w-8 text-destructive" />
            <p className="text-sm">{erro}</p>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (enviado) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <Card className="w-full max-w-lg">
          <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
            <CheckCircle2 className="h-10 w-10 text-green-600" />
            <div>
              <h2 className="text-lg font-semibold">Recebemos suas respostas</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                O próximo passo é uma conversa com quem vai analisar o seu caso. Entraremos em
                contato pelo canal que você marcou.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (!form) return null

  const campos = form.campos_padrao || {}

  return (
    <div className="min-h-screen bg-muted/40 py-8">
      <div className="mx-auto max-w-2xl space-y-4 p-4">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-base font-bold text-primary-foreground">
            S
          </span>
          <div className="leading-tight">
            <p className="text-sm font-semibold">Simbiosia</p>
            <p className="text-xs text-muted-foreground">{form.produto}</p>
          </div>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-xl">{form.nome}</CardTitle>
            {form.aviso_e_teste && (
              <Badge variant="outline" className="w-fit">
                versão de teste
              </Badge>
            )}
          </CardHeader>
          <CardContent className="space-y-6">
            {/* ---- campos-padrão ---- */}
            <div className="space-y-4">
              {Object.entries(CAMPO_ROTULO).map(([campo, rotulo]) => {
                if (campos[campo] !== true) return null
                const ehLongo = false
                return (
                  <div key={campo}>
                    <Label htmlFor={campo}>
                      {rotulo}
                      {(campo === 'nome' || campo === 'email' || campo === 'empresa') && (
                        <span className="text-destructive"> *</span>
                      )}
                    </Label>
                    {ehLongo ? (
                      <Textarea id={campo} value={valores[campo] || ''} rows={3} />
                    ) : (
                      <Input
                        id={campo}
                        value={valores[campo] || ''}
                        onChange={(e) => definir(campo, e.target.value)}
                        type={campo === 'email' ? 'email' : campo === 'whatsapp' ? 'tel' : 'text'}
                        inputMode={campo === 'cnpj' ? 'numeric' : undefined}
                        placeholder={
                          campo === 'whatsapp'
                            ? 'DDD + número'
                            : campo === 'cnpj'
                              ? 'somente números'
                              : ''
                        }
                        autoComplete={
                          campo === 'email' ? 'email' : campo === 'nome' ? 'name' : 'off'
                        }
                      />
                    )}
                  </div>
                )
              })}
            </div>

            {/* ---- perguntas do produto ---- */}
            {form.perguntas.length > 0 && (
              <div className="space-y-4 border-t pt-6">
                {form.perguntas.map((q) => (
                  <div key={q.id}>
                    <Label htmlFor={q.id}>
                      {q.enunciado}
                      {q.obrigatoria && <span className="text-destructive"> *</span>}
                    </Label>
                    {q.tipo === 'texto_longo' && (
                      <Textarea
                        id={q.id}
                        rows={3}
                        value={valores[q.id] || ''}
                        onChange={(e) => definir(q.id, e.target.value)}
                      />
                    )}
                    {q.tipo === 'texto' && (
                      <Input
                        id={q.id}
                        value={valores[q.id] || ''}
                        onChange={(e) => definir(q.id, e.target.value)}
                      />
                    )}
                    {q.tipo === 'numero' && (
                      <Input
                        id={q.id}
                        inputMode="numeric"
                        value={valores[q.id] || ''}
                        onChange={(e) => definir(q.id, e.target.value)}
                      />
                    )}
                    {q.tipo === 'sim_nao' && (
                      <Select value={valores[q.id] || ''} onValueChange={(v) => definir(q.id, v)}>
                        <SelectTrigger id={q.id}>
                          <SelectValue placeholder="Escolha" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="sim">Sim</SelectItem>
                          <SelectItem value="nao">Não</SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                    {q.tipo === 'escolha' && (
                      <Select value={valores[q.id] || ''} onValueChange={(v) => definir(q.id, v)}>
                        <SelectTrigger id={q.id}>
                          <SelectValue placeholder="Escolha" />
                        </SelectTrigger>
                        <SelectContent>
                          {(q.opcoes || []).map((o) => (
                            <SelectItem key={o} value={o}>
                              {o}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* ---- opt-in por canal ---- */}
            <div className="space-y-2 border-t pt-6">
              <Label>Como você prefere ser contatado?</Label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={optIn.email}
                  onChange={(e) => setOptIn({ ...optIn, email: e.target.checked })}
                />
                E-mail
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={optIn.whatsapp}
                  onChange={(e) => setOptIn({ ...optIn, whatsapp: e.target.checked })}
                />
                WhatsApp
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={optIn.linkedin}
                  onChange={(e) => setOptIn({ ...optIn, linkedin: e.target.checked })}
                />
                LinkedIn
              </label>
            </div>

            {/* ---- aviso + aceite ---- */}
            <div className="rounded-md bg-muted p-4 text-xs leading-relaxed text-muted-foreground">
              {form.aviso_texto}
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={aceite}
                onChange={(e) => setAceite(e.target.checked)}
                className="mt-1"
              />
              <span>Li e aceito o aviso de privacidade acima.</span>
            </label>

            {erro && (
              <div className="flex items-start gap-2 rounded-md bg-destructive/10 p-3 text-sm text-destructive">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{erro}</span>
              </div>
            )}

            <Button onClick={enviar} disabled={enviando || !aceite} className="w-full">
              {enviando ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Enviando…
                </>
              ) : (
                <>
                  <Send className="mr-2 h-4 w-4" /> Enviar respostas
                </>
              )}
            </Button>

            <p className="text-center text-xs text-muted-foreground">
              Versão do aviso: {form.aviso_versao}
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
