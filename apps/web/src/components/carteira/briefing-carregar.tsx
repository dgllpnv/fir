'use client'

import type { BriefingCompleto, BriefingSaida } from '@fir/contracts'
import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'
import { useCarteira } from '@/app/carteira/contexto'
import { ErroDaCarteira } from '@/app/carteira/pecas'
import { Carregando } from '@/components/estados'
import { chamar, ErroDaApi } from '@/lib/api'

/**
 * Lê um briefing gravado (`GET v1/carteira/briefings/:id`) e cuida dos
 * estados de carregando, erro e não encontrado. A tela de conduzir e a do
 * Mapa de Maturidade usam a mesma leitura.
 */

type Estado =
  | { tag: 'carregando' }
  | { tag: 'naoEncontrado' }
  | { tag: 'erro'; mensagem: string }
  | { tag: 'pronto'; briefing: BriefingCompleto }

/** Copia para a área de transferência. `false` se o navegador recusar. */
export async function copiarTexto(texto: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(texto)
    return true
  } catch {
    return false
  }
}

export function CarregarBriefing({
  clienteId,
  briefingId,
  children,
}: {
  /** O cliente da URL: só para o link de volta enquanto o briefing não chegou. */
  clienteId: string
  briefingId: string
  children: (briefing: BriefingCompleto) => ReactNode
}) {
  const { sessao, recarregar } = useCarteira()
  const [estado, setEstado] = useState<Estado>({ tag: 'carregando' })
  const [tentativa, setTentativa] = useState(0)
  const pronta = sessao.tag === 'pronta'

  useEffect(() => {
    if (!pronta) return
    let valeu = true
    setEstado({ tag: 'carregando' })
    void (async () => {
      try {
        const r = await chamar<BriefingSaida>(`v1/carteira/briefings/${encodeURIComponent(briefingId)}`)
        if (valeu) setEstado({ tag: 'pronto', briefing: r.briefing })
      } catch (e) {
        if (!valeu) return
        if (e instanceof ErroDaApi && e.status === 404) setEstado({ tag: 'naoEncontrado' })
        else {
          setEstado({
            tag: 'erro',
            mensagem: e instanceof ErroDaApi ? e.message : 'Não consegui falar com o servidor. Confira a conexão.',
          })
        }
      }
    })()
    return () => {
      valeu = false
    }
  }, [pronta, briefingId, tentativa])

  if (sessao.tag === 'erro') return <ErroDaCarteira mensagem={sessao.mensagem} recarregar={recarregar} />
  if (!pronta || estado.tag === 'carregando') return <Carregando linhas={5} />

  if (estado.tag === 'naoEncontrado') {
    return (
      <section className="vazio">
        <b>Briefing não encontrado.</b>
        <p className="nota">Ele pode não existir mais, ou ser de uma cliente que você não enxerga.</p>
        <Link className="btn" href={`/carteira/clientes/${encodeURIComponent(clienteId)}?aba=diagnostico`}>
          Voltar para a ficha
        </Link>
      </section>
    )
  }

  if (estado.tag === 'erro') {
    return <ErroDaCarteira mensagem={estado.mensagem} recarregar={() => setTentativa((n) => n + 1)} />
  }

  return <>{children(estado.briefing)}</>
}
