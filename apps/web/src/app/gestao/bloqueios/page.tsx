'use client'

import type { BloqueioDeAutomacao, BloqueiosDeAutomacao } from '@fir/contracts'
import { useCallback, useEffect, useState } from 'react'
import { Carregando, Vazio } from '@/components/estados'
import { chamar, ErroDaApi } from '@/lib/api'
import { ErroDoPainel, NavDoPainel } from '../pecas'

/**
 * **BLOQUEIOS** — o desbloqueio do detector de uso automatizado
 * (ADR 2026-12-17). O bloqueio é automático; desfazê-lo tem de ser um clique.
 *
 * "Acaba em N min", e não um horário: o operador e a clínica podem estar em
 * fusos diferentes, e a pergunta aqui é só "quanto falta".
 */
const SEM_CONEXAO = 'Sem conexão com o servidor.'

const faltam = (ate: string): string => {
  const min = Math.max(1, Math.ceil((Date.parse(ate) - Date.now()) / 60_000))
  return `${min} min`
}

const quem = (b: BloqueioDeAutomacao): string =>
  b.tipo === 'ip'
    ? `IP ${b.ip ?? '?'} — todas as pessoas`
    : (b.pessoa ?? 'Pessoa sem nome (suporte ou excluída)')

export default function Bloqueios() {
  const [itens, setItens] = useState<BloqueioDeAutomacao[] | null>(null)
  const [erro, setErro] = useState('')
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [aviso, setAviso] = useState('')

  const carregar = useCallback(async () => {
    setErro('')
    try {
      setItens((await chamar<BloqueiosDeAutomacao>('v1/superadmin/bloqueios')).itens)
    } catch (x) {
      setErro(x instanceof ErroDaApi ? x.message : SEM_CONEXAO)
    }
  }, [])

  useEffect(() => {
    void carregar()
  }, [carregar])

  async function liberar(id: string | 'todos') {
    setOcupado(id)
    setAviso('')
    try {
      if (id === 'todos') {
        const r = await chamar<{ liberados: number }>('v1/superadmin/bloqueios/liberar-todos', {
          method: 'POST',
        })
        setAviso(r.liberados === 1 ? '1 bloqueio liberado.' : `${r.liberados} bloqueios liberados.`)
      } else {
        await chamar(`v1/superadmin/bloqueios/${id}/liberar`, { method: 'POST' })
        setAviso('Bloqueio liberado.')
      }
    } catch (x) {
      // 404: acabou sozinho ou outra pessoa liberou — a lista recarregada já diz.
      setAviso(x instanceof ErroDaApi ? x.message : SEM_CONEXAO)
    } finally {
      setOcupado(null)
      await carregar()
    }
  }

  return (
    <section>
      <NavDoPainel atual="/gestao/bloqueios" />

      <div className="titulo">
        <h2>Bloqueios</h2>
        {itens !== null && itens.length > 1 ? (
          <button
            type="button"
            className="btn ghost"
            disabled={ocupado !== null}
            onClick={() => void liberar('todos')}
          >
            {ocupado === 'todos' ? 'Liberando…' : 'Liberar todos'}
          </button>
        ) : null}
      </div>
      <p className="nota">
        Quem foi pausado por alterar rápido demais (script ou agente de IA), e os IPs restritos por
        persistência. Os bloqueios acabam sozinhos; aqui você libera antes. Reiniciar a API também
        libera todos.
      </p>

      {aviso ? (
        <p className="nota" role="status">
          {aviso}
        </p>
      ) : null}

      {erro ? (
        <ErroDoPainel mensagem={erro} recarregar={() => void carregar()} />
      ) : itens === null ? (
        <Carregando />
      ) : itens.length === 0 ? (
        <Vazio>Nenhum bloqueio valendo agora.</Vazio>
      ) : (
        <table className="superadmin-lista">
          <thead>
            <tr>
              <th>Quem</th>
              <th>Clínica</th>
              <th>Acaba em</th>
              <th>
                <span className="sr-apenas">Liberar</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {itens.map((b) => (
              <tr key={b.id}>
                <td data-rotulo="Quem">{quem(b)}</td>
                <td data-rotulo="Clínica">{b.clinica ?? '—'}</td>
                <td data-rotulo="Acaba em" className="num">
                  {faltam(b.ate)}
                </td>
                <td>
                  <button
                    type="button"
                    className="btn"
                    disabled={ocupado !== null}
                    onClick={() => void liberar(b.id)}
                  >
                    {ocupado === b.id ? 'Liberando…' : 'Liberar'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
