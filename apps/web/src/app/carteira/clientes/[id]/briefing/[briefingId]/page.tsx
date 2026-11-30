'use client'

import { useParams } from 'next/navigation'
import { CarregarBriefing } from '@/components/carteira/briefing-carregar'
import { TelaDoBriefing } from '@/components/carteira/briefing-tela'

/**
 * **CONDUZIR O BRIEFING DA CLIENTE** (`vDiag`, protótipo da Firmare Gestão
 * L2231–2256). Rota própria, e não um modo da ficha: o "voltar" do celular
 * sai do briefing para a ficha, e o link de um briefing é compartilhável.
 *
 * `key` pelo id: trocar de briefing (a reaplicação criada a partir do Mapa)
 * monta a tela do zero, com a fila de salvamento dela.
 */
export default function PaginaDoBriefing() {
  const { id, briefingId } = useParams<{ id: string; briefingId: string }>()
  return (
    <CarregarBriefing clienteId={id} briefingId={briefingId}>
      {(briefing) => <TelaDoBriefing key={briefing.id} inicial={briefing} />}
    </CarregarBriefing>
  )
}
