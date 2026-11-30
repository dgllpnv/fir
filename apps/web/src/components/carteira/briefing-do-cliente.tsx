'use client'

import type { BriefingNaLista, BriefingSaida, BriefingsDoClienteSaida } from '@fir/contracts'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { Carregando, Toast } from '@/components/estados'
import { chamar, ErroDaApi } from '@/lib/api'
import { diaEmTexto } from '@/lib/formato'

/**
 * **A ABA "BRIEFING" DA FICHA** (`cDiagnostico`, protótipo da Firmare Gestão
 * L2410–2416) e o **aviso na visão geral** (`avisoBriefing`, L1403–1408).
 *
 * As respostas do briefing ficam gravadas na ficha (decisão do dono,
 * 30/11/2026). Esta lista só mostra o que o servidor devolve: progresso,
 * pendências e o índice do Mapa de Maturidade chegam calculados.
 *
 * Sem "Com transcrição / Sem transcrição" do protótipo: a transcrição não
 * existe aqui.
 */

export const caminhoDoBriefing = (clienteId: string, briefingId: string): string =>
  `/carteira/clientes/${encodeURIComponent(clienteId)}/briefing/${encodeURIComponent(briefingId)}`

export const caminhoDoMapa = (clienteId: string, briefingId: string): string =>
  `${caminhoDoBriefing(clienteId, briefingId)}/mapa`

type Estado =
  | { tag: 'carregando' }
  | { tag: 'erro'; mensagem: string }
  | { tag: 'pronto'; briefings: readonly BriefingNaLista[] }

function useBriefings(clienteId: string, tentativa: number): Estado {
  const [estado, setEstado] = useState<Estado>({ tag: 'carregando' })
  useEffect(() => {
    let valeu = true
    void (async () => {
      try {
        const r = await chamar<BriefingsDoClienteSaida>(
          `v1/carteira/clientes/${encodeURIComponent(clienteId)}/briefings`,
        )
        if (valeu) setEstado({ tag: 'pronto', briefings: r.briefings })
      } catch (e) {
        if (valeu) {
          setEstado({
            tag: 'erro',
            mensagem: e instanceof ErroDaApi ? e.message : 'Não foi possível carregar os briefings.',
          })
        }
      }
    })()
    return () => {
      valeu = false
    }
  }, [clienteId, tentativa])
  return estado
}

/** "Iniciar briefing" cria o briefing inicial ou devolve o que já existe, e abre a tela dele. */
function useAbrirBriefing(clienteId: string, aoFalhar: (recado: string) => void) {
  const router = useRouter()
  const [ocupado, setOcupado] = useState(false)
  const abrir = async () => {
    setOcupado(true)
    try {
      const r = await chamar<BriefingSaida>(`v1/carteira/clientes/${encodeURIComponent(clienteId)}/briefings`, {
        method: 'POST',
        body: JSON.stringify({}),
      })
      router.push(caminhoDoBriefing(clienteId, r.briefing.id))
    } catch (e) {
      aoFalhar(e instanceof ErroDaApi ? e.message : 'Não foi possível abrir o briefing. Confira a conexão.')
      setOcupado(false)
    }
  }
  return { ocupado, abrir }
}

export function BriefingsDoCliente({ clienteId }: { clienteId: string }) {
  const [tentativa, setTentativa] = useState(0)
  const [recado, setRecado] = useState<string | null>(null)
  const estado = useBriefings(clienteId, tentativa)
  const { ocupado, abrir } = useAbrirBriefing(clienteId, setRecado)

  if (estado.tag === 'carregando') return <Carregando linhas={3} />
  if (estado.tag === 'erro') {
    return (
      <div className="erro-de-tela" role="alert">
        <p>{estado.mensagem}</p>
        <button type="button" className="btn ghost" onClick={() => setTentativa((n) => n + 1)}>
          Recarregar
        </button>
      </div>
    )
  }

  const { briefings } = estado
  return (
    <section className="ficha-painel" aria-labelledby="ficha-briefing-titulo">
      <div className="ficha-painel-cabeca">
        <h2 id="ficha-briefing-titulo">Briefing</h2>
        <button type="button" className="btn" disabled={ocupado} onClick={() => void abrir()}>
          {briefings.length > 0 ? 'Abrir briefing' : 'Iniciar briefing'}
        </button>
      </div>

      {briefings.length > 0 ? (
        <ul className="brief-lista">
          {briefings.map((b) => (
            <li key={b.id} className="brief-lista-item">
              <div className="brief-lista-topo">
                <Link className="brief-lista-titulo" href={caminhoDoBriefing(clienteId, b.id)}>
                  {b.titulo} · {b.programa} · <span className="num">{diaEmTexto(b.dia)}</span>
                </Link>
                <span className={b.status === 'concluido' ? 'brief-estado brief-estado-concluido' : 'brief-estado'}>
                  {b.status === 'concluido' ? 'Concluído' : 'Em andamento'}
                  {' · '}
                  <span className="num">
                    {b.progresso.tratadas}/{b.progresso.total}
                  </span>
                </span>
              </div>
              <p className="brief-lista-detalhe">
                {b.indiceDoMapa !== null ? (
                  <>
                    <Link className="link" href={caminhoDoMapa(clienteId, b.id)}>
                      Mapa de Maturidade: índice <span className="num">{b.indiceDoMapa}</span>
                    </Link>
                    {' · '}
                  </>
                ) : null}
                {b.pendentes > 0 ? (
                  <>
                    <span className="brief-aviso-pendente num">{b.pendentes} para perguntar depois</span>
                    {' · '}
                  </>
                ) : null}
                {b.conduzidoPor !== null ? `conduzido por ${b.conduzidoPor}` : 'sem condutor registrado'}
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="ficha-vazio">
          O briefing padrão Firmare guia a primeira reunião com perguntas do programa escolhido. As respostas ficam
          registradas na ficha, e o que ficar para depois vira pendência.
        </p>
      )}

      <p className="brief-secao-nota">
        Para treinar a conversa sem gravar nada, use o{' '}
        <Link className="link" href="/carteira/metodo/roteiros">
          roteiro de ensaio
        </Link>
        .
      </p>

      <Toast recado={recado} aoFechar={() => setRecado(null)} />
    </section>
  )
}

/**
 * O aviso da visão geral: some quando o briefing mais recente está concluído.
 * Enquanto a leitura não chega (ou se falhar) não mostra nada: a aba Briefing
 * é quem mostra o erro com saída.
 */
export function AvisoDeBriefing({ clienteId }: { clienteId: string }) {
  const estado = useBriefings(clienteId, 0)
  const [recado, setRecado] = useState<string | null>(null)
  const { ocupado, abrir } = useAbrirBriefing(clienteId, setRecado)

  if (estado.tag !== 'pronto') return null
  // O servidor devolve do mais recente para o mais antigo, como a lista da aba.
  const atual = estado.briefings[0] ?? null
  if (atual !== null && atual.status === 'concluido') return null

  return (
    <div className="brief-chamada">
      <div className="brief-chamada-texto">
        <b>{atual !== null ? 'Briefing em andamento' : 'Briefing ainda não realizado'}</b>
        <span>
          {atual !== null ? (
            <>
              <span className="num">
                {atual.progresso.tratadas} de {atual.progresso.total}
              </span>{' '}
              perguntas tratadas. Continue de onde parou.
            </>
          ) : (
            'O roteiro guia a primeira reunião com a cliente e registra tudo na ferramenta.'
          )}
        </span>
      </div>
      {atual !== null ? (
        <Link className="btn" href={caminhoDoBriefing(clienteId, atual.id)}>
          Continuar briefing
        </Link>
      ) : (
        <button type="button" className="btn" disabled={ocupado} onClick={() => void abrir()}>
          Iniciar briefing
        </button>
      )}
      <Toast recado={recado} aoFechar={() => setRecado(null)} />
    </div>
  )
}
