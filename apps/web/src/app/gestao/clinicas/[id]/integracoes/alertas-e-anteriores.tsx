'use client'

import type {
  AlertaDoMedx,
  AlertasDoMedx,
  ClinicaNaLista,
  EscolhaAnteriorDoMedx,
  EscolhaMarcadaComoErrada,
  EscolhasAnterioresDoMedx,
} from '@fir/contracts'
import { useState } from 'react'
import { chamar, ErroDaApi } from '@/lib/api'
import type { Estado } from '@/lib/dados'
import { quandoNaClinica } from '../../../atividades/rotulos'
import { alertasAbertos, repeticoesDoAlerta, rotuloDaEscolhaAnterior } from './escolha'

/**
 * Os alertas ao Operador (R10.1) e as escolhas anteriores (LG-7) da tela de
 * Integrações (ticket T6d). As duas listas vêm prontas do servidor; a frase de
 * cada alerta é a fixa do catálogo dele, sem nome nem id do MedX.
 */

const mensagem = (x: unknown): string => (x instanceof ErroDaApi ? x.message : 'Sem conexão com o servidor.')

/**
 * No topo da tela: só os alertas ainda não vistos. Os vistos ficam recolhidos
 * logo abaixo, para quem quer conferir o que já passou.
 */
export function AlertasDoMedxNoTopo({
  clinica,
  base,
  alertas,
  avisar,
}: {
  clinica: ClinicaNaLista
  base: string
  alertas: Estado<AlertasDoMedx>
  avisar: (recado: string) => void
}) {
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [erro, setErro] = useState('')

  if (alertas.erro !== null) {
    return (
      <div className="superadmin-secao">
        <p className="erro-do-painel" role="alert">
          Os alertas do MedX não carregaram: {alertas.erro}
        </p>
        <div className="botoes">
          <button type="button" className="btn ghost" onClick={alertas.recarregar}>
            Tentar de novo
          </button>
        </div>
      </div>
    )
  }
  if (alertas.dados === null) return null
  const abertos = alertasAbertos(alertas.dados.alertas)
  const vistos = alertas.dados.alertas.filter((a) => a.vistoEm !== null)
  if (abertos.length === 0 && vistos.length === 0) return null

  async function marcarVisto(a: AlertaDoMedx) {
    setErro('')
    setOcupado(a.id)
    try {
      const r = await chamar<AlertaDoMedx>(`${base}/alertas/${encodeURIComponent(a.id)}/visto`, { method: 'PUT' })
      alertas.trocar((atual) => ({ alertas: atual.alertas.map((x) => (x.id === r.id ? r : x)) }))
      avisar(`Alerta marcado como visto em ${clinica.codigo}.`)
    } catch (x) {
      setErro(mensagem(x))
    } finally {
      setOcupado(null)
    }
  }

  return (
    <div className="superadmin-secao">
      {abertos.length === 0 ? null : (
        <>
          <h3>
            Alertas do MedX <span className="pill alerta num">{abertos.length}</span>
          </h3>
          {abertos.map((a) => {
            const repeticoes = repeticoesDoAlerta(a)
            return (
              <div key={a.id} className="superadmin-aviso" role="group" aria-label="Alerta do MedX">
                <b>{a.mensagem}</b>
                <p className="nota num">
                  {repeticoes === null
                    ? quandoNaClinica(a.em, clinica.fuso)
                    : `Primeira vez em ${quandoNaClinica(a.em, clinica.fuso)} · última em ${quandoNaClinica(a.ultimaEm, clinica.fuso)} · ${repeticoes}`}
                </p>
                <div className="botoes">
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={ocupado !== null}
                    onClick={() => void marcarVisto(a)}
                  >
                    {ocupado === a.id ? 'Marcando…' : 'Visto'}
                  </button>
                </div>
              </div>
            )
          })}
          <p role="alert" aria-live="polite" className="erro-do-painel">
            {erro}
          </p>
        </>
      )}
      {vistos.length === 0 ? null : (
        <details className="superadmin-dobra">
          <summary>
            Alertas já vistos <span className="num">({vistos.length})</span>
          </summary>
          <ul className="nota">
            {vistos.map((a) => (
              <li key={a.id}>
                {a.mensagem}{' '}
                <span className="num">
                  ({quandoNaClinica(a.ultimaEm, clinica.fuso)}
                  {a.ocorrencias > 1 ? `, ${a.ocorrencias} vezes` : ''})
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

/**
 * "Escolhas anteriores" (LG-7): campo raro, recolhido. Cada escolha que saiu
 * pode ser marcada como errada depois de sair da tela da troca; os cartões
 * abertos dela vão então para a revisão da clínica. A marcada mostra a data.
 */
export function EscolhasAnteriores({
  clinica,
  base,
  anteriores,
  avisar,
}: {
  clinica: ClinicaNaLista
  base: string
  anteriores: Estado<EscolhasAnterioresDoMedx>
  avisar: (recado: string) => void
}) {
  if (anteriores.erro !== null) {
    return (
      <div className="superadmin-secao">
        <p className="erro-do-painel" role="alert">
          As escolhas anteriores não carregaram: {anteriores.erro}
        </p>
        <div className="botoes">
          <button type="button" className="btn ghost" onClick={anteriores.recarregar}>
            Tentar de novo
          </button>
        </div>
      </div>
    )
  }
  if (anteriores.dados === null || anteriores.dados.escolhas.length === 0) return null
  const escolhas = anteriores.dados.escolhas

  return (
    <details className="superadmin-dobra">
      <summary>
        Escolhas anteriores <span className="num">({escolhas.length})</span>
      </summary>
      <p className="nota">
        Se uma escolha antiga estava errada, marque-a: os cartões abertos dela vão para a revisão da
        clínica, que decide excluir ou manter.
      </p>
      {escolhas.map((e) => (
        <EscolhaAnterior
          key={e.escolhaId}
          clinica={clinica}
          base={base}
          e={e}
          avisar={avisar}
          aoMarcar={anteriores.recarregar}
        />
      ))}
    </details>
  )
}

function EscolhaAnterior({
  clinica,
  base,
  e,
  avisar,
  aoMarcar,
}: {
  clinica: ClinicaNaLista
  base: string
  e: EscolhaAnteriorDoMedx
  avisar: (recado: string) => void
  aoMarcar: () => void
}) {
  const [aberto, setAberto] = useState(false)
  const [motivo, setMotivo] = useState('')
  const [erro, setErro] = useState('')
  const [enviando, setEnviando] = useState(false)
  const quando = (iso: string | null) => (iso === null ? '—' : quandoNaClinica(iso, clinica.fuso))

  async function marcar(ev: React.FormEvent) {
    ev.preventDefault()
    setErro('')
    setEnviando(true)
    try {
      const r = await chamar<EscolhaMarcadaComoErrada>(`${base}/escolhas/${encodeURIComponent(e.escolhaId)}/errada`, {
        method: 'PUT',
        body: JSON.stringify({ motivo: motivo.trim() }),
      })
      avisar(
        r.cartoesEmRevisao === 1
          ? `Escolha marcada como errada. 1 cartão foi para a revisão de ${clinica.codigo}.`
          : `Escolha marcada como errada. ${r.cartoesEmRevisao} cartões foram para a revisão de ${clinica.codigo}.`,
      )
      setAberto(false)
      aoMarcar()
    } catch (x) {
      setErro(mensagem(x))
    } finally {
      setEnviando(false)
    }
  }

  return (
    <div className="superadmin-secao">
      <b>{rotuloDaEscolhaAnterior(e)}</b>
      <dl className="superadmin-dados">
        <dt>Valeu de</dt>
        <dd className="num">{quando(e.ativaDe)}</dd>
        <dt>Até</dt>
        <dd className="num">{quando(e.ativaAte)}</dd>
        <dt>Cartões abertos</dt>
        <dd className="num">{e.cartoesAbertos}</dd>
        {e.marcadaErradaEm === null ? null : (
          <>
            <dt>Marcada como errada</dt>
            <dd className="num">{quando(e.marcadaErradaEm)}</dd>
          </>
        )}
      </dl>
      {e.marcadaErradaEm !== null ? null : aberto ? (
        <form className="superadmin-form-largo" onSubmit={marcar}>
          <label className="campo">
            Por que esta escolha estava errada
            <input value={motivo} maxLength={300} onChange={(x) => setMotivo(x.target.value)} required />
          </label>
          <p role="alert" aria-live="polite" className="erro-do-painel">
            {erro}
          </p>
          <div className="botoes">
            <button type="submit" className="btn" disabled={enviando || motivo.trim() === ''}>
              {enviando ? 'Marcando…' : 'Marcar como errada'}
            </button>
            <button type="button" className="btn ghost" onClick={() => setAberto(false)}>
              Cancelar
            </button>
          </div>
        </form>
      ) : (
        <div className="botoes">
          <button type="button" className="link" onClick={() => setAberto(true)}>
            Marcar como errada
          </button>
        </div>
      )}
    </div>
  )
}
