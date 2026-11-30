'use client'

import { useParams } from 'next/navigation'
import { CarregarBriefing } from '@/components/carteira/briefing-carregar'
import { MapaDoBriefing } from '@/components/carteira/briefing-mapa'

/**
 * **O MAPA DE MATURIDADE DE UM BRIEFING** (`vRelatorio`, protótipo da Firmare
 * Gestão L2286–2318). Rota própria: o "voltar" do celular volta ao briefing.
 * Lê o briefing gravado; a tela de conduzir salva tudo antes de vir para cá.
 */
export default function PaginaDoMapa() {
  const { id, briefingId } = useParams<{ id: string; briefingId: string }>()
  return (
    <CarregarBriefing clienteId={id} briefingId={briefingId}>
      {(briefing) => <MapaDoBriefing key={briefing.id} briefing={briefing} />}
    </CarregarBriefing>
  )
}
